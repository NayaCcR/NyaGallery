package api

import (
	"bytes"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/media"
	"github.com/nayaccr/nyagallery/internal/storage"
	"github.com/nayaccr/nyagallery/internal/watch"
)

func parseUnixMilliBounded(raw string) (time.Time, error) {
	ms, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return time.Time{}, err
	}
	minMS := int64(315532800000) // 1980-01-01
	maxMS := time.Now().UTC().Add(24 * time.Hour).UnixMilli()
	if ms < minMS || ms > maxMS {
		return time.Time{}, errors.New("last_modified_ms out of valid range")
	}
	return time.UnixMilli(ms).UTC(), nil
}

// ---------- Remote URL Upload (SSRF-safe) ----------

func (s *Server) handleUploadURL(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	var body struct {
		URL             string   `json:"url"`
		Title           string   `json:"title"`
		ArtistID        string   `json:"artist_id"`
		ArtistName      string   `json:"artist_name"`
		AgeRating       string   `json:"age_rating"`
		Visibility      string   `json:"visibility"`
		IsAIGenerated   *bool    `json:"is_ai_generated"`
		CanonicalTags   []string `json:"canonical_tags"`
		StorageStrategy string   `json:"storage_strategy"`
		DuplicatePolicy string   `json:"duplicate_policy"`
	}
	if err := decodeBody(r, &body); err != nil || strings.TrimSpace(body.URL) == "" {
		writeError(w, http.StatusBadRequest, "url is required")
		return
	}
	maxMB := s.Config.Storage.MaxUploadMB
	if maxMB <= 0 {
		maxMB = 128
	}
	remote, err := gallery.FetchRemoteImage(r.Context(), body.URL, int64(maxMB)<<20)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	view, err := s.Gallery.IngestLocalUpload(r.Context(), gallery.UploadInput{
		Reader:           bytes.NewReader(remote.Content),
		Filename:         remote.Filename,
		Title:            body.Title,
		ArtistID:         body.ArtistID,
		ArtistName:       body.ArtistName,
		AgeRating:        body.AgeRating,
		Visibility:       body.Visibility,
		IsAIGenerated:    body.IsAIGenerated,
		CanonicalTags:    body.CanonicalTags,
		UploaderUserID:   ac.User.ID,
		UploaderUsername: ac.User.Username,
		StorageStrategy:  body.StorageStrategy,
		DuplicatePolicy:  body.DuplicatePolicy,
		OriginalURL:      strings.TrimSpace(body.URL),
	})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, view)
}

// ---------- Cloud Storage Strategies ----------

func (s *Server) handleListStorageStrategies(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "upload", false); !ok {
		return
	}
	if s.Storage == nil {
		writeJSON(w, http.StatusOK, []storage.StrategyConfig{})
		return
	}
	writeJSON(w, http.StatusOK, s.Storage.List())
}

func (s *Server) handleUpsertStorageStrategy(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Storage == nil {
		writeError(w, http.StatusServiceUnavailable, "storage manager unavailable")
		return
	}
	var cfg storage.StrategyConfig
	if err := decodeBody(r, &cfg); err != nil {
		writeError(w, http.StatusBadRequest, "invalid storage strategy payload")
		return
	}
	saved, err := s.Storage.Upsert(r.Context(), cfg)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "storage.upsert", "storage_strategy", saved.Name, map[string]any{"backend_type": saved.Type}, http.StatusOK)
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleTestStorageStrategy(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	if s.Storage == nil {
		writeError(w, http.StatusServiceUnavailable, "storage manager unavailable")
		return
	}
	var cfg storage.StrategyConfig
	if err := decodeBody(r, &cfg); err != nil {
		writeError(w, http.StatusBadRequest, "invalid storage strategy payload")
		return
	}
	ctx, cancel := ctxWithTimeout(r, 30*time.Second)
	defer cancel()
	if err := s.Storage.Test(ctx, cfg); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleDeleteStorageStrategy(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Storage == nil {
		writeError(w, http.StatusServiceUnavailable, "storage manager unavailable")
		return
	}
	name := r.PathValue("name")
	if err := s.Storage.Delete(r.Context(), name); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "storage strategy not found")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "storage.delete", "storage_strategy", name, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// ---------- Media & Transcode Queue ----------

func (s *Server) handleMediaStatus(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	if s.Media == nil {
		writeJSON(w, http.StatusOK, media.FFmpegStatus{Available: false})
		return
	}
	writeJSON(w, http.StatusOK, s.Media.RefreshFFmpeg())
}

func (s *Server) handleListTranscodeJobs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "upload", false); !ok {
		return
	}
	if s.Media == nil {
		writeJSON(w, http.StatusOK, []media.TranscodeJob{})
		return
	}
	q := r.URL.Query()
	jobs, err := s.Media.ListJobs(r.Context(), q.Get("asset_key"), q.Get("status"), queryInt(r, "limit", 50))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, jobs)
}

func (s *Server) handleTriggerTranscode(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	if s.Media == nil {
		writeError(w, http.StatusServiceUnavailable, "transcode queue unavailable")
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
	if !ac.User.HasPermission("admin") && asset.UploaderUserID != ac.User.ID {
		writeError(w, http.StatusForbidden, "only administrators or the asset uploader may trigger transcoding")
		return
	}
	var body struct {
		TargetFormat string `json:"target_format"`
	}
	_ = decodeBody(r, &body)
	if body.TargetFormat == "" {
		body.TargetFormat = "auto"
	}
	job, err := s.Media.Enqueue(r.Context(), key, body.TargetFormat)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

// ---------- Watch Directory Importer ----------

func (s *Server) handleListWatchDirs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	if s.Watch == nil {
		writeJSON(w, http.StatusOK, []watch.WatchDir{})
		return
	}
	dirs, err := s.Watch.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, dirs)
}

func (s *Server) handleUpsertWatchDir(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	if s.Watch == nil {
		writeError(w, http.StatusServiceUnavailable, "watch manager unavailable")
		return
	}
	var in watch.WatchDir
	if err := decodeBody(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, "invalid watch directory payload")
		return
	}
	saved, err := s.Watch.Upsert(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleDeleteWatchDir(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	if s.Watch == nil {
		writeError(w, http.StatusServiceUnavailable, "watch manager unavailable")
		return
	}
	if err := s.Watch.Delete(r.Context(), r.PathValue("id")); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "watch directory not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleScanWatchDir(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", true); !ok {
		return
	}
	if s.Watch == nil {
		writeError(w, http.StatusServiceUnavailable, "watch manager unavailable")
		return
	}
	ctx, cancel := ctxWithTimeout(r, 5*time.Minute)
	defer cancel()
	report, err := s.Watch.ScanDir(ctx, r.PathValue("id"))
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "watch directory not found")
			return
		}
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, report)
}
