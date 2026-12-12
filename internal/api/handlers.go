package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/tags"
)

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok"})
}

func (s *Server) handleReady(w http.ResponseWriter, r *http.Request) {
	if err := s.DB.Ping(r.Context()); err != nil {
		writeError(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	redisStatus := "disabled"
	if s.Redis != nil && s.Redis.Enabled() {
		if err := s.Redis.Ping(r.Context()); err != nil {
			redisStatus = "degraded"
		} else {
			redisStatus = "ok"
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ready",
		"dialect": s.DB.Dialect,
		"redis":   redisStatus,
	})
}

func (s *Server) handleSetupStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"initialized":       true,
		"allow_guest_view":  s.effectiveAllowGuestView(),
		"registration_mode": s.effectiveRegistrationMode(),
	})
}

// ---------- Auth ----------

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	cookieVal, sess, err := s.Auth.Login(r.Context(), body.Username, body.Password)
	if err != nil {
		s.recordAudit(r, nil, "auth.login_failed", "user", body.Username, nil, http.StatusUnauthorized)
		writeError(w, http.StatusUnauthorized, err.Error())
		return
	}
	s.setSessionCookies(w, cookieVal, sess.CSRFToken, sess.ExpiresAt)
	s.recordAudit(r, &sess.User, "auth.login", "user", sess.User.ID, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       sess.User,
		"csrf_token": sess.CSRFToken,
		"expires_at": sess.ExpiresAt,
	})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username   string `json:"username"`
		Password   string `json:"password"`
		InviteCode string `json:"invite_code"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	cookieVal, sess, err := s.Auth.Register(r.Context(), body.Username, body.Password, body.InviteCode, s.effectiveRegistrationMode())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.setSessionCookies(w, cookieVal, sess.CSRFToken, sess.ExpiresAt)
	s.recordAudit(r, &sess.User, "auth.register", "user", sess.User.ID, nil, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"user":       sess.User,
		"csrf_token": sess.CSRFToken,
		"expires_at": sess.ExpiresAt,
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		s.Auth.Logout(r.Context(), c.Value)
	}
	s.clearSessionCookies(w)
	writeJSON(w, http.StatusOK, map[string]string{"status": "logged_out"})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	ac := s.resolveAuth(r)
	if ac.User == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"authenticated":     false,
			"user":              nil,
			"allow_guest_view":  s.effectiveAllowGuestView(),
			"registration_mode": s.effectiveRegistrationMode(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated":     true,
		"user":              ac.User,
		"allow_guest_view":  s.effectiveAllowGuestView(),
		"registration_mode": s.effectiveRegistrationMode(),
	})
}

func (s *Server) handleUpdatePreferences(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var prefs auth.UserPreferences
	if err := decodeBody(r, &prefs); err != nil {
		writeError(w, http.StatusBadRequest, "invalid preferences payload")
		return
	}
	updated, err := s.Auth.UpdatePreferences(r.Context(), ac.User.ID, prefs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleListTokens(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "api", false)
	if !ok {
		return
	}
	tokens, err := s.Auth.ListAPITokens(r.Context(), ac.User.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, tokens)
}

func (s *Server) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "api", true)
	if !ok {
		return
	}
	var body struct {
		Name       string   `json:"name"`
		Scopes     []string `json:"scopes"`
		ExpireDays int      `json:"expire_days"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid token payload")
		return
	}
	var exp *time.Time
	if body.ExpireDays > 0 {
		t := time.Now().UTC().AddDate(0, 0, body.ExpireDays)
		exp = &t
	}
	raw, meta, err := s.Auth.IssueAPIToken(r.Context(), ac.User.ID, body.Name, body.Scopes, exp)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"token": raw, "meta": meta})
}

func (s *Server) handleRevokeToken(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "api", true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if err := s.Auth.RevokeAPIToken(r.Context(), ac.User.ID, id, ac.User.HasPermission("admin")); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "token not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

// ---------- Assets, Search, Timeline ----------

func (s *Server) handleListAssets(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	includeDeleted := queryBool(r, "include_deleted") && ac.User != nil && ac.User.HasPermission("admin")
	onlyDeleted := queryBool(r, "only_deleted") && ac.User != nil && ac.User.HasPermission("admin")

	res, err := s.Gallery.SearchAssets(r.Context(), gallery.AssetFilter{
		Query:          q.Get("q"),
		Source:         q.Get("source"),
		MediaType:      q.Get("media_type"),
		Rating:         q.Get("rating"),
		Artist:         q.Get("artist"),
		Uploader:       q.Get("uploader"),
		After:          q.Get("after"),
		Before:         q.Get("before"),
		TimeField:      q.Get("time_field"),
		SortBy:         q.Get("sort_by"),
		SortOrder:      q.Get("sort_order"),
		IncludeDeleted: includeDeleted,
		OnlyDeleted:    onlyDeleted,
		ExcludeAI:      queryBool(r, "exclude_ai"),
		Limit:          queryInt(r, "limit", 40),
		Offset:         queryInt(r, "offset", 0),
		Viewer:         ac.User,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleNaturalQuery(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	text := r.URL.Query().Get("q")
	plan := tags.ParseNaturalQuery(text, s.Gallery.Catalog, time.Now().UTC())
	writeJSON(w, http.StatusOK, plan)
}

func (s *Server) handleRandomAssets(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	items, err := s.Gallery.RandomAssets(r.Context(), queryInt(r, "count", 12), ac.User, q.Get("q"), q.Get("media_type"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleTimeline(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	res, err := s.Gallery.Timeline(r.Context(), gallery.AssetFilter{
		Query:     q.Get("q"),
		Source:    q.Get("source"),
		MediaType: q.Get("media_type"),
		Rating:    q.Get("rating"),
		After:     q.Get("after"),
		Before:    q.Get("before"),
		TimeField: q.Get("time_field"),
		SortOrder: q.Get("sort_order"),
		Limit:     queryInt(r, "limit", 80),
		Offset:    queryInt(r, "offset", 0),
		Viewer:    ac.User,
	}, q.Get("granularity"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUploadAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	maxMB := s.Config.Storage.MaxUploadMB
	if maxMB <= 0 {
		maxMB = 512
	}
	r.Body = http.MaxBytesReader(w, r.Body, int64(maxMB)<<20)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge,
				fmt.Sprintf("文件超过上传上限 (%d MB)，可在 config.yaml 中调大 storage.max_upload_mb", maxMB))
			return
		}
		writeError(w, http.StatusBadRequest, "invalid multipart upload: "+err.Error())
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "file field is required")
		return
	}
	defer file.Close()

	var canonicalTags []string
	if raw := strings.TrimSpace(r.FormValue("canonical_tags")); raw != "" {
		for _, part := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == ' ' || r == '\n' }) {
			if p := strings.TrimSpace(part); p != "" {
				canonicalTags = append(canonicalTags, p)
			}
		}
	}
	var isAI *bool
	if raw := strings.TrimSpace(r.FormValue("is_ai_generated")); raw != "" {
		b := raw == "1" || strings.EqualFold(raw, "true")
		isAI = &b
	}

	var fallbackTime *time.Time
	if rawMS := strings.TrimSpace(r.FormValue("last_modified_ms")); rawMS != "" {
		if ms, err := parseUnixMilliBounded(rawMS); err == nil {
			fallbackTime = &ms
		}
	}

	view, err := s.Gallery.IngestLocalUpload(r.Context(), gallery.UploadInput{
		Reader:           file,
		Filename:         header.Filename,
		Title:            r.FormValue("title"),
		ArtistID:         r.FormValue("artist_id"),
		ArtistName:       r.FormValue("artist_name"),
		AgeRating:        r.FormValue("age_rating"),
		Visibility:       r.FormValue("visibility"),
		IsAIGenerated:    isAI,
		CanonicalTags:    canonicalTags,
		UploaderUserID:   ac.User.ID,
		UploaderUsername: ac.User.Username,
		StorageStrategy:  r.FormValue("storage_strategy"),
		DuplicatePolicy:  r.FormValue("duplicate_policy"),
		FallbackTime:     fallbackTime,
	})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, view)
}

func (s *Server) handleCreateTextAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, gallery.MaxTextAssetBytes+64*1024)
	var body gallery.CreateTextInput
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid text asset payload")
		return
	}
	body.UploaderUserID = ac.User.ID
	body.UploaderUsername = ac.User.Username
	view, err := s.Gallery.CreateTextAsset(r.Context(), body)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "asset.text_create", "asset", view.AssetKey, map[string]any{"title": view.Title}, http.StatusCreated)
	writeJSON(w, http.StatusCreated, view)
}

func (s *Server) handleGetAssetText(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	asset, err := s.Gallery.GetAsset(r.Context(), key)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !canViewAsset(asset, ac.User) {
		writeError(w, http.StatusForbidden, "asset is restricted by visibility or rating policy")
		return
	}
	textView, err := s.Gallery.GetAssetText(r.Context(), key)
	if err != nil {
		if errors.Is(err, gallery.ErrNotTextAsset) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "text file not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAccess(r, ac.User, key, "text", http.StatusOK)
	writeJSON(w, http.StatusOK, textView)
}

func (s *Server) handleUpdateAssetText(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	key := r.PathValue("key")
	asset, err := s.Gallery.GetAsset(r.Context(), key)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ac.User.HasPermission("admin") && !ac.User.HasPermission("edit_tags") && asset.UploaderUserID != ac.User.ID {
		writeError(w, http.StatusForbidden, "insufficient permission to edit text content")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, gallery.MaxTextAssetBytes+64*1024)
	var body gallery.UpdateTextInput
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid text update payload")
		return
	}
	updated, err := s.Gallery.UpdateAssetText(r.Context(), key, body)
	if err != nil {
		if errors.Is(err, gallery.ErrNotTextAsset) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "asset.text_update", "asset", key, map[string]any{"size": updated.FileSize}, http.StatusOK)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleGetAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	asset, err := s.Gallery.GetAsset(r.Context(), key)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !canViewAsset(asset, ac.User) {
		writeError(w, http.StatusForbidden, "asset is restricted by visibility or rating policy")
		return
	}
	s.recordAccess(r, ac.User, key, "metadata", http.StatusOK)
	writeJSON(w, http.StatusOK, asset)
}

func canViewAsset(asset gallery.AssetView, user *auth.User) bool {
	if asset.DeletionStatus != "" && (user == nil || !user.HasPermission("admin")) {
		return false
	}
	if user == nil {
		if asset.Visibility != "public" {
			return false
		}
		return asset.AgeRating != "r18" && asset.AgeRating != "r18g"
	}
	if asset.Visibility != "public" && !user.HasPermission("admin") && asset.UploaderUserID != user.ID {
		return false
	}
	return true
}

func (s *Server) handlePatchAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	key := r.PathValue("key")
	var patch gallery.AssetPatch
	if err := decodeBody(r, &patch); err != nil {
		writeError(w, http.StatusBadRequest, "invalid patch payload")
		return
	}
	// Users with edit_tags may patch any field; asset uploaders may also edit their own description.
	descOnly := (patch.Description != nil || patch.ResetDescription) &&
		patch.Title == nil && patch.ArtistID == nil && patch.ArtistName == nil &&
		patch.AgeRating == nil && patch.Visibility == nil && patch.IsAIGenerated == nil &&
		patch.CanonicalTags == nil && patch.SourceTags == nil
	if !ac.User.HasPermission("edit_tags") {
		if !descOnly {
			writeError(w, http.StatusForbidden, "edit_tags permission required")
			return
		}
		existing, err := s.Gallery.GetAsset(r.Context(), key)
		if err != nil {
			if isNotFoundErr(err) {
				writeError(w, http.StatusNotFound, "asset not found")
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if existing.UploaderUserID != ac.User.ID {
			writeError(w, http.StatusForbidden, "insufficient permission to edit description")
			return
		}
	}
	patch.EditedBy = ac.User.Username
	updated, err := s.Gallery.UpdateAsset(r.Context(), key, patch)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "delete", true)
	if !ok {
		return
	}
	key := r.PathValue("key")
	updated, err := s.Gallery.SoftDeleteAsset(r.Context(), key, *ac.User, "deleted")
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "asset.delete", "asset", key, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleRestoreAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "delete", true)
	if !ok {
		return
	}
	key := r.PathValue("key")
	updated, err := s.Gallery.RestoreAsset(r.Context(), key)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "asset.restore", "asset", key, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleAssetFile(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	asset, err := s.Gallery.GetAsset(r.Context(), key)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !canViewAsset(asset, ac.User) {
		writeError(w, http.StatusForbidden, "asset is restricted")
		return
	}
	variant := r.URL.Query().Get("variant")
	absPath, _, err := s.Gallery.ResolveLocalFilePath(r.Context(), key, variant)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if _, err := os.Stat(absPath); err != nil {
		writeError(w, http.StatusNotFound, "file not found on disk")
		return
	}
	isOriginal := variant == "" || variant == "original"
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if gallery.IsTextAsset(asset.AssetMetadata) {
		ct := asset.MimeType
		if ct == "" || strings.HasPrefix(strings.ToLower(ct), "text/html") {
			ct = "text/plain; charset=utf-8"
		}
		w.Header().Set("Content-Type", ct)
	}
	if isOriginal && !gallery.IsTextAsset(asset.AssetMetadata) && asset.FileSHA256 != "" && strings.Contains(filepath.Base(absPath), asset.FileSHA256[:min(8, len(asset.FileSHA256))]) {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=60, must-revalidate")
	}
	accType := variant
	if accType == "" {
		accType = "original"
	}
	s.recordAccess(r, ac.User, key, accType, http.StatusOK)
	http.ServeFile(w, r, absPath)
}

// ---------- Tags ----------

func (s *Server) handleListCategories(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	writeJSON(w, http.StatusOK, s.Gallery.Catalog.ListCategories())
}

func (s *Server) handleListTags(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	cat := r.URL.Query().Get("category")
	writeJSON(w, http.StatusOK, map[string]any{
		"categories": s.Gallery.Catalog.ListCategories(),
		"tags":       s.Gallery.Catalog.ListTags(cat),
	})
}

func (s *Server) handleSuggestTags(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	q := r.URL.Query().Get("q")
	limit := queryInt(r, "limit", 20)
	writeJSON(w, http.StatusOK, s.Gallery.Catalog.Suggest(q, limit))
}

func (s *Server) handleTagStats(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	items, err := s.Gallery.TagStats(r.Context(), queryInt(r, "limit", 100), r.URL.Query().Get("category"), ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleGetTag(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	name, _ := url.PathUnescape(r.PathValue("name"))
	tag, ok := s.Gallery.Catalog.Get(name)
	if !ok {
		writeError(w, http.StatusNotFound, "tag not found")
		return
	}
	writeJSON(w, http.StatusOK, tag)
}

func (s *Server) handleCreateTag(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	var body struct {
		Name         string            `json:"name"`
		Category     string            `json:"category"`
		Aliases      []string          `json:"aliases"`
		Labels       map[string]string `json:"labels"`
		Implications []string          `json:"implications"`
		Suggestions  []string          `json:"suggestions"`
		Description  string            `json:"description"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid tag payload")
		return
	}
	created, err := s.Gallery.Catalog.AddTag(tags.TagInput{
		Name:         body.Name,
		Category:     body.Category,
		Aliases:      body.Aliases,
		Labels:       body.Labels,
		Implications: body.Implications,
		Suggestions:  body.Suggestions,
		Description:  body.Description,
	})
	if err != nil {
		status := http.StatusUnprocessableEntity
		if errors.Is(err, tags.ErrTagAlreadyExists) {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	if err := s.Gallery.PersistCatalog(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleUpdateTag(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	name, _ := url.PathUnescape(r.PathValue("name"))
	var body struct {
		Aliases      *[]string          `json:"aliases"`
		Labels       *map[string]string `json:"labels"`
		Implications *[]string          `json:"implications"`
		Suggestions  *[]string          `json:"suggestions"`
		Description  *string            `json:"description"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid tag update payload")
		return
	}
	updated, err := s.Gallery.Catalog.UpdateTag(name, body.Aliases, body.Labels, body.Implications, body.Suggestions, body.Description)
	if err != nil {
		status := http.StatusUnprocessableEntity
		if errors.Is(err, tags.ErrTagNotFound) {
			status = http.StatusNotFound
		}
		writeError(w, status, err.Error())
		return
	}
	if err := s.Gallery.PersistCatalog(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// ---------- Posts ----------

func (s *Server) handleListPosts(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	res, err := s.Gallery.ListPosts(r.Context(), q.Get("source"), q.Get("q"), queryInt(r, "limit", 30), queryInt(r, "offset", 0), ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUpsertPost(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "upload", true); !ok {
		return
	}
	var post archive.GalleryPost
	if err := decodeBody(r, &post); err != nil {
		writeError(w, http.StatusBadRequest, "invalid post payload")
		return
	}
	if strings.TrimSpace(post.SourceID) == "" {
		writeError(w, http.StatusBadRequest, "source_id is required")
		return
	}
	saved, err := s.Gallery.UpsertPost(r.Context(), post)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

// ---------- Entities ----------

func (s *Server) handleListEntities(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	q := r.URL.Query()
	items, err := s.Gallery.ListEntities(r.Context(), q.Get("type"), q.Get("q"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleUpsertEntity(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	var body struct {
		Type     string         `json:"type"`
		EntityID string         `json:"entity_id"`
		Name     string         `json:"name"`
		Metadata map[string]any `json:"metadata"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid entity payload")
		return
	}
	e, err := s.Gallery.UpsertEntity(r.Context(), body.Type, body.EntityID, body.Name, body.Metadata)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, e)
}

func (s *Server) handleGetEntity(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	e, err := s.Gallery.GetEntity(r.Context(), r.PathValue("id"))
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "entity not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (s *Server) handleEntityAssets(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	res, err := s.Gallery.EntityAssets(r.Context(), r.PathValue("id"), queryInt(r, "limit", 40), queryInt(r, "offset", 0), ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleLinkEntityAssets(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	var body struct {
		AssetKeys []string `json:"asset_keys"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid asset_keys payload")
		return
	}
	count, err := s.Gallery.LinkEntityAssets(r.Context(), r.PathValue("id"), body.AssetKeys)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"linked": count})
}

func (s *Server) handleUnlinkEntityAsset(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	if err := s.Gallery.UnlinkEntityAsset(r.Context(), r.PathValue("id"), r.PathValue("key")); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "unlinked"})
}

// ---------- Virtual Folders ----------

func (s *Server) handleListVirtualFolders(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	items, err := s.Gallery.ListVirtualFolders(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleUpsertVirtualFolder(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	var vf gallery.VirtualFolder
	if err := decodeBody(r, &vf); err != nil {
		writeError(w, http.StatusBadRequest, "invalid virtual folder payload")
		return
	}
	saved, err := s.Gallery.UpsertVirtualFolder(r.Context(), vf)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (s *Server) handleDeleteVirtualFolder(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "edit_tags", true); !ok {
		return
	}
	name, _ := url.PathUnescape(r.PathValue("name"))
	if err := s.Gallery.DeleteVirtualFolder(r.Context(), name); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "virtual folder not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// ---------- Core Admin ----------

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	stats, err := s.Gallery.Stats(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (s *Server) handleRebuildDB(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	ctx, cancel := ctxWithTimeout(r, 10*time.Minute)
	defer cancel()
	report, err := s.Gallery.RebuildDB(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "admin.rebuild_db", "database", "", map[string]any{"assets_indexed": report.AssetsIndexed, "posts_indexed": report.PostsIndexed}, http.StatusOK)
	writeJSON(w, http.StatusOK, report)
}

func (s *Server) handleVerifyArchive(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	checkHash := queryBool(r, "check_hash")
	ctx, cancel := ctxWithTimeout(r, 10*time.Minute)
	defer cancel()
	report, err := s.Gallery.Store.VerifyOriginals(ctx, checkHash)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, report)
}
