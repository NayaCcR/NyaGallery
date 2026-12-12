package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/media"
	"github.com/nayaccr/nyagallery/internal/pluginbus"
	"github.com/nayaccr/nyagallery/internal/redisclient"
	"github.com/nayaccr/nyagallery/internal/security"
	"github.com/nayaccr/nyagallery/internal/storage"
	"github.com/nayaccr/nyagallery/internal/watch"
)

const (
	sessionCookieName = "nyagallery_session"
	csrfCookieName    = "nyagallery_csrf"
	csrfHeaderName    = "X-CSRF-Token"
)

type Server struct {
	Config     config.Config
	ConfigPath string
	DB         *database.DB
	Redis      *redisclient.Client
	Auth       *auth.Service
	Gallery  *gallery.Service
	Import   *gallery.ImportManager
	Storage  *storage.Manager
	Media    *media.Queue
	Watch    *watch.Manager
	Plugins  *pluginbus.Bus
	Guard    *security.Guard
	Audit    *security.AuditStore
	WebRoot  string
	EmbedWeb fs.FS
	Logger   *slog.Logger
}

type authContext struct {
	User      *auth.User
	ViaCookie bool
	CookieVal string
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Health, setup status & site branding
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /ready", s.handleReady)
	mux.HandleFunc("GET /api/v1/setup/status", s.handleSetupStatus)
	mux.HandleFunc("GET /api/v1/site/config", s.handleSiteConfig)
	mux.HandleFunc("GET /api/v1/openapi.json", s.handleOpenAPISpec)

	// Auth & user preferences & API tokens
	mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/v1/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/v1/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /api/v1/auth/me", s.handleMe)
	mux.HandleFunc("PATCH /api/v1/auth/preferences", s.handleUpdatePreferences)
	mux.HandleFunc("POST /api/v1/auth/password", s.handleChangePassword)
	mux.HandleFunc("PATCH /api/v1/auth/profile", s.handleUpdateProfile)
	mux.HandleFunc("POST /api/v1/auth/avatar", s.handleUploadAvatar)
	mux.HandleFunc("DELETE /api/v1/auth/avatar", s.handleDeleteAvatar)
	mux.HandleFunc("GET /api/v1/users/{id}/avatar", s.handleGetUserAvatar)
	mux.HandleFunc("GET /api/v1/auth/tokens", s.handleListTokens)
	mux.HandleFunc("POST /api/v1/auth/tokens", s.handleCreateToken)
	mux.HandleFunc("DELETE /api/v1/auth/tokens/{id}", s.handleRevokeToken)

	// Assets, search & timeline
	mux.HandleFunc("GET /api/v1/assets", s.handleListAssets)
	mux.HandleFunc("POST /api/v1/assets/upload", s.handleUploadAsset)
	mux.HandleFunc("POST /api/v1/assets/upload-url", s.handleUploadURL)
	mux.HandleFunc("POST /api/v1/assets/text", s.handleCreateTextAsset)
	mux.HandleFunc("GET /api/v1/assets/random", s.handleRandomAssets)
	mux.HandleFunc("GET /api/v1/assets/sensitive-count", s.handleSensitiveCount)
	mux.HandleFunc("POST /api/v1/assets/bulk", s.handleBulkAssets)
	mux.HandleFunc("GET /api/v1/assets/{key}", s.handleGetAsset)
	mux.HandleFunc("PATCH /api/v1/assets/{key}", s.handlePatchAsset)
	mux.HandleFunc("GET /api/v1/assets/{key}/text", s.handleGetAssetText)
	mux.HandleFunc("PUT /api/v1/assets/{key}/text", s.handleUpdateAssetText)
	mux.HandleFunc("DELETE /api/v1/assets/{key}", s.handleDeleteAsset)
	mux.HandleFunc("DELETE /api/v1/assets/{key}/purge", s.handlePurgeAsset)
	mux.HandleFunc("POST /api/v1/assets/{key}/restore", s.handleRestoreAsset)
	mux.HandleFunc("POST /api/v1/assets/{key}/transcode", s.handleTriggerTranscode)
	mux.HandleFunc("GET /api/v1/assets/{key}/file", s.handleAssetFile)
	mux.HandleFunc("GET /api/v1/assets/{key}/siblings", s.handleAssetSiblings)
	mux.HandleFunc("GET /api/v1/assets/{key}/likes", s.handleGetAssetLikes)
	mux.HandleFunc("PUT /api/v1/assets/{key}/likes", s.handleSetAssetLike(true))
	mux.HandleFunc("DELETE /api/v1/assets/{key}/likes", s.handleSetAssetLike(false))
	mux.HandleFunc("GET /api/v1/assets/{key}/comments", s.handleListComments)
	mux.HandleFunc("POST /api/v1/assets/{key}/comments", s.handleCreateComment)
	mux.HandleFunc("DELETE /api/v1/assets/{key}/comments/{id}", s.handleDeleteComment)
	mux.HandleFunc("GET /api/v1/assets/{key}/share-links", s.handleListShareLinks)
	mux.HandleFunc("POST /api/v1/assets/{key}/share-links", s.handleCreateShareLink)
	mux.HandleFunc("DELETE /api/v1/share-links/{id}", s.handleRevokeShareLink)
	mux.HandleFunc("GET /api/v1/share/{token}", s.handleResolveShareLink)
	mux.HandleFunc("GET /api/v1/share/{token}/file", s.handleShareLinkFile)
	mux.HandleFunc("GET /api/v1/assets/{key}/short-links", s.handleListShortLinks)
	mux.HandleFunc("POST /api/v1/assets/{key}/short-links", s.handleCreateShortLink)
	mux.HandleFunc("DELETE /api/v1/short-links/{id}", s.handleRevokeShortLink)
	mux.HandleFunc("GET /s/{slug}", s.handleShortLinkRedirect)
	mux.HandleFunc("POST /api/v1/upload/chunks/init", s.handleChunkInit)
	mux.HandleFunc("GET /api/v1/upload/chunks/{id}", s.handleChunkStatus)
	mux.HandleFunc("PUT /api/v1/upload/chunks/{id}/{index}", s.handleChunkPut)
	mux.HandleFunc("POST /api/v1/upload/chunks/{id}/complete", s.handleChunkComplete)
	mux.HandleFunc("GET /api/img/random", s.handleDirectImageRandom)
	mux.HandleFunc("GET /api/img/{tag}", s.handleDirectImageByTag)
	mux.HandleFunc("GET /api/v1/notifications", s.handleListNotifications)
	mux.HandleFunc("POST /api/v1/notifications/read", s.handleMarkNotificationsRead)
	mux.HandleFunc("GET /api/v1/search", s.handleListAssets)
	mux.HandleFunc("GET /api/v1/search/natural", s.handleNaturalQuery)
	mux.HandleFunc("GET /api/v1/timeline", s.handleTimeline)
	mux.HandleFunc("GET /api/v1/timeline/views", s.handleListTimelineViews)
	mux.HandleFunc("POST /api/v1/timeline/views", s.handleSaveTimelineView)
	mux.HandleFunc("DELETE /api/v1/timeline/views/{id}", s.handleDeleteTimelineView)

	// Share Groups, Shared Albums, Personal Links & Batch Import Jobs (Phase 6)
	mux.HandleFunc("GET /api/v1/groups", s.handleListGroups)
	mux.HandleFunc("POST /api/v1/groups", s.handleCreateGroup)
	mux.HandleFunc("GET /api/v1/groups/{id}", s.handleGetGroup)
	mux.HandleFunc("DELETE /api/v1/groups/{id}", s.handleDeleteGroup)
	mux.HandleFunc("POST /api/v1/groups/{id}/invites", s.handleInviteGroupMember)
	mux.HandleFunc("PATCH /api/v1/groups/{id}/members/{userId}", s.handleUpdateGroupMember)
	mux.HandleFunc("DELETE /api/v1/groups/{id}/members/{userId}", s.handleRemoveGroupMember)
	mux.HandleFunc("GET /api/v1/group-invites", s.handleListMyGroupInvites)
	mux.HandleFunc("POST /api/v1/group-invites/{id}/respond", s.handleRespondGroupInvite)

	mux.HandleFunc("GET /api/v1/albums", s.handleListAlbums)
	mux.HandleFunc("POST /api/v1/albums", s.handleCreateAlbum)
	mux.HandleFunc("GET /api/v1/albums/{id}", s.handleGetAlbum)
	mux.HandleFunc("PATCH /api/v1/albums/{id}", s.handleUpdateAlbum)
	mux.HandleFunc("DELETE /api/v1/albums/{id}", s.handleDeleteAlbum)
	mux.HandleFunc("POST /api/v1/albums/{id}/assets", s.handleAddAlbumAssets)
	mux.HandleFunc("DELETE /api/v1/albums/{id}/assets/{key}", s.handleRemoveAlbumAsset)
	mux.HandleFunc("PUT /api/v1/albums/{id}/acl/{groupId}", s.handleSetAlbumACL)
	mux.HandleFunc("DELETE /api/v1/albums/{id}/acl/{groupId}", s.handleRemoveAlbumACL)
	mux.HandleFunc("POST /api/v1/albums/{id}/share-links", s.handleCreateAlbumShareLink)
	mux.HandleFunc("DELETE /api/v1/album-share-links/{id}", s.handleRevokeAlbumShareLink)
	mux.HandleFunc("GET /api/v1/album-share/{token}", s.handleResolveAlbumShareLink)
	mux.HandleFunc("GET /api/v1/album-share/{token}/assets/{key}/file", s.handleAlbumShareAssetFile)

	mux.HandleFunc("GET /api/v1/my/short-links", s.handleListMyShortLinks)
	mux.HandleFunc("PATCH /api/v1/short-links/{id}", s.handleUpdateShortLink)
	mux.HandleFunc("GET /api/v1/my/share-links", s.handleListMyShareLinks)

	mux.HandleFunc("GET /api/v1/import/jobs", s.handleListImportJobs)
	mux.HandleFunc("POST /api/v1/import/jobs", s.handleCreateImportJob)
	mux.HandleFunc("GET /api/v1/import/jobs/{id}", s.handleGetImportJob)
	mux.HandleFunc("POST /api/v1/import/jobs/{id}/pause", s.handlePauseImportJob)
	mux.HandleFunc("POST /api/v1/import/jobs/{id}/resume", s.handleResumeImportJob)
	mux.HandleFunc("POST /api/v1/import/jobs/{id}/retry-failed", s.handleRetryFailedImportJob)
	mux.HandleFunc("POST /api/v1/import/jobs/{id}/cancel", s.handleCancelImportJob)

	// Storage strategies, media transcode queue & watch directories (Phase 2)
	mux.HandleFunc("GET /api/v1/storage/strategies", s.handleListStorageStrategies)
	mux.HandleFunc("POST /api/v1/storage/strategies", s.handleUpsertStorageStrategy)
	mux.HandleFunc("POST /api/v1/storage/strategies/test", s.handleTestStorageStrategy)
	mux.HandleFunc("DELETE /api/v1/storage/strategies/{name}", s.handleDeleteStorageStrategy)
	mux.HandleFunc("GET /api/v1/media/status", s.handleMediaStatus)
	mux.HandleFunc("GET /api/v1/transcode/jobs", s.handleListTranscodeJobs)
	mux.HandleFunc("POST /api/v1/transcode/jobs/{id}/retry", s.handleRetryTranscodeJob)
	mux.HandleFunc("POST /api/v1/transcode/retry-selected", s.handleRetrySelectedTranscodes)
	mux.HandleFunc("POST /api/v1/transcode/retry-failed", s.handleRetryFailedTranscodes)
	mux.HandleFunc("POST /api/v1/transcode/cancel-pending", s.handleCancelPendingTranscodes)
	mux.HandleFunc("GET /api/v1/watch/dirs", s.handleListWatchDirs)
	mux.HandleFunc("POST /api/v1/watch/dirs", s.handleUpsertWatchDir)
	mux.HandleFunc("DELETE /api/v1/watch/dirs/{id}", s.handleDeleteWatchDir)
	mux.HandleFunc("POST /api/v1/watch/dirs/{id}/scan", s.handleScanWatchDir)

	// Multi-language Plugin Bus & Declarative Scraper APIs (Phase 3)
	mux.HandleFunc("GET /api/v1/plugins", s.handleListPlugins)
	mux.HandleFunc("GET /api/v1/plugins/runtimes", s.handlePluginRuntimes)
	mux.HandleFunc("POST /api/v1/plugins/runtimes/bootstrap-uv", s.handlePluginBootstrapUV)
	mux.HandleFunc("POST /api/v1/plugins/runtimes/test-python", s.handlePluginTestPython)
	mux.HandleFunc("PUT /api/v1/plugins/runtimes/config", s.handlePluginRuntimeConfig)
	mux.HandleFunc("POST /api/v1/plugins/scan", s.handleScanPlugins)
	mux.HandleFunc("POST /api/v1/plugins/{id}/enable", s.handleEnablePlugin)
	mux.HandleFunc("POST /api/v1/plugins/{id}/disable", s.handleDisablePlugin)
	mux.HandleFunc("PUT /api/v1/plugins/{id}/config", s.handleSavePluginConfig)
	mux.HandleFunc("POST /api/v1/plugins/preview", s.handlePluginPreview)
	mux.HandleFunc("POST /api/v1/plugins/scrape", s.handlePluginScrape)
	mux.HandleFunc("GET /api/v1/plugins/sync-logs", s.handlePluginSyncLogs)
	mux.HandleFunc("POST /api/v1/plugin-services/{capability}", s.handlePluginCallService)

	// Internal Scoped Plugin API Bridge
	mux.HandleFunc("GET /internal/plugin-api/v1/credentials", s.handleInternalPluginCredentials)
	mux.HandleFunc("GET /internal/plugin-api/v1/assets", s.handleInternalPluginAssets)
	mux.HandleFunc("POST /internal/plugin-api/v1/assets/ingest", s.handleInternalPluginIngestAsset)
	mux.HandleFunc("POST /internal/plugin-api/v1/posts/ingest", s.handleInternalPluginIngestPost)
	mux.HandleFunc("POST /internal/plugin-api/v1/services/{capability}", s.handleInternalPluginCallService)

	// Tags
	mux.HandleFunc("GET /api/v1/tags", s.handleListTags)
	mux.HandleFunc("POST /api/v1/tags", s.handleCreateTag)
	mux.HandleFunc("GET /api/v1/tags/categories", s.handleListCategories)
	mux.HandleFunc("GET /api/v1/tags/suggest", s.handleSuggestTags)
	mux.HandleFunc("GET /api/v1/tags/stats", s.handleTagStats)
	mux.HandleFunc("GET /api/v1/tags/export", s.handleExportTags)
	mux.HandleFunc("GET /api/v1/tags/{name...}", s.handleGetTag)
	mux.HandleFunc("PATCH /api/v1/tags/{name...}", s.handleUpdateTag)

	// Posts
	mux.HandleFunc("GET /api/v1/posts", s.handleListPosts)
	mux.HandleFunc("POST /api/v1/posts", s.handleUpsertPost)

	// Entities
	mux.HandleFunc("GET /api/v1/entities", s.handleListEntities)
	mux.HandleFunc("POST /api/v1/entities", s.handleUpsertEntity)
	mux.HandleFunc("GET /api/v1/entities/{id}", s.handleGetEntity)
	mux.HandleFunc("GET /api/v1/entities/{id}/assets", s.handleEntityAssets)
	mux.HandleFunc("POST /api/v1/entities/{id}/assets", s.handleLinkEntityAssets)
	mux.HandleFunc("DELETE /api/v1/entities/{id}/assets/{key}", s.handleUnlinkEntityAsset)

	// Virtual Folders
	mux.HandleFunc("GET /api/v1/virtual-folders", s.handleListVirtualFolders)
	mux.HandleFunc("POST /api/v1/virtual-folders", s.handleUpsertVirtualFolder)
	mux.HandleFunc("DELETE /api/v1/virtual-folders/{name}", s.handleDeleteVirtualFolder)

	// Core Admin, Accounts, Audit Logs & Security (Phase 4)
	mux.HandleFunc("GET /api/v1/admin/stats", s.handleStats)
	mux.HandleFunc("POST /api/v1/admin/rebuild-db", s.handleRebuildDB)
	mux.HandleFunc("POST /api/v1/admin/verify", s.handleVerifyArchive)
	mux.HandleFunc("GET /api/v1/admin/users", s.handleAdminListUsers)
	mux.HandleFunc("POST /api/v1/admin/users", s.handleAdminCreateUser)
	mux.HandleFunc("PATCH /api/v1/admin/users/{id}", s.handleAdminUpdateUser)
	mux.HandleFunc("GET /api/v1/admin/invites", s.handleAdminListInvites)
	mux.HandleFunc("POST /api/v1/admin/invites", s.handleAdminCreateInvite)
	mux.HandleFunc("DELETE /api/v1/admin/invites/{id}", s.handleAdminRevokeInvite)
	mux.HandleFunc("GET /api/v1/admin/audit-logs", s.handleAdminAuditLogs)
	mux.HandleFunc("GET /api/v1/admin/access-logs", s.handleAdminAccessLogs)
	mux.HandleFunc("POST /api/v1/admin/logs/prune", s.handleAdminPruneLogs)
	mux.HandleFunc("GET /api/v1/admin/security", s.handleAdminGetSecurity)
	mux.HandleFunc("PUT /api/v1/admin/security", s.handleAdminUpdateSecurity)

	// Static SPA fallback (disk WebRoot or embedded single-binary FS)
	mux.Handle("/", spaHandler(s.WebRoot, s.EmbedWeb))

	return s.securityHeadersMiddleware(mux)
}

func (s *Server) securityHeadersMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		if s.Config.Security.HSTSEnabled {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		if s.Guard != nil && strings.HasPrefix(r.URL.Path, "/api/") {
			if ok, status, reason := s.Guard.Check(r); !ok {
				if status == http.StatusTooManyRequests {
					w.Header().Set("Retry-After", "10")
				}
				writeError(w, status, reason)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) resolveAuth(r *http.Request) authContext {
	if authz := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(strings.ToLower(authz), "bearer ") {
		raw := strings.TrimSpace(authz[7:])
		if u, err := s.Auth.ResolveAPIToken(r.Context(), raw); err == nil {
			return authContext{User: &u, ViaCookie: false}
		}
	}
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		if sess, err := s.Auth.ResolveSession(r.Context(), c.Value); err == nil {
			u := sess.User
			return authContext{User: &u, ViaCookie: true, CookieVal: c.Value}
		}
	}
	return authContext{}
}

func writePasswordChangeRequired(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": "password change required on first login",
		"code":  "password_change_required",
	})
}

func (s *Server) requireRead(w http.ResponseWriter, r *http.Request) (authContext, bool) {
	ac := s.resolveAuth(r)
	if ac.User == nil && !s.effectiveAllowGuestView() {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return ac, false
	}
	if ac.User != nil && ac.User.MustChangePassword {
		writePasswordChangeRequired(w)
		return ac, false
	}
	return ac, true
}

func (s *Server) requireAuth(w http.ResponseWriter, r *http.Request, permission string, checkCSRF bool) (authContext, bool) {
	ac := s.resolveAuth(r)
	if ac.User == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return ac, false
	}
	if checkCSRF && ac.ViaCookie {
		csrf := strings.TrimSpace(r.Header.Get(csrfHeaderName))
		if csrf == "" {
			if c, err := r.Cookie(csrfCookieName); err == nil {
				csrf = c.Value
			}
		}
		if !s.Auth.CheckSessionCSRF(r.Context(), ac.CookieVal, csrf) {
			writeError(w, http.StatusForbidden, "invalid CSRF token")
			return ac, false
		}
	}
	if ac.User.MustChangePassword &&
		r.URL.Path != "/api/v1/auth/password" &&
		r.URL.Path != "/api/v1/auth/logout" &&
		r.URL.Path != "/api/v1/auth/me" {
		writePasswordChangeRequired(w)
		return ac, false
	}
	if permission != "" && !ac.User.HasPermission(permission) {
		writeError(w, http.StatusForbidden, "permission denied: requires "+permission)
		return ac, false
	}
	return ac, true
}

func (s *Server) setSessionCookies(w http.ResponseWriter, cookieVal, csrfToken string, expiresAt time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    cookieVal,
		Path:     "/",
		Expires:  expiresAt,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   s.Config.Security.SecureCookies,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     csrfCookieName,
		Value:    csrfToken,
		Path:     "/",
		Expires:  expiresAt,
		HttpOnly: false,
		SameSite: http.SameSiteLaxMode,
		Secure:   s.Config.Security.SecureCookies,
	})
}

func (s *Server) clearSessionCookies(w http.ResponseWriter) {
	for _, name := range []string{sessionCookieName, csrfCookieName} {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: name == sessionCookieName,
			SameSite: http.SameSiteLaxMode,
			Secure:   s.Config.Security.SecureCookies,
		})
	}
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
}

func writeError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": msg})
}

func decodeBody(r *http.Request, dst any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 4<<20))
	if err := dec.Decode(dst); err != nil {
		return err
	}
	return nil
}

func queryInt(r *http.Request, key string, fallback int) int {
	raw := strings.TrimSpace(r.URL.Query().Get(key))
	if raw == "" {
		return fallback
	}
	if n, err := strconv.Atoi(raw); err == nil {
		return n
	}
	return fallback
}

func queryBool(r *http.Request, key string) bool {
	raw := strings.ToLower(strings.TrimSpace(r.URL.Query().Get(key)))
	return raw == "1" || raw == "true" || raw == "yes"
}

func isNotFoundErr(err error) bool {
	return errors.Is(err, database.ErrNoRows)
}

func ctxWithTimeout(r *http.Request, d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), d)
}
