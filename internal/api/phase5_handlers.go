package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/media"
)

var chunkIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

// ---------- Siblings, Bulk Operations, Permanent Purge, Sensitive Count ----------

func (s *Server) handleAssetSiblings(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	items, err := s.Gallery.AssetSiblings(r.Context(), key, ac.User)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		if errors.Is(err, gallery.ErrForbidden) {
			writeError(w, http.StatusForbidden, "asset is restricted")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"asset_key": key,
		"total":     len(items),
		"items":     items,
	})
}

func (s *Server) handleSensitiveCount(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	includeDeleted := queryBool(r, "include_deleted") && ac.User != nil && ac.User.HasPermission("admin")
	onlyDeleted := queryBool(r, "only_deleted") && ac.User != nil && ac.User.HasPermission("admin")

	counts, err := s.Gallery.SensitiveHiddenCount(r.Context(), gallery.AssetFilter{
		Query:          q.Get("q"),
		Source:         q.Get("source"),
		MediaType:      q.Get("media_type"),
		Rating:         q.Get("rating"),
		Artist:         q.Get("artist"),
		Uploader:       q.Get("uploader"),
		After:          q.Get("after"),
		Before:         q.Get("before"),
		TimeField:      q.Get("time_field"),
		IncludeDeleted: includeDeleted,
		OnlyDeleted:    onlyDeleted,
		ExcludeAI:      queryBool(r, "exclude_ai"),
		Viewer:         ac.User,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, counts)
}

func (s *Server) handleBulkAssets(w http.ResponseWriter, r *http.Request) {
	var body gallery.BulkAssetRequest
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid bulk payload")
		return
	}
	perm := "edit_tags"
	if act := strings.ToLower(strings.TrimSpace(body.Action)); act == "delete" || act == "restore" {
		perm = "delete"
	}
	ac, ok := s.requireAuth(w, r, perm, true)
	if !ok {
		return
	}
	res, err := s.Gallery.BulkUpdateAssets(r.Context(), body, *ac.User)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "asset.bulk_"+res.Action, "asset", fmt.Sprintf("%d", res.Processed), map[string]any{
		"action":    res.Action,
		"processed": res.Processed,
		"skipped":   res.Skipped,
	}, http.StatusOK)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handlePurgeAsset(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	key := r.PathValue("key")
	if err := s.Gallery.PurgeAsset(r.Context(), key); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "asset.purge", "asset", key, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "purged", "asset_key": key})
}

// ---------- Direct Image & Random Image API ----------

func (s *Server) serveDirectRandomImage(w http.ResponseWriter, r *http.Request, query string) {
	ac, ok := s.requireRead(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	source := q.Get("source")
	orientation := q.Get("orientation")
	asset, err := s.Gallery.PickRandomPublicAsset(r.Context(), query, source, orientation)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "no matching public image found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if strings.EqualFold(q.Get("format"), "json") {
		writeJSON(w, http.StatusOK, asset)
		return
	}
	variant := strings.TrimSpace(q.Get("variant"))
	if variant == "" {
		variant = "preview"
	}
	absPath, _, err := s.Gallery.ResolveLocalFilePath(r.Context(), asset.AssetKey, variant)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if _, err := os.Stat(absPath); err != nil {
		writeError(w, http.StatusNotFound, "file not found on disk")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Asset-Key", asset.AssetKey)
	s.recordAccess(r, ac.User, asset.AssetKey, "direct_"+variant, http.StatusOK)
	http.ServeFile(w, r, absPath)
}

func (s *Server) handleDirectImageRandom(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if tag := strings.TrimSpace(r.URL.Query().Get("tag")); tag != "" {
		if q == "" {
			q = tag
		} else {
			q = q + " " + tag
		}
	}
	s.serveDirectRandomImage(w, r, q)
}

func (s *Server) handleDirectImageByTag(w http.ResponseWriter, r *http.Request) {
	tag, _ := url.PathUnescape(r.PathValue("tag"))
	tag = strings.TrimSpace(tag)
	if tag == "" {
		writeError(w, http.StatusBadRequest, "tag is required")
		return
	}
	extraQ := strings.TrimSpace(r.URL.Query().Get("q"))
	query := tag
	if extraQ != "" {
		query = tag + " " + extraQ
	}
	s.serveDirectRandomImage(w, r, query)
}

// ---------- Transcode Bulk & Per-Job Controls ----------

func (s *Server) handleRetryTranscodeJob(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Media == nil {
		writeError(w, http.StatusServiceUnavailable, "media queue unavailable")
		return
	}
	jobID := strings.TrimSpace(r.PathValue("id"))
	if jobID == "" {
		writeError(w, http.StatusBadRequest, "job id is required")
		return
	}
	job, err := s.Media.RetryJob(r.Context(), jobID)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "transcode job not found")
			return
		}
		if errors.Is(err, media.ErrJobRunning) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "transcode.retry_job", "transcode_job", job.ID, map[string]any{"asset_key": job.AssetKey}, http.StatusOK)
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleRetrySelectedTranscodes(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Media == nil {
		writeError(w, http.StatusServiceUnavailable, "media queue unavailable")
		return
	}
	var body struct {
		JobIDs []string `json:"job_ids"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid retry payload")
		return
	}
	if len(body.JobIDs) == 0 {
		writeError(w, http.StatusBadRequest, "job_ids is required")
		return
	}
	n, err := s.Media.RetryJobs(r.Context(), body.JobIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "transcode.retry_selected", "transcode", "", map[string]any{"requested": len(body.JobIDs), "requeued": n}, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]int64{"requeued": n})
}

func (s *Server) handleRetryFailedTranscodes(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Media == nil {
		writeError(w, http.StatusServiceUnavailable, "media queue unavailable")
		return
	}
	n, err := s.Media.RetryFailed(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "transcode.retry_failed", "transcode", "", map[string]any{"count": n}, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]int64{"requeued": n})
}

func (s *Server) handleCancelPendingTranscodes(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Media == nil {
		writeError(w, http.StatusServiceUnavailable, "media queue unavailable")
		return
	}
	n, err := s.Media.CancelPending(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "transcode.cancel_pending", "transcode", "", map[string]any{"count": n}, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]int64{"cancelled": n})
}

// ---------- Profile, Password & Avatar ----------

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
		NewUsername     string `json:"new_username"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid password payload")
		return
	}
	wasFirstLogin := ac.User.MustChangePassword
	updated, err := s.Auth.ChangeCredentials(r.Context(), ac.User.ID, body.CurrentPassword, body.NewPassword, body.NewUsername)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	action := "auth.password_change"
	if wasFirstLogin {
		action = "auth.first_login_setup"
	}
	detail := map[string]any{}
	if updated.Username != ac.User.Username {
		detail["old_username"] = ac.User.Username
		detail["new_username"] = updated.Username
	}
	s.recordAudit(r, &updated, action, "user", updated.ID, detail, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "updated",
		"user":   updated,
	})
}

func (s *Server) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		DisplayName string `json:"display_name"`
		Bio         string `json:"bio"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid profile payload")
		return
	}
	updated, err := s.Auth.UpdateProfile(r.Context(), ac.User.ID, body.DisplayName, body.Bio)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleUploadAvatar(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
	if err := r.ParseMultipartForm(4 << 20); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "头像文件不能超过 4 MB")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid avatar upload")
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

	data, err := io.ReadAll(io.LimitReader(file, (4<<20)+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed reading avatar file")
		return
	}
	if len(data) == 0 || len(data) > 4<<20 {
		writeError(w, http.StatusBadRequest, "avatar must be between 1 byte and 4 MB")
		return
	}

	probe := archive.ProbeImageHeader(data, header.Filename)
	var ext string
	switch probe.MimeType {
	case "image/png":
		ext = ".png"
	case "image/jpeg":
		ext = ".jpg"
	case "image/webp":
		ext = ".webp"
	case "image/gif":
		ext = ".gif"
	default:
		writeError(w, http.StatusUnprocessableEntity, "avatar must be PNG, JPEG, WebP, or GIF")
		return
	}

	prevRel, _ := s.Auth.GetAvatarPath(r.Context(), ac.User.ID)
	suffix, _ := appcrypto.RandomToken(4)
	relPath := fmt.Sprintf("avatars/user_%s_%s%s", archive.SafeKeyPart(ac.User.ID), archive.SafeKeyPart(suffix), ext)
	absPath, err := archive.SafeJoinUnder(s.Gallery.Store.Root, relPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := os.WriteFile(absPath, data, 0o644); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.Auth.SetAvatarPath(r.Context(), ac.User.ID, relPath); err != nil {
		_ = os.Remove(absPath)
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if prevRel != "" && prevRel != relPath {
		if prevAbs, pErr := archive.SafeJoinUnder(s.Gallery.Store.Root, prevRel); pErr == nil {
			_ = os.Remove(prevAbs)
		}
	}
	updated, err := s.Auth.GetUserByID(r.Context(), ac.User.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteAvatar(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	prevRel, _ := s.Auth.GetAvatarPath(r.Context(), ac.User.ID)
	if err := s.Auth.SetAvatarPath(r.Context(), ac.User.ID, ""); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if prevRel != "" {
		if prevAbs, pErr := archive.SafeJoinUnder(s.Gallery.Store.Root, prevRel); pErr == nil {
			_ = os.Remove(prevAbs)
		}
	}
	updated, err := s.Auth.GetUserByID(r.Context(), ac.User.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleGetUserAvatar(w http.ResponseWriter, r *http.Request) {
	userID := r.PathValue("id")
	relPath, err := s.Auth.GetAvatarPath(r.Context(), userID)
	if err != nil || relPath == "" {
		writeError(w, http.StatusNotFound, "avatar not found")
		return
	}
	absPath, err := archive.SafeJoinUnder(s.Gallery.Store.Root, relPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "avatar not found")
		return
	}
	if _, err := os.Stat(absPath); err != nil {
		writeError(w, http.StatusNotFound, "avatar not found")
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=3600, must-revalidate")
	http.ServeFile(w, r, absPath)
}

// ---------- Chunked Resumable Upload ----------

type chunkUploadMeta struct {
	UploadID        string   `json:"upload_id"`
	UserID          string   `json:"user_id"`
	Username        string   `json:"username"`
	Filename        string   `json:"filename"`
	TotalSize       int64    `json:"total_size"`
	ChunkSize       int64    `json:"chunk_size"`
	TotalChunks     int      `json:"total_chunks"`
	Title           string   `json:"title"`
	ArtistID        string   `json:"artist_id"`
	ArtistName      string   `json:"artist_name"`
	AgeRating       string   `json:"age_rating"`
	Visibility      string   `json:"visibility"`
	IsAIGenerated   *bool    `json:"is_ai_generated,omitempty"`
	CanonicalTags   []string `json:"canonical_tags,omitempty"`
	StorageStrategy string   `json:"storage_strategy"`
	DuplicatePolicy string   `json:"duplicate_policy"`
	LastModifiedMS  string   `json:"last_modified_ms,omitempty"`
	CreatedAt       string   `json:"created_at"`
}

func (s *Server) chunkSessionDir(uploadID string) (string, error) {
	if !chunkIDPattern.MatchString(uploadID) {
		return "", errors.New("invalid upload_id")
	}
	return archive.SafeJoinUnder(s.Gallery.Store.Root, filepath.Join("original", ".chunks", uploadID))
}

func readChunkMeta(dir string) (chunkUploadMeta, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "meta.json"))
	if err != nil {
		return chunkUploadMeta{}, err
	}
	var m chunkUploadMeta
	if err := json.Unmarshal(raw, &m); err != nil {
		return chunkUploadMeta{}, err
	}
	return m, nil
}

func listReceivedChunks(dir string) []int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []int{}
	}
	out := []int{}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".part") {
			continue
		}
		if idx, err := strconv.Atoi(strings.TrimSuffix(name, ".part")); err == nil && idx >= 0 {
			out = append(out, idx)
		}
	}
	sort.Ints(out)
	return out
}

func (s *Server) pruneStaleChunkSessions() {
	root, err := archive.SafeJoinUnder(s.Gallery.Store.Root, filepath.Join("original", ".chunks"))
	if err != nil {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-24 * time.Hour)
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
			_ = os.RemoveAll(filepath.Join(root, e.Name()))
		}
	}
}

func (s *Server) handleChunkInit(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	var body struct {
		Filename        string   `json:"filename"`
		TotalSize       int64    `json:"total_size"`
		ChunkSize       int64    `json:"chunk_size"`
		Title           string   `json:"title"`
		ArtistID        string   `json:"artist_id"`
		ArtistName      string   `json:"artist_name"`
		AgeRating       string   `json:"age_rating"`
		Visibility      string   `json:"visibility"`
		IsAIGenerated   *bool    `json:"is_ai_generated"`
		CanonicalTags   []string `json:"canonical_tags"`
		StorageStrategy string   `json:"storage_strategy"`
		DuplicatePolicy string   `json:"duplicate_policy"`
		LastModifiedMS  string   `json:"last_modified_ms"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid chunk init payload")
		return
	}
	if strings.TrimSpace(body.Filename) == "" || body.TotalSize <= 0 {
		writeError(w, http.StatusBadRequest, "filename and positive total_size are required")
		return
	}
	maxMB := s.Config.Storage.MaxUploadMB
	if maxMB <= 0 {
		maxMB = 512
	}
	if body.TotalSize > int64(maxMB)<<20 {
		writeError(w, http.StatusRequestEntityTooLarge,
			fmt.Sprintf("文件超过上传上限 (%d MB)，可在 config.yaml 中调大 storage.max_upload_mb", maxMB))
		return
	}
	chunkSize := body.ChunkSize
	if chunkSize <= 0 {
		chunkSize = 4 << 20 // 4 MiB default
	}
	if chunkSize < 256<<10 {
		chunkSize = 256 << 10
	}
	if chunkSize > 16<<20 {
		chunkSize = 16 << 20
	}
	totalChunks := int((body.TotalSize + chunkSize - 1) / chunkSize)
	if totalChunks <= 0 || totalChunks > 2048 {
		writeError(w, http.StatusBadRequest, "chunk count out of allowed range (1..2048)")
		return
	}

	uploadID, err := appcrypto.RandomToken(16)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	dir, err := s.chunkSessionDir(uploadID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	go s.pruneStaleChunkSessions()

	meta := chunkUploadMeta{
		UploadID:        uploadID,
		UserID:          ac.User.ID,
		Username:        ac.User.Username,
		Filename:        filepath.Base(body.Filename),
		TotalSize:       body.TotalSize,
		ChunkSize:       chunkSize,
		TotalChunks:     totalChunks,
		Title:           body.Title,
		ArtistID:        body.ArtistID,
		ArtistName:      body.ArtistName,
		AgeRating:       body.AgeRating,
		Visibility:      body.Visibility,
		IsAIGenerated:   body.IsAIGenerated,
		CanonicalTags:   body.CanonicalTags,
		StorageStrategy: body.StorageStrategy,
		DuplicatePolicy: body.DuplicatePolicy,
		LastModifiedMS:  body.LastModifiedMS,
		CreatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
	raw, _ := json.MarshalIndent(meta, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "meta.json"), raw, 0o644); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"upload_id":    uploadID,
		"chunk_size":   chunkSize,
		"total_chunks": totalChunks,
	})
}

func (s *Server) handleChunkStatus(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", false)
	if !ok {
		return
	}
	dir, err := s.chunkSessionDir(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	meta, err := readChunkMeta(dir)
	if err != nil {
		writeError(w, http.StatusNotFound, "upload session not found")
		return
	}
	if meta.UserID != ac.User.ID && !ac.User.HasPermission("admin") {
		writeError(w, http.StatusForbidden, "forbidden upload session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"upload_id":    meta.UploadID,
		"filename":     meta.Filename,
		"chunk_size":   meta.ChunkSize,
		"total_chunks": meta.TotalChunks,
		"received":     listReceivedChunks(dir),
	})
}

func (s *Server) handleChunkPut(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	dir, err := s.chunkSessionDir(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	meta, err := readChunkMeta(dir)
	if err != nil {
		writeError(w, http.StatusNotFound, "upload session not found")
		return
	}
	if meta.UserID != ac.User.ID && !ac.User.HasPermission("admin") {
		writeError(w, http.StatusForbidden, "forbidden upload session")
		return
	}
	idx, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || idx < 0 || idx >= meta.TotalChunks {
		writeError(w, http.StatusBadRequest, "chunk index out of range")
		return
	}
	limit := meta.ChunkSize + 1024
	if limit > 17<<20 {
		limit = 17 << 20
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	partPath := filepath.Join(dir, fmt.Sprintf("%d.part", idx))
	tmpPath := partPath + ".tmp"
	f, err := os.Create(tmpPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	written, copyErr := io.Copy(f, r.Body)
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		writeError(w, http.StatusBadRequest, "failed writing chunk")
		return
	}
	if err := os.Rename(tmpPath, partPath); err != nil {
		_ = os.Remove(tmpPath)
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"index": idx,
		"bytes": written,
	})
}

type sequentialChunkReader struct {
	dir     string
	total   int
	current int
	file    *os.File
}

func (sr *sequentialChunkReader) Read(p []byte) (int, error) {
	for {
		if sr.file == nil {
			if sr.current >= sr.total {
				return 0, io.EOF
			}
			f, err := os.Open(filepath.Join(sr.dir, fmt.Sprintf("%d.part", sr.current)))
			if err != nil {
				return 0, err
			}
			sr.file = f
		}
		n, err := sr.file.Read(p)
		if n > 0 {
			return n, nil
		}
		if err == io.EOF {
			_ = sr.file.Close()
			sr.file = nil
			sr.current++
			continue
		}
		return 0, err
	}
}

func (sr *sequentialChunkReader) Close() error {
	if sr.file != nil {
		err := sr.file.Close()
		sr.file = nil
		return err
	}
	return nil
}

func (s *Server) handleChunkComplete(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "upload", true)
	if !ok {
		return
	}
	dir, err := s.chunkSessionDir(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	meta, err := readChunkMeta(dir)
	if err != nil {
		writeError(w, http.StatusNotFound, "upload session not found")
		return
	}
	if meta.UserID != ac.User.ID && !ac.User.HasPermission("admin") {
		writeError(w, http.StatusForbidden, "forbidden upload session")
		return
	}

	missing := []int{}
	for i := 0; i < meta.TotalChunks; i++ {
		if _, statErr := os.Stat(filepath.Join(dir, fmt.Sprintf("%d.part", i))); statErr != nil {
			missing = append(missing, i)
		}
	}
	if len(missing) > 0 {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("missing %d chunk(s), first missing index: %d", len(missing), missing[0]))
		return
	}

	var fallbackTime *time.Time
	if meta.LastModifiedMS != "" {
		if t, pErr := parseUnixMilliBounded(meta.LastModifiedMS); pErr == nil {
			fallbackTime = &t
		}
	}

	reader := &sequentialChunkReader{dir: dir, total: meta.TotalChunks}
	defer reader.Close()

	view, err := s.Gallery.IngestLocalUpload(r.Context(), gallery.UploadInput{
		Reader:           reader,
		Filename:         meta.Filename,
		Title:            meta.Title,
		ArtistID:         meta.ArtistID,
		ArtistName:       meta.ArtistName,
		AgeRating:        meta.AgeRating,
		Visibility:       meta.Visibility,
		IsAIGenerated:    meta.IsAIGenerated,
		CanonicalTags:    meta.CanonicalTags,
		UploaderUserID:   ac.User.ID,
		UploaderUsername: ac.User.Username,
		StorageStrategy:  meta.StorageStrategy,
		DuplicatePolicy:  meta.DuplicatePolicy,
		FallbackTime:     fallbackTime,
	})
	_ = reader.Close()
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	_ = os.RemoveAll(dir)
	writeJSON(w, http.StatusCreated, view)
}

// ---------- Likes & Comments ----------

func (s *Server) handleGetAssetLikes(w http.ResponseWriter, r *http.Request) {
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
	uid := ""
	if ac.User != nil {
		uid = ac.User.ID
	}
	summary, err := s.Gallery.GetAssetLikes(r.Context(), key, uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleSetAssetLike(liked bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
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
		if !canViewAsset(asset, ac.User) {
			writeError(w, http.StatusForbidden, "asset is restricted")
			return
		}
		summary, err := s.Gallery.SetAssetLike(r.Context(), key, ac.User.ID, liked)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, summary)
	}
}

func (s *Server) handleListComments(w http.ResponseWriter, r *http.Request) {
	if !s.effectiveCommentsEnabled() {
		writeError(w, http.StatusForbidden, "comments module is disabled")
		return
	}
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
	items, err := s.Gallery.ListComments(r.Context(), key)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleCreateComment(w http.ResponseWriter, r *http.Request) {
	if !s.effectiveCommentsEnabled() {
		writeError(w, http.StatusForbidden, "comments module is disabled")
		return
	}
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
	if !canViewAsset(asset, ac.User) {
		writeError(w, http.StatusForbidden, "asset is restricted")
		return
	}
	var body struct {
		Content string `json:"content"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid comment payload")
		return
	}
	created, err := s.Gallery.AddComment(r.Context(), key, *ac.User, body.Content)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleDeleteComment(w http.ResponseWriter, r *http.Request) {
	if !s.effectiveCommentsEnabled() {
		writeError(w, http.StatusForbidden, "comments module is disabled")
		return
	}
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	key := r.PathValue("key")
	commentID := r.PathValue("id")
	if err := s.Gallery.DeleteComment(r.Context(), key, commentID, *ac.User); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "comment not found")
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

// ---------- Share Links & Short Links ----------

func (s *Server) handleListShareLinks(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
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
	items, err := s.Gallery.ListShareLinks(r.Context(), key)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleCreateShareLink(w http.ResponseWriter, r *http.Request) {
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
	if !canViewAsset(asset, ac.User) {
		writeError(w, http.StatusForbidden, "asset is restricted")
		return
	}
	var body struct {
		Password   string `json:"password"`
		ExpireDays int    `json:"expire_days"`
		MaxUses    int    `json:"max_uses"`
	}
	_ = decodeBody(r, &body)
	token, meta, err := s.Gallery.CreateShareLink(r.Context(), s.Auth.Box, key, ac.User.ID, body.Password, body.ExpireDays, body.MaxUses)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "share.create", "asset", key, map[string]any{"share_id": meta.ID}, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"token": token,
		"url":   "/share/" + url.PathEscape(token),
		"meta":  meta,
	})
}

func (s *Server) handleRevokeShareLink(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if err := s.Gallery.RevokeShareLink(r.Context(), id, *ac.User); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "share link not found")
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

func extractSharePassword(r *http.Request) string {
	if p := strings.TrimSpace(r.Header.Get("X-Share-Password")); p != "" {
		return p
	}
	return strings.TrimSpace(r.URL.Query().Get("password"))
}

func writeShareAuthError(w http.ResponseWriter, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if errors.Is(err, gallery.ErrSharePasswordRequired) {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error":             err.Error(),
			"password_required": true,
		})
		return
	}
	if errors.Is(err, gallery.ErrShareWrongPassword) {
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error":             err.Error(),
			"password_required": true,
			"wrong_password":    true,
		})
		return
	}
	w.WriteHeader(http.StatusNotFound)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": gallery.ErrShareInvalid.Error()})
}

func (s *Server) handleResolveShareLink(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	password := extractSharePassword(r)
	resolved, err := s.Gallery.ResolveShareLink(r.Context(), s.Auth.Box, token, password, true)
	if err != nil {
		writeShareAuthError(w, err)
		return
	}
	pwQuery := ""
	if password != "" {
		pwQuery = "&password=" + url.QueryEscape(password)
	}
	resolved.Asset.OriginalAPI = fmt.Sprintf("/api/v1/share/%s/file?variant=original%s", url.PathEscape(token), pwQuery)
	resolved.Asset.PreviewAPI = fmt.Sprintf("/api/v1/share/%s/file?variant=preview%s", url.PathEscape(token), pwQuery)
	resolved.Asset.ThumbAPI = fmt.Sprintf("/api/v1/share/%s/file?variant=thumb%s", url.PathEscape(token), pwQuery)
	writeJSON(w, http.StatusOK, resolved)
}

func (s *Server) handleShareLinkFile(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	password := extractSharePassword(r)
	resolved, err := s.Gallery.ResolveShareLink(r.Context(), s.Auth.Box, token, password, false)
	if err != nil {
		writeShareAuthError(w, err)
		return
	}
	variant := r.URL.Query().Get("variant")
	absPath, _, err := s.Gallery.ResolveLocalFilePath(r.Context(), resolved.Asset.AssetKey, variant)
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

func (s *Server) handleListShortLinks(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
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
	items, err := s.Gallery.ListShortLinks(r.Context(), key)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleCreateShortLink(w http.ResponseWriter, r *http.Request) {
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
	if !canViewAsset(asset, ac.User) {
		writeError(w, http.StatusForbidden, "asset is restricted")
		return
	}
	var body struct {
		Slug       string `json:"slug"`
		ExpireDays int    `json:"expire_days"`
	}
	_ = decodeBody(r, &body)
	item, err := s.Gallery.CreateShortLink(r.Context(), key, ac.User.ID, body.Slug, body.ExpireDays)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"url":  "/s/" + url.PathEscape(item.Slug),
		"meta": item,
	})
}

func (s *Server) handleRevokeShortLink(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if err := s.Gallery.RevokeShortLink(r.Context(), id, *ac.User); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "short link not found")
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

func (s *Server) handleShortLinkRedirect(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	item, err := s.Gallery.ResolveShortLink(r.Context(), slug)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if queryBool(r, "raw") || r.URL.Query().Get("variant") != "" {
		ac, ok := s.requireRead(w, r)
		if !ok {
			return
		}
		asset, err := s.Gallery.GetAsset(r.Context(), item.AssetKey)
		if err != nil {
			writeError(w, http.StatusNotFound, "asset not found")
			return
		}
		if !canViewAsset(asset, ac.User) {
			writeError(w, http.StatusForbidden, "asset is restricted")
			return
		}
		variant := r.URL.Query().Get("variant")
		absPath, _, err := s.Gallery.ResolveLocalFilePath(r.Context(), item.AssetKey, variant)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		http.ServeFile(w, r, absPath)
		return
	}
	http.Redirect(w, r, "/asset/"+url.PathEscape(item.AssetKey), http.StatusFound)
}

// ---------- Notifications & Tag Export ----------

func (s *Server) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", false)
	if !ok {
		return
	}
	items, unread, err := s.Gallery.ListNotifications(r.Context(), ac.User.ID, queryInt(r, "limit", 30))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":  items,
		"unread": unread,
	})
}

func (s *Server) handleMarkNotificationsRead(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "", true)
	if !ok {
		return
	}
	var body struct {
		ID string `json:"id"`
	}
	_ = decodeBody(r, &body)
	if err := s.Gallery.MarkNotificationsRead(r.Context(), ac.User.ID, body.ID); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleExportTags(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireRead(w, r); !ok {
		return
	}
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "json" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="nyagallery-tags.json"`)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"categories": s.Gallery.Catalog.ListCategories(),
			"tags":       s.Gallery.Catalog.ListTags(""),
		})
		return
	}
	csvBytes, err := s.Gallery.ExportTagsCSV(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="nyagallery-tags.csv"`)
	_, _ = w.Write(csvBytes)
}
