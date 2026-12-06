package gallery

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nayaccr/nyagallery/internal/auth"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
)

type ImportJobConfig struct {
	LocalPath       string   `json:"local_path,omitempty"`
	URLs            []string `json:"urls,omitempty"`
	SourceStrategy  string   `json:"source_strategy,omitempty"`
	SourcePrefix    string   `json:"source_prefix,omitempty"`
	ArtistName      string   `json:"artist_name,omitempty"`
	AgeRating       string   `json:"age_rating,omitempty"`
	Visibility      string   `json:"visibility,omitempty"`
	StorageStrategy string   `json:"storage_strategy,omitempty"`
	DuplicatePolicy string   `json:"duplicate_policy,omitempty"`
	CanonicalTags   []string `json:"canonical_tags,omitempty"`
	AllowedRoots    []string `json:"allowed_roots,omitempty"`
	// Internal override when retrying only previously failed refs
	RetryRefs []string `json:"retry_refs,omitempty"`
}

type ImportFailedItem struct {
	Ref   string `json:"ref"`
	Error string `json:"error"`
}

type ImportJob struct {
	ID             string             `json:"id"`
	UserID         string             `json:"user_id,omitempty"`
	SourceType     string             `json:"source_type"` // local_dir | url_list | storage_strategy
	Status         string             `json:"status"`      // pending | running | paused | completed | failed | cancelled
	Config         ImportJobConfig    `json:"config"`
	TotalItems     int                `json:"total_items"`
	ProcessedItems int                `json:"processed_items"`
	ImportedItems  int                `json:"imported_items"`
	SkippedItems   int                `json:"skipped_items"`
	FailedItems    int                `json:"failed_items"`
	Checkpoint     int                `json:"checkpoint"`
	ErrorMessage   string             `json:"error_message,omitempty"`
	FailedList     []ImportFailedItem `json:"failed_list"`
	CreatedAt      time.Time          `json:"created_at"`
	StartedAt      *time.Time         `json:"started_at,omitempty"`
	FinishedAt     *time.Time         `json:"finished_at,omitempty"`
	UpdatedAt      time.Time          `json:"updated_at"`
}

var importMediaExts = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".webp": true,
	".gif": true, ".avif": true, ".bmp": true, ".apng": true,
	".mp4": true, ".m4v": true, ".webm": true, ".mov": true,
}

type ImportManager struct {
	Gallery *Service

	mu      sync.Mutex
	cancels map[string]context.CancelFunc
	pause   map[string]bool
}

func NewImportManager(gal *Service) *ImportManager {
	return &ImportManager{
		Gallery: gal,
		cancels: make(map[string]context.CancelFunc),
		pause:   make(map[string]bool),
	}
}

func isImportMediaFile(name string) bool {
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, ".ugoira.zip") {
		return true
	}
	return importMediaExts[filepath.Ext(lower)]
}

func validateAllowedRoots(targetPath string, allowedRoots []string) error {
	if len(allowedRoots) == 0 {
		return nil
	}
	absTarget, err := filepath.Abs(targetPath)
	if err != nil {
		return err
	}
	for _, root := range allowedRoots {
		if strings.TrimSpace(root) == "" {
			continue
		}
		absRoot, rErr := filepath.Abs(root)
		if rErr != nil {
			continue
		}
		rel, rErr := filepath.Rel(absRoot, absTarget)
		if rErr == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return nil
		}
	}
	return errors.New("local_path is outside allowed_roots")
}

func (m *ImportManager) CreateJob(ctx context.Context, actor auth.User, sourceType string, cfg ImportJobConfig) (ImportJob, error) {
	st := strings.ToLower(strings.TrimSpace(sourceType))
	switch st {
	case "local_dir":
		if strings.TrimSpace(cfg.LocalPath) == "" {
			return ImportJob{}, errors.New("local_path is required")
		}
		if err := validateAllowedRoots(cfg.LocalPath, cfg.AllowedRoots); err != nil {
			return ImportJob{}, err
		}
		info, err := os.Stat(cfg.LocalPath)
		if err != nil || !info.IsDir() {
			return ImportJob{}, errors.New("local_path does not exist or is not a directory")
		}
	case "url_list":
		clean := []string{}
		for _, u := range cfg.URLs {
			u = strings.TrimSpace(u)
			if strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://") {
				clean = append(clean, u)
			}
		}
		if len(clean) == 0 {
			return ImportJob{}, errors.New("at least one http(s) URL is required")
		}
		cfg.URLs = clean
	case "storage_strategy":
		if strings.TrimSpace(cfg.SourceStrategy) == "" {
			return ImportJob{}, errors.New("source_strategy is required")
		}
		if m.Gallery.Storage == nil {
			return ImportJob{}, errors.New("storage manager is not configured")
		}
	default:
		return ImportJob{}, fmt.Errorf("unsupported source_type %q (use local_dir, url_list, or storage_strategy)", sourceType)
	}

	if cfg.DuplicatePolicy == "" {
		cfg.DuplicatePolicy = "skip"
	}
	if cfg.AgeRating == "" {
		cfg.AgeRating = "safe"
	}
	if cfg.Visibility == "" {
		cfg.Visibility = "public"
	}

	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return ImportJob{}, err
	}
	cfgJSON, _ := json.Marshal(cfg)
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	_, err = m.Gallery.DB.Exec(ctx,
		`INSERT INTO import_jobs(id, user_id, source_type, status, config_json, total_items, processed_items, imported_items, skipped_items, failed_items, checkpoint, error_message, failed_items_json, created_at, updated_at)
		 VALUES($1, $2, $3, 'pending', $4, 0, 0, 0, 0, 0, 0, '', '[]', $5, $6)`,
		id, actor.ID, st, string(cfgJSON), nowStr, nowStr,
	)
	if err != nil {
		return ImportJob{}, err
	}
	job, err := m.GetJob(ctx, id)
	if err != nil {
		return ImportJob{}, err
	}
	m.StartJob(id, actor)
	return job, nil
}

func scanImportJob(sc rowScanner) (ImportJob, error) {
	var job ImportJob
	var uid sql.NullString
	var cfgRaw, failedRaw, creRaw, updRaw string
	var startRaw, finRaw sql.NullString
	err := sc.Scan(
		&job.ID, &uid, &job.SourceType, &job.Status, &cfgRaw,
		&job.TotalItems, &job.ProcessedItems, &job.ImportedItems, &job.SkippedItems, &job.FailedItems,
		&job.Checkpoint, &job.ErrorMessage, &failedRaw, &creRaw, &startRaw, &finRaw, &updRaw,
	)
	if err != nil {
		return ImportJob{}, err
	}
	job.UserID = uid.String
	_ = json.Unmarshal([]byte(cfgRaw), &job.Config)
	_ = json.Unmarshal([]byte(failedRaw), &job.FailedList)
	if job.FailedList == nil {
		job.FailedList = []ImportFailedItem{}
	}
	if t := parseNullableTime(creRaw); t != nil {
		job.CreatedAt = *t
	}
	job.StartedAt = parseNullableTime(startRaw.String)
	job.FinishedAt = parseNullableTime(finRaw.String)
	if t := parseNullableTime(updRaw); t != nil {
		job.UpdatedAt = *t
	}
	return job, nil
}

const importJobCols = `id, user_id, source_type, status, config_json, total_items, processed_items, imported_items, skipped_items, failed_items, checkpoint, error_message, failed_items_json, created_at, started_at, finished_at, updated_at`

func (m *ImportManager) GetJob(ctx context.Context, id string) (ImportJob, error) {
	row := m.Gallery.DB.QueryRow(ctx, `SELECT `+importJobCols+` FROM import_jobs WHERE id=$1`, id)
	return scanImportJob(row)
}

func (m *ImportManager) ListJobs(ctx context.Context, limit int) ([]ImportJob, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	rows, err := m.Gallery.DB.Query(ctx, `SELECT `+importJobCols+` FROM import_jobs ORDER BY created_at DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ImportJob{}
	for rows.Next() {
		j, err := scanImportJob(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (m *ImportManager) PauseJob(ctx context.Context, id string) (ImportJob, error) {
	m.mu.Lock()
	m.pause[id] = true
	if cancel, ok := m.cancels[id]; ok {
		cancel()
	}
	m.mu.Unlock()
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = m.Gallery.DB.Exec(ctx, `UPDATE import_jobs SET status='paused', updated_at=$1 WHERE id=$2 AND status IN ('pending','running')`, nowStr, id)
	return m.GetJob(ctx, id)
}

func (m *ImportManager) CancelJob(ctx context.Context, id string) (ImportJob, error) {
	m.mu.Lock()
	delete(m.pause, id)
	if cancel, ok := m.cancels[id]; ok {
		cancel()
	}
	m.mu.Unlock()
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = m.Gallery.DB.Exec(ctx, `UPDATE import_jobs SET status='cancelled', finished_at=$1, updated_at=$1 WHERE id=$2 AND status NOT IN ('completed','cancelled')`, nowStr, id)
	return m.GetJob(ctx, id)
}

func (m *ImportManager) ResumeJob(ctx context.Context, id string, actor auth.User) (ImportJob, error) {
	job, err := m.GetJob(ctx, id)
	if err != nil {
		return ImportJob{}, err
	}
	if job.Status == "running" {
		return job, nil
	}
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = m.Gallery.DB.Exec(ctx, `UPDATE import_jobs SET status='pending', error_message='', finished_at=NULL, updated_at=$1 WHERE id=$2`, nowStr, id)
	m.StartJob(id, actor)
	return m.GetJob(ctx, id)
}

func (m *ImportManager) RetryFailedJob(ctx context.Context, id string, actor auth.User) (ImportJob, error) {
	job, err := m.GetJob(ctx, id)
	if err != nil {
		return ImportJob{}, err
	}
	if len(job.FailedList) == 0 {
		return job, errors.New("no failed items to retry")
	}
	refs := make([]string, 0, len(job.FailedList))
	for _, f := range job.FailedList {
		if strings.TrimSpace(f.Ref) != "" {
			refs = append(refs, f.Ref)
		}
	}
	cfg := job.Config
	cfg.RetryRefs = refs
	return m.CreateJob(ctx, actor, job.SourceType, cfg)
}

func (m *ImportManager) StartJob(id string, actor auth.User) {
	m.mu.Lock()
	if _, running := m.cancels[id]; running {
		m.mu.Unlock()
		return
	}
	delete(m.pause, id)
	runCtx, cancel := context.WithCancel(context.Background())
	m.cancels[id] = cancel
	m.mu.Unlock()

	go func() {
		defer func() {
			m.mu.Lock()
			delete(m.cancels, id)
			m.mu.Unlock()
			cancel()
		}()
		m.executeJob(runCtx, id, actor)
	}()
}

func (m *ImportManager) enumerateRefs(ctx context.Context, job ImportJob) ([]string, error) {
	if len(job.Config.RetryRefs) > 0 {
		return append([]string(nil), job.Config.RetryRefs...), nil
	}
	switch job.SourceType {
	case "url_list":
		return append([]string(nil), job.Config.URLs...), nil
	case "local_dir":
		refs := []string{}
		err := filepath.WalkDir(job.Config.LocalPath, func(p string, d fs.DirEntry, wErr error) error {
			if wErr != nil {
				return nil
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if d.IsDir() {
				if strings.HasPrefix(d.Name(), ".") && p != job.Config.LocalPath {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.HasPrefix(d.Name(), ".") || !isImportMediaFile(d.Name()) {
				return nil
			}
			refs = append(refs, p)
			return nil
		})
		sort.Strings(refs)
		return refs, err
	case "storage_strategy":
		if m.Gallery.Storage == nil {
			return nil, errors.New("storage manager not configured")
		}
		all, err := m.Gallery.Storage.ListObjects(ctx, job.Config.SourceStrategy, job.Config.SourcePrefix, 5000)
		if err != nil {
			return nil, err
		}
		refs := make([]string, 0, len(all))
		for _, k := range all {
			if isImportMediaFile(k) {
				refs = append(refs, k)
			}
		}
		return refs, nil
	default:
		return nil, fmt.Errorf("unknown source_type: %s", job.SourceType)
	}
}

func (m *ImportManager) executeJob(ctx context.Context, id string, actor auth.User) {
	bg := context.Background()
	job, err := m.GetJob(bg, id)
	if err != nil {
		return
	}
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = m.Gallery.DB.Exec(bg,
		`UPDATE import_jobs SET status='running', started_at=COALESCE(started_at, $1), updated_at=$1 WHERE id=$2`,
		nowStr, id,
	)

	refs, err := m.enumerateRefs(ctx, job)
	if err != nil {
		fin := time.Now().UTC().Format(time.RFC3339Nano)
		_, _ = m.Gallery.DB.Exec(bg,
			`UPDATE import_jobs SET status='failed', error_message=$1, finished_at=$2, updated_at=$2 WHERE id=$3`,
			err.Error(), fin, id,
		)
		return
	}

	total := len(refs)
	startIdx := job.Checkpoint
	if startIdx < 0 {
		startIdx = 0
	}
	processed := job.ProcessedItems
	imported := job.ImportedItems
	skipped := job.SkippedItems
	failed := job.FailedItems
	failedList := job.FailedList

	_, _ = m.Gallery.DB.Exec(bg, `UPDATE import_jobs SET total_items=$1, updated_at=$2 WHERE id=$3`, total, time.Now().UTC().Format(time.RFC3339Nano), id)

	for i := startIdx; i < total; i++ {
		if ctx.Err() != nil {
			m.mu.Lock()
			isPaused := m.pause[id]
			m.mu.Unlock()
			nextStatus := "cancelled"
			if isPaused {
				nextStatus = "paused"
			}
			tStr := time.Now().UTC().Format(time.RFC3339Nano)
			if isPaused {
				_, _ = m.Gallery.DB.Exec(bg, `UPDATE import_jobs SET status=$1, checkpoint=$2, updated_at=$3 WHERE id=$4`, nextStatus, i, tStr, id)
			} else {
				_, _ = m.Gallery.DB.Exec(bg, `UPDATE import_jobs SET status=$1, checkpoint=$2, finished_at=$3, updated_at=$3 WHERE id=$4`, nextStatus, i, tStr, id)
			}
			return
		}

		ref := refs[i]
		view, itemErr := m.ingestSingleRef(ctx, job, ref, actor)
		processed++
		if itemErr != nil {
			failed++
			if len(failedList) < 200 {
				failedList = append(failedList, ImportFailedItem{Ref: ref, Error: itemErr.Error()})
			}
		} else if view.DuplicateSkipped {
			skipped++
		} else {
			imported++
		}

		failedRaw, _ := json.Marshal(failedList)
		_, _ = m.Gallery.DB.Exec(bg,
			`UPDATE import_jobs
			 SET processed_items=$1, imported_items=$2, skipped_items=$3, failed_items=$4,
			     checkpoint=$5, failed_items_json=$6, updated_at=$7
			 WHERE id=$8`,
			processed, imported, skipped, failed, i+1, string(failedRaw), time.Now().UTC().Format(time.RFC3339Nano), id,
		)
	}

	fin := time.Now().UTC().Format(time.RFC3339Nano)
	finalStatus := "completed"
	if total > 0 && imported == 0 && skipped == 0 && failed == total {
		finalStatus = "failed"
	}
	_, _ = m.Gallery.DB.Exec(bg,
		`UPDATE import_jobs SET status=$1, finished_at=$2, updated_at=$2 WHERE id=$3`,
		finalStatus, fin, id,
	)
}

func (m *ImportManager) ingestSingleRef(ctx context.Context, job ImportJob, ref string, actor auth.User) (AssetView, error) {
	switch job.SourceType {
	case "url_list":
		remote, err := FetchRemoteImage(ctx, ref, 128<<20)
		if err != nil {
			return AssetView{}, err
		}
		return m.Gallery.IngestLocalUpload(ctx, UploadInput{
			Reader:           bytes.NewReader(remote.Content),
			Filename:         remote.Filename,
			OriginalURL:      ref,
			ArtistName:       job.Config.ArtistName,
			AgeRating:        job.Config.AgeRating,
			Visibility:       job.Config.Visibility,
			CanonicalTags:    job.Config.CanonicalTags,
			UploaderUserID:   actor.ID,
			UploaderUsername: actor.Username,
			StorageStrategy:  job.Config.StorageStrategy,
			DuplicatePolicy:  job.Config.DuplicatePolicy,
			SourceOverride:   "import",
		})
	case "local_dir":
		f, err := os.Open(ref)
		if err != nil {
			return AssetView{}, err
		}
		defer f.Close()
		var mtime *time.Time
		if info, sErr := f.Stat(); sErr == nil {
			mt := info.ModTime().UTC()
			mtime = &mt
		}
		return m.Gallery.IngestLocalUpload(ctx, UploadInput{
			Reader:           f,
			Filename:         filepath.Base(ref),
			ArtistName:       job.Config.ArtistName,
			AgeRating:        job.Config.AgeRating,
			Visibility:       job.Config.Visibility,
			CanonicalTags:    job.Config.CanonicalTags,
			UploaderUserID:   actor.ID,
			UploaderUsername: actor.Username,
			StorageStrategy:  job.Config.StorageStrategy,
			DuplicatePolicy:  job.Config.DuplicatePolicy,
			FallbackTime:     mtime,
			SourceOverride:   "import",
		})
	case "storage_strategy":
		backend, err := m.Gallery.Storage.Backend(job.Config.SourceStrategy)
		if err != nil {
			return AssetView{}, err
		}
		data, err := backend.Get(ctx, ref)
		if err != nil {
			return AssetView{}, err
		}
		return m.Gallery.IngestLocalUpload(ctx, UploadInput{
			Reader:           bytes.NewReader(data),
			Filename:         filepath.Base(ref),
			ArtistName:       job.Config.ArtistName,
			AgeRating:        job.Config.AgeRating,
			Visibility:       job.Config.Visibility,
			CanonicalTags:    job.Config.CanonicalTags,
			UploaderUserID:   actor.ID,
			UploaderUsername: actor.Username,
			StorageStrategy:  job.Config.StorageStrategy,
			DuplicatePolicy:  job.Config.DuplicatePolicy,
			SourceOverride:   "import",
		})
	default:
		return AssetView{}, errors.New("unsupported import source")
	}
}
