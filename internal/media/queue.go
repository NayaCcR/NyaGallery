package media

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/nayaccr/nyagallery/internal/config"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
)

var ErrJobRunning = errors.New("transcode job is already running")

type TranscodeJob struct {
	ID               string     `json:"id"`
	AssetKey         string     `json:"asset_key"`
	TargetFormat     string     `json:"target_format"`
	Status           string     `json:"status"`
	Progress         int        `json:"progress"`
	PreviewPath      string     `json:"preview_path,omitempty"`
	ThumbPath        string     `json:"thumb_path,omitempty"`
	ErrorMessage     string     `json:"error_message,omitempty"`
	Attempts         int        `json:"attempts"`
	CreatedAt        time.Time  `json:"created_at"`
	StartedAt        *time.Time `json:"started_at,omitempty"`
	FinishedAt       *time.Time `json:"finished_at,omitempty"`
	OriginalFilename string     `json:"original_filename,omitempty"`
	OriginalPath     string     `json:"original_path,omitempty"`
	Title            string     `json:"title,omitempty"`
	MimeType         string     `json:"mime_type,omitempty"`
	Width            int        `json:"width,omitempty"`
	Height           int        `json:"height,omitempty"`
	FileSize         int64      `json:"file_size,omitempty"`
	IsAnimated       bool       `json:"is_animated,omitempty"`
	PreviewAPIURL    string     `json:"preview_api_url,omitempty"`
	ThumbAPIURL      string     `json:"thumb_api_url,omitempty"`
	OriginalAPIURL   string     `json:"original_api_url,omitempty"`
}

type AssetSourceInfo struct {
	AssetKey        string
	OriginalPath    string
	StorageStrategy string
	MimeType        string
	SourceType      string
	IsAnimated      bool
	UgoiraFrames    []UgoiraFrame
}

type AssetResolver func(ctx context.Context, assetKey string) (AssetSourceInfo, string, error)

type Queue struct {
	DB          *database.DB
	MediaCfg    config.Media
	StorageRoot string
	Resolve     AssetResolver
	Logger      *slog.Logger

	ffmpeg FFmpegStatus
	wakeCh chan struct{}
	mu     sync.Mutex
	started bool
}

func NewQueue(db *database.DB, mediaCfg config.Media, storageRoot string, resolver AssetResolver, logger *slog.Logger) *Queue {
	if logger == nil {
		logger = slog.Default()
	}
	status := DiscoverFFmpeg(mediaCfg.FFmpegPath, storageRoot)
	return &Queue{
		DB:          db,
		MediaCfg:    mediaCfg,
		StorageRoot: storageRoot,
		Resolve:     resolver,
		Logger:      logger,
		ffmpeg:      status,
		wakeCh:      make(chan struct{}, 16),
	}
}

func (q *Queue) Status() FFmpegStatus {
	return q.ffmpeg
}

func (q *Queue) RefreshFFmpeg() FFmpegStatus {
	q.ffmpeg = DiscoverFFmpeg(q.MediaCfg.FFmpegPath, q.StorageRoot)
	return q.ffmpeg
}

func (q *Queue) Enqueue(ctx context.Context, assetKey, targetFormat string) (TranscodeJob, error) {
	fmtClean := strings.ToLower(strings.TrimSpace(targetFormat))
	if fmtClean == "" {
		fmtClean = "auto"
	}
	if fmtClean != "auto" && fmtClean != "avif" && fmtClean != "webp" {
		return TranscodeJob{}, fmt.Errorf("invalid target_format %q (expected auto, avif, or webp)", targetFormat)
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return TranscodeJob{}, err
	}
	now := time.Now().UTC()
	_, err = q.DB.Exec(ctx,
		`INSERT INTO transcode_jobs(id, asset_key, target_format, status, progress, created_at)
		 VALUES($1, $2, $3, 'pending', 0, $4)`,
		id, assetKey, fmtClean, now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return TranscodeJob{}, err
	}
	q.notify()
	return TranscodeJob{
		ID:           id,
		AssetKey:     assetKey,
		TargetFormat: fmtClean,
		Status:       "pending",
		Progress:     0,
		CreatedAt:    now,
	}, nil
}

func (q *Queue) notify() {
	select {
	case q.wakeCh <- struct{}{}:
	default:
	}
}

func (q *Queue) Start(ctx context.Context) {
	q.mu.Lock()
	if q.started {
		q.mu.Unlock()
		return
	}
	q.started = true
	q.mu.Unlock()

	workers := q.MediaCfg.TranscodeWorkers
	if workers <= 0 {
		workers = 2
	}
	if workers > 8 {
		workers = 8
	}

	// Recover any jobs left in "running" state from an unclean shutdown.
	_, _ = q.DB.Exec(ctx, `UPDATE transcode_jobs SET status='pending', progress=0 WHERE status='running'`)

	sem := make(chan struct{}, workers)
	go func() {
		ticker := time.NewTicker(3 * time.Second)
		defer ticker.Stop()
		for {
			q.drainPending(ctx, sem)
			select {
			case <-ctx.Done():
				return
			case <-q.wakeCh:
			case <-ticker.C:
			}
		}
	}()
}

func (q *Queue) drainPending(ctx context.Context, sem chan struct{}) {
	for {
		if ctx.Err() != nil {
			return
		}
		job, ok := q.claimNextPending(ctx)
		if !ok {
			return
		}
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			return
		}
		go func(j TranscodeJob) {
			defer func() { <-sem }()
			q.executeJob(ctx, j)
		}(job)
	}
}

func (q *Queue) claimNextPending(ctx context.Context) (TranscodeJob, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()

	var job TranscodeJob
	var createdRaw string
	err := q.DB.QueryRow(ctx,
		`SELECT id, asset_key, target_format, attempts, created_at
		 FROM transcode_jobs WHERE status='pending' ORDER BY created_at ASC LIMIT 1`,
	).Scan(&job.ID, &job.AssetKey, &job.TargetFormat, &job.Attempts, &createdRaw)
	if err != nil {
		return TranscodeJob{}, false
	}
	now := time.Now().UTC()
	res, err := q.DB.Exec(ctx,
		`UPDATE transcode_jobs SET status='running', progress=10, attempts=attempts+1, started_at=$1 WHERE id=$2 AND status='pending'`,
		now.Format(time.RFC3339Nano), job.ID,
	)
	if err != nil || database.RowsAffected(res) == 0 {
		return TranscodeJob{}, false
	}
	job.Status = "running"
	job.Progress = 10
	job.Attempts++
	job.StartedAt = &now
	return job, true
}

// ProcessAsset synchronously generates preview and thumbnail caches for a single asset.
func (q *Queue) ProcessAsset(ctx context.Context, info AssetSourceInfo, localAbsPath, targetFormat string) (TranscodeResult, error) {
	if !q.ffmpeg.Available {
		q.RefreshFFmpeg()
		if !q.ffmpeg.Available {
			return TranscodeResult{}, errors.New("ffmpeg binary not found (install ffmpeg in PATH or storage/tools/ffmpeg)")
		}
	}
	opts := TranscodeOptions{
		FFmpegPath:     q.ffmpeg.Path,
		StorageRoot:    q.StorageRoot,
		PreviewMaxEdge: q.MediaCfg.PreviewMaxEdge,
		ThumbMaxEdge:   q.MediaCfg.ThumbMaxEdge,
		TargetFormat:   targetFormat,
		KeepUgoiraZip:  q.MediaCfg.KeepUgoiraZip,
	}
	lowerPath := strings.ToLower(info.OriginalPath)
	switch {
	case strings.HasSuffix(lowerPath, ".ugoira.zip") || info.SourceType == "ugoira":
		return TranscodeUgoiraZip(ctx, localAbsPath, info.OriginalPath, info.UgoiraFrames, opts)
	case IsVideoFile(lowerPath, info.MimeType) || info.SourceType == "video":
		return TranscodeVideoPoster(ctx, localAbsPath, info.OriginalPath, opts)
	case info.IsAnimated || strings.HasSuffix(lowerPath, ".gif") || strings.HasSuffix(lowerPath, ".apng"):
		return TranscodeAnimated(ctx, localAbsPath, info.OriginalPath, opts)
	default:
		return TranscodeStaticImage(ctx, localAbsPath, info.OriginalPath, opts)
	}
}

func (q *Queue) executeJob(ctx context.Context, job TranscodeJob) {
	fail := func(err error) {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		_, _ = q.DB.Exec(ctx,
			`UPDATE transcode_jobs SET status='failed', error_message=$1, finished_at=$2 WHERE id=$3`,
			err.Error(), now, job.ID,
		)
	}

	if q.Resolve == nil {
		fail(errors.New("asset resolver is not configured"))
		return
	}

	info, localAbsPath, err := q.Resolve(ctx, job.AssetKey)
	if err != nil {
		fail(err)
		return
	}
	_, _ = q.DB.Exec(ctx, `UPDATE transcode_jobs SET progress=35 WHERE id=$1`, job.ID)

	res, err := q.ProcessAsset(ctx, info, localAbsPath, job.TargetFormat)
	if err != nil {
		fail(err)
		return
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = q.DB.Exec(ctx,
		`UPDATE transcode_jobs SET status='succeeded', progress=100, preview_path=$1, thumb_path=$2, error_message='', finished_at=$3 WHERE id=$4`,
		res.PreviewRelPath, res.ThumbRelPath, now, job.ID,
	)
}

const transcodeJobSelectCols = `SELECT j.id, j.asset_key, j.target_format, j.status, j.progress, j.preview_path, j.thumb_path, j.error_message, j.attempts, j.created_at, j.started_at, j.finished_at, a.original_filename, a.original_path, a.title, a.mime_type, a.width, a.height, a.file_size, a.is_animated FROM transcode_jobs j LEFT JOIN assets a ON a.asset_key = j.asset_key`

func populateJobAPIURLs(j *TranscodeJob) {
	if j == nil || j.AssetKey == "" {
		return
	}
	esc := url.PathEscape(j.AssetKey)
	j.PreviewAPIURL = "/api/v1/assets/" + esc + "/file?variant=preview"
	j.ThumbAPIURL = "/api/v1/assets/" + esc + "/file?variant=thumb"
	j.OriginalAPIURL = "/api/v1/assets/" + esc + "/file?variant=original"
}

func scanTranscodeJob(scan func(dest ...any) error) (TranscodeJob, error) {
	var j TranscodeJob
	var createdRaw string
	var startedRaw, finishedRaw sql.NullString
	var origFilename, origPath, title, mimeType sql.NullString
	var width, height, fileSize sql.NullInt64
	var isAnimated sql.NullBool
	if err := scan(
		&j.ID, &j.AssetKey, &j.TargetFormat, &j.Status, &j.Progress,
		&j.PreviewPath, &j.ThumbPath, &j.ErrorMessage, &j.Attempts,
		&createdRaw, &startedRaw, &finishedRaw,
		&origFilename, &origPath, &title, &mimeType, &width, &height, &fileSize, &isAnimated,
	); err != nil {
		return TranscodeJob{}, err
	}
	if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
		j.CreatedAt = t
	}
	if startedRaw.Valid && startedRaw.String != "" {
		if t, err := time.Parse(time.RFC3339Nano, startedRaw.String); err == nil {
			j.StartedAt = &t
		}
	}
	if finishedRaw.Valid && finishedRaw.String != "" {
		if t, err := time.Parse(time.RFC3339Nano, finishedRaw.String); err == nil {
			j.FinishedAt = &t
		}
	}
	j.OriginalFilename = origFilename.String
	j.OriginalPath = origPath.String
	j.Title = title.String
	j.MimeType = mimeType.String
	if width.Valid {
		j.Width = int(width.Int64)
	}
	if height.Valid {
		j.Height = int(height.Int64)
	}
	if fileSize.Valid {
		j.FileSize = fileSize.Int64
	}
	if isAnimated.Valid {
		j.IsAnimated = isAnimated.Bool
	}
	populateJobAPIURLs(&j)
	return j, nil
}

func (q *Queue) GetJob(ctx context.Context, jobID string) (TranscodeJob, error) {
	id := strings.TrimSpace(jobID)
	if id == "" {
		return TranscodeJob{}, sql.ErrNoRows
	}
	row := q.DB.QueryRow(ctx, transcodeJobSelectCols+` WHERE j.id = $1`, id)
	return scanTranscodeJob(row.Scan)
}

func (q *Queue) ListJobs(ctx context.Context, assetKey, status string, limit int) ([]TranscodeJob, error) {
	if limit <= 0 || limit > 500 {
		limit = 50
	}
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if strings.TrimSpace(assetKey) != "" {
		where = append(where, "j.asset_key = "+arg(strings.TrimSpace(assetKey)))
	}
	if strings.TrimSpace(status) != "" {
		where = append(where, "j.status = "+arg(strings.ToLower(strings.TrimSpace(status))))
	}
	limP := arg(limit)
	rows, err := q.DB.Query(ctx,
		fmt.Sprintf(`%s WHERE %s ORDER BY j.created_at DESC LIMIT %s`, transcodeJobSelectCols, strings.Join(where, " AND "), limP),
		args...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TranscodeJob{}
	for rows.Next() {
		j, err := scanTranscodeJob(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (q *Queue) RetryJob(ctx context.Context, jobID string) (TranscodeJob, error) {
	id := strings.TrimSpace(jobID)
	if id == "" {
		return TranscodeJob{}, sql.ErrNoRows
	}
	existing, err := q.GetJob(ctx, id)
	if err != nil {
		return TranscodeJob{}, err
	}
	if existing.Status == "running" {
		return existing, ErrJobRunning
	}
	_, err = q.DB.Exec(ctx,
		`UPDATE transcode_jobs SET status='pending', progress=0, error_message='', started_at=NULL, finished_at=NULL WHERE id=$1 AND status <> 'running'`,
		id,
	)
	if err != nil {
		return TranscodeJob{}, err
	}
	q.notify()
	return q.GetJob(ctx, id)
}

func (q *Queue) RetryJobs(ctx context.Context, jobIDs []string) (int64, error) {
	seen := make(map[string]struct{}, len(jobIDs))
	args := make([]any, 0, len(jobIDs))
	placeholders := make([]string, 0, len(jobIDs))
	for _, raw := range jobIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		args = append(args, id)
		placeholders = append(placeholders, fmt.Sprintf("$%d", len(args)))
	}
	if len(args) == 0 {
		return 0, nil
	}
	res, err := q.DB.Exec(ctx,
		fmt.Sprintf(
			`UPDATE transcode_jobs SET status='pending', progress=0, error_message='', started_at=NULL, finished_at=NULL WHERE id IN (%s) AND status <> 'running'`,
			strings.Join(placeholders, ", "),
		),
		args...,
	)
	if err != nil {
		return 0, err
	}
	n := database.RowsAffected(res)
	if n > 0 {
		q.notify()
	}
	return n, nil
}

func (q *Queue) RetryFailed(ctx context.Context) (int64, error) {
	res, err := q.DB.Exec(ctx, `UPDATE transcode_jobs SET status='pending', progress=0, error_message='', started_at=NULL, finished_at=NULL WHERE status='failed'`)
	if err != nil {
		return 0, err
	}
	n := database.RowsAffected(res)
	if n > 0 {
		q.notify()
	}
	return n, nil
}

func (q *Queue) CancelPending(ctx context.Context) (int64, error) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	res, err := q.DB.Exec(ctx, `UPDATE transcode_jobs SET status='failed', error_message='cancelled by admin', finished_at=$1 WHERE status='pending'`, now)
	if err != nil {
		return 0, err
	}
	return database.RowsAffected(res), nil
}

func ExtractUgoiraFramesFromExtra(extra map[string]any) []UgoiraFrame {
	if extra == nil {
		return nil
	}
	raw, ok := extra["ugoira_frames"]
	if !ok || raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var frames []UgoiraFrame
	if json.Unmarshal(b, &frames) == nil {
		return frames
	}
	return nil
}
