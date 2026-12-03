package watch

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/gallery"
)

var allowedWatchExts = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".webp": true,
	".gif":  true,
	".avif": true,
	".apng": true,
}

type WatchDir struct {
	ID                string     `json:"id"`
	Path              string     `json:"path"`
	ConflictPolicy    string     `json:"conflict_policy"` // "skip" | "replace"
	DefaultArtist     string     `json:"default_artist"`
	DefaultRating     string     `json:"default_rating"`
	DefaultVisibility string     `json:"default_visibility"`
	StorageStrategy   string     `json:"storage_strategy"`
	Enabled           bool       `json:"enabled"`
	LastScanAt        *time.Time `json:"last_scan_at,omitempty"`
	ImportedCount     int64      `json:"imported_count"`
	LastError         string     `json:"last_error,omitempty"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
}

type fileFingerprint struct {
	size    int64
	modUnix int64
}

type Manager struct {
	DB      *database.DB
	Gallery *gallery.Service
	Logger  *slog.Logger

	mu        sync.Mutex
	snapshots map[string]map[string]fileFingerprint
	started   bool
}

func NewManager(db *database.DB, gal *gallery.Service, logger *slog.Logger) *Manager {
	if logger == nil {
		logger = slog.Default()
	}
	return &Manager{
		DB:        db,
		Gallery:   gal,
		Logger:    logger,
		snapshots: make(map[string]map[string]fileFingerprint),
	}
}

func (m *Manager) Start(ctx context.Context) {
	m.mu.Lock()
	if m.started {
		m.mu.Unlock()
		return
	}
	m.started = true
	m.mu.Unlock()

	go func() {
		ticker := time.NewTicker(8 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				dirs, err := m.List(ctx)
				if err != nil {
					continue
				}
				for _, d := range dirs {
					if d.Enabled {
						_, _ = m.ScanDir(ctx, d.ID)
					}
				}
			}
		}
	}()
}

func (m *Manager) List(ctx context.Context) ([]WatchDir, error) {
	rows, err := m.DB.Query(ctx,
		`SELECT id, path, conflict_policy, default_artist, default_rating, default_visibility, storage_strategy,
		 enabled, last_scan_at, imported_count, last_error, created_at, updated_at
		 FROM watch_dirs ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []WatchDir{}
	for rows.Next() {
		var d WatchDir
		var en int
		var lastScanRaw sql.NullString
		var createdRaw, updatedRaw string
		if err := rows.Scan(
			&d.ID, &d.Path, &d.ConflictPolicy, &d.DefaultArtist, &d.DefaultRating, &d.DefaultVisibility,
			&d.StorageStrategy, &en, &lastScanRaw, &d.ImportedCount, &d.LastError, &createdRaw, &updatedRaw,
		); err != nil {
			return nil, err
		}
		d.Enabled = en != 0
		if lastScanRaw.Valid && lastScanRaw.String != "" {
			if t, err := time.Parse(time.RFC3339Nano, lastScanRaw.String); err == nil {
				d.LastScanAt = &t
			}
		}
		if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
			d.CreatedAt = t
		}
		if t, err := time.Parse(time.RFC3339Nano, updatedRaw); err == nil {
			d.UpdatedAt = t
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (m *Manager) Get(ctx context.Context, id string) (WatchDir, error) {
	var d WatchDir
	var en int
	var lastScanRaw sql.NullString
	var createdRaw, updatedRaw string
	err := m.DB.QueryRow(ctx,
		`SELECT id, path, conflict_policy, default_artist, default_rating, default_visibility, storage_strategy,
		 enabled, last_scan_at, imported_count, last_error, created_at, updated_at
		 FROM watch_dirs WHERE id=$1`, id,
	).Scan(
		&d.ID, &d.Path, &d.ConflictPolicy, &d.DefaultArtist, &d.DefaultRating, &d.DefaultVisibility,
		&d.StorageStrategy, &en, &lastScanRaw, &d.ImportedCount, &d.LastError, &createdRaw, &updatedRaw,
	)
	if err != nil {
		return WatchDir{}, err
	}
	d.Enabled = en != 0
	if lastScanRaw.Valid && lastScanRaw.String != "" {
		if t, err := time.Parse(time.RFC3339Nano, lastScanRaw.String); err == nil {
			d.LastScanAt = &t
		}
	}
	if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
		d.CreatedAt = t
	}
	if t, err := time.Parse(time.RFC3339Nano, updatedRaw); err == nil {
		d.UpdatedAt = t
	}
	return d, nil
}

func (m *Manager) Upsert(ctx context.Context, in WatchDir) (WatchDir, error) {
	cleanPath := strings.TrimSpace(in.Path)
	if cleanPath == "" {
		return WatchDir{}, errors.New("watch directory path is required")
	}
	absPath, err := filepath.Abs(cleanPath)
	if err != nil {
		return WatchDir{}, err
	}
	if err := os.MkdirAll(absPath, 0o755); err != nil {
		return WatchDir{}, fmt.Errorf("prepare watch directory: %w", err)
	}
	policy := strings.ToLower(strings.TrimSpace(in.ConflictPolicy))
	if policy != "replace" {
		policy = "skip"
	}
	rating := strings.TrimSpace(in.DefaultRating)
	if rating == "" {
		rating = "safe"
	}
	vis := strings.TrimSpace(in.DefaultVisibility)
	if vis != "private" {
		vis = "public"
	}
	strategy := strings.TrimSpace(in.StorageStrategy)
	if strategy == "" {
		strategy = "local"
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id, err = appcrypto.RandomToken(12)
		if err != nil {
			return WatchDir{}, err
		}
	}
	en := 0
	if in.Enabled {
		en = 1
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = m.DB.Exec(ctx,
		`INSERT INTO watch_dirs(id, path, conflict_policy, default_artist, default_rating, default_visibility, storage_strategy, enabled, created_at, updated_at)
		 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		 ON CONFLICT(path) DO UPDATE SET
			conflict_policy=EXCLUDED.conflict_policy,
			default_artist=EXCLUDED.default_artist,
			default_rating=EXCLUDED.default_rating,
			default_visibility=EXCLUDED.default_visibility,
			storage_strategy=EXCLUDED.storage_strategy,
			enabled=EXCLUDED.enabled,
			updated_at=EXCLUDED.updated_at`,
		id, absPath, policy, strings.TrimSpace(in.DefaultArtist), rating, vis, strategy, en, now, now,
	)
	if err != nil {
		return WatchDir{}, err
	}
	var actualID string
	_ = m.DB.QueryRow(ctx, `SELECT id FROM watch_dirs WHERE path=$1`, absPath).Scan(&actualID)
	return m.Get(ctx, actualID)
}

func (m *Manager) Delete(ctx context.Context, id string) error {
	res, err := m.DB.Exec(ctx, `DELETE FROM watch_dirs WHERE id=$1`, id)
	if err != nil {
		return err
	}
	if database.RowsAffected(res) == 0 {
		return database.ErrNoRows
	}
	m.mu.Lock()
	delete(m.snapshots, id)
	m.mu.Unlock()
	return nil
}

type ScanReport struct {
	WatchID  string   `json:"watch_id"`
	Scanned  int      `json:"scanned"`
	Imported int      `json:"imported"`
	Skipped  int      `json:"skipped"`
	Errors   []string `json:"errors"`
}

func isWatchableFile(name string) bool {
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, ".ugoira.zip") {
		return true
	}
	return allowedWatchExts[filepath.Ext(lower)]
}

func (m *Manager) ScanDir(ctx context.Context, id string) (ScanReport, error) {
	d, err := m.Get(ctx, id)
	if err != nil {
		return ScanReport{}, err
	}
	report := ScanReport{WatchID: d.ID, Errors: []string{}}
	current := make(map[string]fileFingerprint)

	walkErr := filepath.WalkDir(d.Path, func(p string, entry fs.DirEntry, wErr error) error {
		if wErr != nil {
			return nil
		}
		if entry.IsDir() {
			if strings.HasPrefix(entry.Name(), ".") && p != d.Path {
				return filepath.SkipDir
			}
			return nil
		}
		if !isWatchableFile(entry.Name()) {
			return nil
		}
		info, err := entry.Info()
		if err != nil || info.Size() == 0 {
			return nil
		}
		current[p] = fileFingerprint{size: info.Size(), modUnix: info.ModTime().UnixNano()}
		return nil
	})
	if walkErr != nil {
		_, _ = m.DB.Exec(ctx, `UPDATE watch_dirs SET last_error=$1, updated_at=$2 WHERE id=$3`,
			walkErr.Error(), time.Now().UTC().Format(time.RFC3339Nano), d.ID)
		return report, walkErr
	}

	m.mu.Lock()
	prev := m.snapshots[d.ID]
	if prev == nil {
		prev = make(map[string]fileFingerprint)
	}
	m.mu.Unlock()

	dupPolicy := "skip"
	if d.ConflictPolicy == "replace" {
		dupPolicy = "overwrite"
	}

	for filePath, fp := range current {
		report.Scanned++
		if oldFP, seen := prev[filePath]; seen && oldFP == fp {
			report.Skipped++
			continue
		}
		f, err := os.Open(filePath)
		if err != nil {
			report.Errors = append(report.Errors, fmt.Sprintf("%s: %v", filepath.Base(filePath), err))
			continue
		}
		info, _ := f.Stat()
		var fallbackMod *time.Time
		if info != nil {
			t := info.ModTime().UTC()
			fallbackMod = &t
		}
		res, err := m.Gallery.IngestLocalUpload(ctx, gallery.UploadInput{
			Reader:          f,
			Filename:        filepath.Base(filePath),
			ArtistName:      d.DefaultArtist,
			AgeRating:       d.DefaultRating,
			Visibility:      d.DefaultVisibility,
			StorageStrategy: d.StorageStrategy,
			DuplicatePolicy: dupPolicy,
			FallbackTime:    fallbackMod,
			SourceOverride:  "watch",
		})
		_ = f.Close()
		if err != nil {
			report.Errors = append(report.Errors, fmt.Sprintf("%s: %v", filepath.Base(filePath), err))
			continue
		}
		if res.DuplicateSkipped {
			report.Skipped++
		} else {
			report.Imported++
		}
	}

	m.mu.Lock()
	m.snapshots[d.ID] = current
	m.mu.Unlock()

	now := time.Now().UTC().Format(time.RFC3339Nano)
	lastErr := ""
	if len(report.Errors) > 0 {
		lastErr = strings.Join(report.Errors, "; ")
		if len(lastErr) > 500 {
			lastErr = lastErr[:500]
		}
	}
	_, _ = m.DB.Exec(ctx,
		`UPDATE watch_dirs SET last_scan_at=$1, imported_count=imported_count+$2, last_error=$3, updated_at=$1 WHERE id=$4`,
		now, report.Imported, lastErr, d.ID,
	)
	return report, nil
}
