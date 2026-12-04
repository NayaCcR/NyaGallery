package gallery

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/media"
	"github.com/nayaccr/nyagallery/internal/storage"
	"github.com/nayaccr/nyagallery/internal/tags"
)

type Service struct {
	DB       *database.DB
	Store    *archive.Store
	Catalog  *tags.Catalog
	Storage  *storage.Manager
	Media    *media.Queue
	MediaCfg config.Media
}

func NewService(db *database.DB, store *archive.Store) (*Service, error) {
	if err := store.EnsureLayout(); err != nil {
		return nil, err
	}
	cat, err := tags.LoadCatalog(store.TagsPath())
	if err != nil {
		return nil, err
	}
	svc := &Service{
		DB:      db,
		Store:   store,
		Catalog: cat,
	}
	if err := svc.SyncCatalogToDB(context.Background()); err != nil {
		return nil, err
	}
	return svc, nil
}

func (s *Service) SyncCatalogToDB(ctx context.Context) error {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, cat := range s.Catalog.ListCategories() {
		isDef := 0
		if cat.IsDefault {
			isDef = 1
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO tag_categories(name, color, sort_order, is_default)
			 VALUES($1, $2, $3, $4)
			 ON CONFLICT(name) DO UPDATE SET color=EXCLUDED.color, sort_order=EXCLUDED.sort_order, is_default=EXCLUDED.is_default`,
			cat.Name, cat.Color, cat.Order, isDef,
		)
		if err != nil {
			return fmt.Errorf("sync tag category %s: %w", cat.Name, err)
		}
	}

	allTags := s.Catalog.ListTags("")
	for _, t := range allTags {
		labelsJSON, _ := json.Marshal(t.Labels)
		_, err := tx.Exec(ctx,
			`INSERT INTO tags(name, category, description, labels_json, created_at, updated_at)
			 VALUES($1, $2, $3, $4, $5, $6)
			 ON CONFLICT(name) DO UPDATE SET category=EXCLUDED.category, description=EXCLUDED.description, labels_json=EXCLUDED.labels_json, updated_at=EXCLUDED.updated_at`,
			t.Name, t.Category, t.Description, string(labelsJSON), now, now,
		)
		if err != nil {
			return fmt.Errorf("sync tag %s: %w", t.Name, err)
		}
		_, _ = tx.Exec(ctx, `DELETE FROM tag_aliases WHERE tag_name=$1`, t.Name)
		for _, alias := range t.Aliases {
			_, _ = tx.Exec(ctx,
				`INSERT INTO tag_aliases(alias_normalized, alias, tag_name)
				 VALUES($1, $2, $3)
				 ON CONFLICT(alias_normalized) DO UPDATE SET alias=EXCLUDED.alias, tag_name=EXCLUDED.tag_name`,
				tags.NormalizeName(alias), alias, t.Name,
			)
		}
	}
	for _, t := range allTags {
		_, _ = tx.Exec(ctx, `DELETE FROM tag_implications WHERE tag_name=$1`, t.Name)
		for _, imp := range t.Implications {
			_, _ = tx.Exec(ctx,
				`INSERT INTO tag_implications(tag_name, implied_tag_name) VALUES($1, $2) ON CONFLICT DO NOTHING`,
				t.Name, imp,
			)
		}
		_, _ = tx.Exec(ctx, `DELETE FROM tag_suggestions WHERE tag_name=$1`, t.Name)
		for _, sug := range t.Suggestions {
			_, _ = tx.Exec(ctx,
				`INSERT INTO tag_suggestions(tag_name, suggested_tag_name) VALUES($1, $2) ON CONFLICT DO NOTHING`,
				t.Name, sug,
			)
		}
	}
	return tx.Commit(ctx)
}

type RebuildReport struct {
	AssetsIndexed int      `json:"assets_indexed"`
	PostsIndexed  int      `json:"posts_indexed"`
	Warnings      []string `json:"warnings"`
	DurationMS    int64    `json:"duration_ms"`
}

// RebuildDB rebuilds the SQL index from portable storage/metadata/*.json and storage/posts/*.json.
func (s *Service) RebuildDB(ctx context.Context) (RebuildReport, error) {
	return s.RebuildDBWithOptions(ctx, false)
}

// RebuildDBWithOptions rebuilds the SQL index from sidecar metadata/post JSON files.
// When merge is true, existing rows are preserved and updated in place instead of cleared first.
func (s *Service) RebuildDBWithOptions(ctx context.Context, merge bool) (RebuildReport, error) {
	started := time.Now()
	report := RebuildReport{Warnings: []string{}}

	assets, aWarn, err := s.Store.ScanAllMetadata(ctx, 4)
	if err != nil {
		return report, err
	}
	report.Warnings = append(report.Warnings, aWarn...)

	posts, pWarn, err := s.Store.ScanAllPosts(ctx, 4)
	if err != nil {
		return report, err
	}
	report.Warnings = append(report.Warnings, pWarn...)

	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return report, err
	}
	defer tx.Rollback(ctx)

	if !merge {
		if _, err := tx.Exec(ctx, `DELETE FROM asset_tags`); err != nil {
			return report, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM assets`); err != nil {
			return report, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM post_tags`); err != nil {
			return report, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM posts`); err != nil {
			return report, err
		}
	}

	for _, meta := range assets {
		if err := s.indexAssetTx(ctx, tx, meta); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("asset %s: %v", meta.AssetKey, err))
			continue
		}
		report.AssetsIndexed++
	}
	for _, post := range posts {
		if err := s.indexPostTx(ctx, tx, post); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("post %s: %v", post.PostKey, err))
			continue
		}
		report.PostsIndexed++
	}

	if err := tx.Commit(ctx); err != nil {
		return report, err
	}
	_ = s.Catalog.Save(s.Store.TagsPath())
	_ = s.SyncCatalogToDB(ctx)
	report.DurationMS = time.Since(started).Milliseconds()
	return report, nil
}

type LibraryStats struct {
	TotalAssets    int64            `json:"total_assets"`
	TotalPosts     int64            `json:"total_posts"`
	TotalTags      int64            `json:"total_tags"`
	TotalEntities  int64            `json:"total_entities"`
	TotalFolders   int64            `json:"total_folders"`
	TotalBytes     int64            `json:"total_bytes"`
	AssetsBySource map[string]int64 `json:"assets_by_source"`
}

func (s *Service) Stats(ctx context.Context) (LibraryStats, error) {
	st := LibraryStats{AssetsBySource: make(map[string]int64)}
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*), COALESCE(SUM(file_size), 0) FROM assets WHERE deletion_status IS NULL OR deletion_status=''`).Scan(&st.TotalAssets, &st.TotalBytes)
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM posts`).Scan(&st.TotalPosts)
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM tags`).Scan(&st.TotalTags)
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM entities`).Scan(&st.TotalEntities)
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM virtual_folders`).Scan(&st.TotalFolders)
	rows, err := s.DB.Query(ctx, `SELECT source, COUNT(*) FROM assets WHERE deletion_status IS NULL OR deletion_status='' GROUP BY source`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var src string
			var cnt int64
			if rows.Scan(&src, &cnt) == nil {
				st.AssetsBySource[src] = cnt
			}
		}
	}
	return st, nil
}

func formatNullableTime(t *time.Time) any {
	if t == nil || t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339Nano)
}

func parseNullableTime(raw string) *time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999Z07:00",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05",
		"2006-01-02",
	} {
		if t, err := time.Parse(layout, s); err == nil {
			u := t.UTC()
			return &u
		}
	}
	return nil
}

func boolPtrToAny(b *bool) any {
	if b == nil {
		return nil
	}
	if *b {
		return 1
	}
	return 0
}

func intPtrToAny(v *int) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullableString(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return strings.TrimSpace(s)
}
