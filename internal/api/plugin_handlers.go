package api

import (
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/pluginbus"
)

// ==================== Internal Plugin API (/internal/plugin-api/v1/*) ====================
// Strictly authenticated with ephemeral scoped plugin token (X-Plugin-Token: nyp_...).
// The master encryption key never leaves Go Core.

func (s *Server) requirePluginGrant(w http.ResponseWriter, r *http.Request, permission string) (pluginbus.ScopedGrant, bool) {
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return pluginbus.ScopedGrant{}, false
	}
	raw := strings.TrimSpace(r.Header.Get("X-Plugin-Token"))
	grant, ok := s.Plugins.Tokens.Resolve(raw)
	if !ok {
		writeError(w, http.StatusUnauthorized, "invalid or expired plugin token")
		return pluginbus.ScopedGrant{}, false
	}
	if permission != "" && !grant.Allows(permission) {
		writeError(w, http.StatusForbidden, "plugin lacks required permission: "+permission)
		return pluginbus.ScopedGrant{}, false
	}
	return grant, true
}

func (s *Server) handleInternalPluginCredentials(w http.ResponseWriter, r *http.Request) {
	grant, ok := s.requirePluginGrant(w, r, "credentials")
	if !ok {
		return
	}
	cfg, err := s.Plugins.DecryptedConfigForPlugin(grant.PluginID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}

func (s *Server) handleInternalPluginAssets(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePluginGrant(w, r, "read_assets"); !ok {
		return
	}
	q := r.URL.Query()
	res, err := s.Gallery.SearchAssets(r.Context(), gallery.AssetFilter{
		Query:     q.Get("q"),
		Source:    q.Get("source"),
		SortBy:    q.Get("sort_by"),
		SortOrder: q.Get("sort_order"),
		Limit:     queryInt(r, "limit", 40),
		Offset:    queryInt(r, "offset", 0),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleInternalPluginIngestAsset(w http.ResponseWriter, r *http.Request) {
	grant, ok := s.requirePluginGrant(w, r, "write_assets")
	if !ok {
		return
	}
	var art pluginbus.ArtworkRecord
	if err := decodeBody(r, &art); err != nil {
		writeError(w, http.StatusBadRequest, "invalid artwork payload")
		return
	}
	cfg, _ := s.Plugins.DecryptedConfigForPlugin(grant.PluginID)
	proxyURL, _ := cfg["proxy_url"].(string)
	views, err := s.Plugins.IngestArtworkRecord(r.Context(), art, "", "", proxyURL, pluginbus.ScrapeOptions{})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, views)
}

func (s *Server) handleInternalPluginIngestPost(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePluginGrant(w, r, "write_assets"); !ok {
		return
	}
	var post pluginbus.PostRecord
	if err := decodeBody(r, &post); err != nil {
		writeError(w, http.StatusBadRequest, "invalid post payload")
		return
	}
	saved, err := s.Plugins.IngestPostRecord(r.Context(), post, nil)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (s *Server) handleInternalPluginCallService(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requirePluginGrant(w, r, "services"); !ok {
		return
	}
	capability, _ := url.PathUnescape(r.PathValue("capability"))
	var payload map[string]any
	_ = decodeBody(r, &payload)
	if payload == nil {
		payload = map[string]any{}
	}
	res, providerID, err := s.Plugins.CallService(r.Context(), capability, payload)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	w.Header().Set("X-Plugin-Provider", providerID)
	writeJSON(w, http.StatusOK, res)
}

// ==================== Public Plugin Management & Scrape APIs (/api/v1/plugins/*) ====================

func (s *Server) handleListPlugins(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "upload", false); !ok {
		return
	}
	if s.Plugins == nil {
		writeJSON(w, http.StatusOK, []pluginbus.PluginView{})
		return
	}
	writeJSON(w, http.StatusOK, s.Plugins.List())
}

func (s *Server) handlePluginRuntimes(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	if s.Plugins == nil {
		writeJSON(w, http.StatusOK, pluginbus.RuntimeInfo{})
		return
	}
	writeJSON(w, http.StatusOK, s.Plugins.RuntimeStatus())
}

func (s *Server) handleScanPlugins(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	if err := s.Plugins.Scan(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.Plugins.List())
}

func (s *Server) handleEnablePlugin(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	id := r.PathValue("id")
	view, err := s.Plugins.Enable(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "plugin.enable", "plugin", id, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleDisablePlugin(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	id := r.PathValue("id")
	force := queryBool(r, "force")
	view, err := s.Plugins.Disable(r.Context(), id, force)
	if err != nil {
		var depErr *pluginbus.DependentsError
		if errors.As(err, &depErr) {
			writeError(w, http.StatusConflict, depErr.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "plugin.disable", "plugin", id, map[string]any{"force": force}, http.StatusOK)
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleSavePluginConfig(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	var cfg map[string]any
	if err := decodeBody(r, &cfg); err != nil {
		writeError(w, http.StatusBadRequest, "invalid plugin config JSON")
		return
	}
	id := r.PathValue("id")
	view, err := s.Plugins.SaveConfig(r.Context(), id, cfg)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "plugin.config", "plugin", id, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handlePluginPreview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "upload", true); !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	var body struct {
		PluginID string `json:"plugin_id"`
		Target   string `json:"target"`
	}
	if err := decodeBody(r, &body); err != nil || strings.TrimSpace(body.Target) == "" {
		writeError(w, http.StatusBadRequest, "target is required")
		return
	}
	ctx, cancel := ctxWithTimeout(r, 60*time.Second)
	defer cancel()
	resp, pluginID, err := s.Plugins.Preview(ctx, body.PluginID, body.Target)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"plugin_id": pluginID,
		"artworks":  resp.Artworks,
		"posts":     resp.Posts,
	})
}

func (s *Server) handlePluginScrape(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	var body struct {
		PluginID        string `json:"plugin_id"`
		Target          string `json:"target"`
		StorageStrategy string `json:"storage_strategy"`
		Visibility      string `json:"visibility"`
		DuplicatePolicy string `json:"duplicate_policy"`
	}
	if err := decodeBody(r, &body); err != nil || strings.TrimSpace(body.Target) == "" {
		writeError(w, http.StatusBadRequest, "target is required")
		return
	}
	ctx, cancel := ctxWithTimeout(r, 3*time.Minute)
	defer cancel()
	outcome, err := s.Plugins.Scrape(ctx, ac.User, body.PluginID, body.Target, pluginbus.ScrapeOptions{
		StorageStrategy: body.StorageStrategy,
		Visibility:      body.Visibility,
		DuplicatePolicy: body.DuplicatePolicy,
	})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, outcome)
}

func (s *Server) handlePluginSyncLogs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "upload", false); !ok {
		return
	}
	if s.Plugins == nil {
		writeJSON(w, http.StatusOK, []pluginbus.SyncLogItem{})
		return
	}
	items, err := s.Plugins.ListSyncLogs(r.Context(), r.URL.Query().Get("plugin_id"), queryInt(r, "limit", 50))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handlePluginCallService(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	if s.Plugins == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin bus unavailable")
		return
	}
	capability, _ := url.PathUnescape(r.PathValue("capability"))
	var payload map[string]any
	_ = decodeBody(r, &payload)
	if payload == nil {
		payload = map[string]any{}
	}
	res, providerID, err := s.Plugins.CallService(r.Context(), capability, payload)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": providerID, "result": res})
}

func (s *Server) handlePluginBootstrapUV(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Plugins == nil || s.Plugins.Python == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin runtime unavailable")
		return
	}
	var body struct {
		MirrorURL        string `json:"mirror_url"`
		PrepareSharedEnv bool   `json:"prepare_shared_env"`
		ForceDownload    bool   `json:"force_download"`
	}
	_ = decodeBody(r, &body)
	ctx, cancel := ctxWithTimeout(r, 5*time.Minute)
	defer cancel()
	res, err := s.Plugins.Python.BootstrapUV(ctx, body.MirrorURL, body.PrepareSharedEnv, body.ForceDownload)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "runtime.bootstrap_uv", "runtime", "uv", map[string]any{"uv_path": res.UVPath, "version": res.Version}, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"result":  res,
		"runtime": s.Plugins.Python.Status(),
	})
}

func (s *Server) handlePluginTestPython(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	var body struct {
		PythonPath string `json:"python_path"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid payload")
		return
	}
	probe := pluginbus.ProbePython(r.Context(), body.PythonPath)
	writeJSON(w, http.StatusOK, probe)
}

func (s *Server) handlePluginRuntimeConfig(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Plugins == nil || s.Plugins.Python == nil {
		writeError(w, http.StatusServiceUnavailable, "plugin runtime unavailable")
		return
	}
	var body struct {
		PythonPath      string `json:"python_path"`
		UVPath          string `json:"uv_path"`
		AutoBootstrapUV bool   `json:"auto_bootstrap_uv"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid runtime config payload")
		return
	}
	pyPath := strings.TrimSpace(body.PythonPath)
	if pyPath != "" {
		probe := pluginbus.ProbePython(r.Context(), pyPath)
		if !probe.Valid {
			writeError(w, http.StatusUnprocessableEntity, "invalid python_path: "+probe.Error)
			return
		}
	}
	s.Plugins.Python.ConfiguredPythonPath = pyPath
	s.Plugins.Python.ConfiguredUVPath = strings.TrimSpace(body.UVPath)
	s.Plugins.Python.AutoBootstrapUV = body.AutoBootstrapUV
	s.Config.Plugins.PythonPath = pyPath
	s.Config.Plugins.UVPath = strings.TrimSpace(body.UVPath)
	s.Config.Plugins.AutoBootstrapUV = body.AutoBootstrapUV
	if s.ConfigPath != "" {
		_ = config.Save(s.ConfigPath, s.Config)
	}
	s.recordAudit(r, ac.User, "runtime.update_config", "runtime", "python", map[string]any{"python_path": pyPath, "auto_bootstrap_uv": body.AutoBootstrapUV}, http.StatusOK)
	writeJSON(w, http.StatusOK, s.Plugins.Python.Status())
}
