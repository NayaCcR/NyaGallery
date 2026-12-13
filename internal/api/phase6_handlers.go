package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"

	"github.com/nayaccr/nyagallery/internal/gallery"
)

func (s *Server) importManager() *gallery.ImportManager {
	if s.Import == nil {
		s.Import = gallery.NewImportManager(s.Gallery)
	}
	return s.Import
}

// ---------- Share Groups & Invites ----------

func (s *Server) handleListGroups(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	items, err := s.Gallery.ListUserGroups(r.Context(), *ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleCreateGroup(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid group payload")
		return
	}
	g, err := s.Gallery.CreateGroup(r.Context(), *ac.User, body.Name, body.Description)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, g)
}

func (s *Server) handleGetGroup(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	detail, err := s.Gallery.GetGroupDetail(r.Context(), r.PathValue("id"), *ac.User)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "group not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleDeleteGroup(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.DeleteGroup(r.Context(), r.PathValue("id"), *ac.User); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "group not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleInviteGroupMember(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Username string `json:"username"`
		Role     string `json:"role"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid invite payload")
		return
	}
	inv, err := s.Gallery.InviteGroupMember(r.Context(), r.PathValue("id"), *ac.User, body.Username, body.Role)
	if err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, inv)
}

func (s *Server) handleListMyGroupInvites(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	items, err := s.Gallery.ListMyGroupInvites(r.Context(), ac.User.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleRespondGroupInvite(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Accept bool `json:"accept"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid response payload")
		return
	}
	if err := s.Gallery.RespondGroupInvite(r.Context(), r.PathValue("id"), *ac.User, body.Accept); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "invite not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleUpdateGroupMember(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Role string `json:"role"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid member payload")
		return
	}
	if err := s.Gallery.UpdateGroupMemberRole(r.Context(), r.PathValue("id"), r.PathValue("userId"), body.Role, *ac.User); err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

func (s *Server) handleRemoveGroupMember(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.RemoveGroupMember(r.Context(), r.PathValue("id"), r.PathValue("userId"), *ac.User); err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

// ---------- Shared Albums & Album ACL / Public Links ----------

func (s *Server) handleListAlbums(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	items, err := s.Gallery.ListAlbums(r.Context(), ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleCreateAlbum(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Visibility  string `json:"visibility"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid album payload")
		return
	}
	al, err := s.Gallery.CreateAlbum(r.Context(), *ac.User, body.Name, body.Description, body.Visibility)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, al)
}

func (s *Server) handleGetAlbum(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	detail, err := s.Gallery.GetAlbumDetail(r.Context(), r.PathValue("id"), ac.User)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "album not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleUpdateAlbum(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Name          *string `json:"name"`
		Description   *string `json:"description"`
		Visibility    *string `json:"visibility"`
		CoverAssetKey *string `json:"cover_asset_key"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid album update payload")
		return
	}
	al, err := s.Gallery.UpdateAlbum(r.Context(), r.PathValue("id"), *ac.User, body.Name, body.Description, body.Visibility, body.CoverAssetKey)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "album not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, al)
}

func (s *Server) handleDeleteAlbum(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.DeleteAlbum(r.Context(), r.PathValue("id"), *ac.User); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "album not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleAddAlbumAssets(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		AssetKeys []string `json:"asset_keys"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid asset_keys payload")
		return
	}
	n, err := s.Gallery.AddAlbumAssets(r.Context(), r.PathValue("id"), body.AssetKeys, *ac.User)
	if err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"added": n})
}

func (s *Server) handleRemoveAlbumAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.RemoveAlbumAsset(r.Context(), r.PathValue("id"), r.PathValue("key"), *ac.User); err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

func (s *Server) handleSetAlbumACL(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Permission string `json:"permission"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid acl payload")
		return
	}
	if err := s.Gallery.SetAlbumGroupACL(r.Context(), r.PathValue("id"), r.PathValue("groupId"), body.Permission, *ac.User); err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "saved"})
}

func (s *Server) handleRemoveAlbumACL(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.RemoveAlbumGroupACL(r.Context(), r.PathValue("id"), r.PathValue("groupId"), *ac.User); err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

func (s *Server) handleCreateAlbumShareLink(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Password   string `json:"password"`
		ExpireDays int    `json:"expire_days"`
		MaxUses    int    `json:"max_uses"`
	}
	_ = decodeBody(r, &body)
	token, meta, err := s.Gallery.CreateAlbumShareLink(r.Context(), s.Auth.Box, r.PathValue("id"), *ac.User, body.Password, body.ExpireDays, body.MaxUses)
	if err != nil {
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token": token,
		"url":   "/album-share/" + url.PathEscape(token),
		"meta":  meta,
	})
}

func (s *Server) handleRevokeAlbumShareLink(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.RevokeAlbumShareLink(r.Context(), r.PathValue("id"), *ac.User); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "album share link not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

func (s *Server) handleResolveAlbumShareLink(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	password := extractSharePassword(r)
	resolved, err := s.Gallery.ResolveAlbumShareLink(r.Context(), s.Auth.Box, token, password, true)
	if err != nil {
		writeShareAuthError(w, err)
		return
	}
	pwQuery := ""
	if password != "" {
		pwQuery = "&password=" + url.QueryEscape(password)
	}
	for i := range resolved.Assets {
		ek := url.PathEscape(resolved.Assets[i].AssetKey)
		et := url.PathEscape(token)
		resolved.Assets[i].OriginalAPI = fmt.Sprintf("/api/v1/album-share/%s/assets/%s/file?variant=original%s", et, ek, pwQuery)
		resolved.Assets[i].PreviewAPI = fmt.Sprintf("/api/v1/album-share/%s/assets/%s/file?variant=preview%s", et, ek, pwQuery)
		resolved.Assets[i].ThumbAPI = fmt.Sprintf("/api/v1/album-share/%s/assets/%s/file?variant=thumb%s", et, ek, pwQuery)
	}
	writeJSON(w, http.StatusOK, resolved)
}

func (s *Server) handleAlbumShareAssetFile(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	key := r.PathValue("key")
	password := extractSharePassword(r)
	resolved, err := s.Gallery.ResolveAlbumShareLink(r.Context(), s.Auth.Box, token, password, false)
	if err != nil {
		writeShareAuthError(w, err)
		return
	}
	allowed := false
	for _, a := range resolved.Assets {
		if a.AssetKey == key {
			allowed = true
			break
		}
	}
	if !allowed {
		writeError(w, http.StatusNotFound, "asset not in shared album")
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
	w.Header().Set("Cache-Control", "private, max-age=60, must-revalidate")
	http.ServeFile(w, r, absPath)
}

// ---------- Personal Short Links & Share Links Management ----------

func (s *Server) handleListMyShortLinks(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	items, err := s.Gallery.ListUserShortLinks(r.Context(), *ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleUpdateShortLink(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		Slug       *string `json:"slug"`
		ExpireDays *int    `json:"expire_days"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid short link update payload")
		return
	}
	updated, err := s.Gallery.UpdateShortLink(r.Context(), r.PathValue("id"), *ac.User, body.Slug, body.ExpireDays)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "short link not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleListMyShareLinks(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	items, err := s.Gallery.ListUserShareLinks(r.Context(), *ac.User)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

// ---------- Saved Timeline Views ----------

func (s *Server) handleListTimelineViews(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	items, err := s.Gallery.ListTimelineViews(r.Context(), ac.User.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleSaveTimelineView(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body gallery.TimelineView
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid timeline view payload")
		return
	}
	saved, err := s.Gallery.SaveTimelineView(r.Context(), ac.User.ID, body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (s *Server) handleDeleteTimelineView(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if err := s.Gallery.DeleteTimelineView(r.Context(), ac.User.ID, r.PathValue("id")); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// ---------- Batch Import Jobs ----------

func (s *Server) handleListImportJobs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	items, err := s.importManager().ListJobs(r.Context(), queryInt(r, "limit", 30))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleCreateImportJob(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	var body struct {
		SourceType string                  `json:"source_type"`
		Config     gallery.ImportJobConfig `json:"config"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid import job payload")
		return
	}
	job, err := s.importManager().CreateJob(r.Context(), *ac.User, body.SourceType, body.Config)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "import.create", "import_job", job.ID, map[string]any{"source_type": job.SourceType}, http.StatusCreated)
	writeJSON(w, http.StatusCreated, job)
}

func (s *Server) handleGetImportJob(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	job, err := s.importManager().GetJob(r.Context(), r.PathValue("id"))
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "import job not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handlePauseImportJob(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	job, err := s.importManager().PauseJob(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleResumeImportJob(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	job, err := s.importManager().ResumeJob(r.Context(), r.PathValue("id"), *ac.User)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleRetryFailedImportJob(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	job, err := s.importManager().RetryFailedJob(r.Context(), r.PathValue("id"), *ac.User)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, job)
}

func (s *Server) handleCancelImportJob(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	job, err := s.importManager().CancelJob(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, job)
}
