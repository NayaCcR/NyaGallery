package gallery

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/tags"
)

func statFile(p string) (os.FileInfo, error) {
	info, err := os.Stat(p)
	if err != nil || info.IsDir() {
		return nil, os.ErrNotExist
	}
	return info, nil
}

// ---------- Tag Frequency & Catalog Persistence ----------

type TagStatItem struct {
	Name        string            `json:"name"`
	Category    string            `json:"category"`
	Count       int64             `json:"count"`
	Labels      map[string]string `json:"labels,omitempty"`
	Aliases     []string          `json:"aliases,omitempty"`
	Description string            `json:"description,omitempty"`
}

func (s *Service) TagStats(ctx context.Context, limit int, category string, viewer *auth.User) ([]TagStatItem, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	where := []string{"(a.deletion_status IS NULL OR a.deletion_status = '')"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if viewer == nil {
		where = append(where, "a.visibility = 'public'")
		where = append(where, "(a.age_rating IS NULL OR a.age_rating NOT IN ('r18', 'r18g'))")
	} else {
		if !viewer.HasPermission("admin") {
			p := arg(viewer.ID)
			where = append(where, fmt.Sprintf("(a.visibility = 'public' OR a.uploader_user_id = %s)", p))
		}
		if !viewer.Preferences.ShowR18 {
			where = append(where, "(a.age_rating IS NULL OR a.age_rating <> 'r18')")
		}
		if !viewer.Preferences.ShowR18G {
			where = append(where, "(a.age_rating IS NULL OR a.age_rating <> 'r18g')")
		}
	}
	if cat := tags.NormalizeName(category); cat != "" {
		where = append(where, "at.tag_name LIKE "+arg(cat+":%"))
	}
	limP := arg(limit)
	q := fmt.Sprintf(
		`SELECT at.tag_name, COUNT(*) AS cnt
		 FROM asset_tags at
		 JOIN assets a ON a.asset_key = at.asset_key
		 WHERE %s
		 GROUP BY at.tag_name
		 ORDER BY cnt DESC, at.tag_name ASC
		 LIMIT %s`,
		strings.Join(where, " AND "), limP,
	)
	rows, err := s.DB.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TagStatItem{}
	for rows.Next() {
		var name string
		var cnt int64
		if err := rows.Scan(&name, &cnt); err != nil {
			return nil, err
		}
		item := TagStatItem{
			Name:     name,
			Category: tags.TagCategoryName(name),
			Count:    cnt,
		}
		if ct, ok := s.Catalog.Get(name); ok {
			item.Labels = ct.Labels
			item.Aliases = ct.Aliases
			item.Description = ct.Description
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) PersistCatalog(ctx context.Context) error {
	if err := s.Catalog.Save(s.Store.TagsPath()); err != nil {
		return err
	}
	return s.SyncCatalogToDB(ctx)
}

// ---------- Posts ----------

func (s *Service) indexPostTx(ctx context.Context, q database.Queryer, post archive.GalleryPost) error {
	post.Normalize()
	tagsJSON, _ := json.Marshal(post.Tags)
	canonJSON, _ := json.Marshal(post.CanonicalTags)
	attJSON, _ := json.Marshal(post.Attachments)
	metrics := post.Metrics
	if metrics == nil {
		metrics = map[string]int{}
	}
	metricsJSON, _ := json.Marshal(metrics)
	extra := post.Extra
	if extra == nil {
		extra = map[string]any{}
	}
	extraJSON, _ := json.Marshal(extra)
	now := time.Now().UTC().Format(time.RFC3339Nano)

	_, err := q.Exec(ctx,
		`INSERT INTO posts (
			post_key, source, source_id, author_key, author_id, author_name, author_handle, author_avatar_url,
			content, content_warning, posted_at, scraped_at, source_url, language, visibility, age_rating,
			tags_json, canonical_tags_json, attachments_json,
			reply_to_url, repost_of_url, quote_of_url, metrics_json, extra_json, created_at, updated_at
		) VALUES (
			$1,$2,$3,$4,$5,$6,$7,$8,
			$9,$10,$11,$12,$13,$14,$15,$16,
			$17,$18,$19,
			$20,$21,$22,$23,$24,$25,$26
		)
		ON CONFLICT(post_key) DO UPDATE SET
			source=EXCLUDED.source, source_id=EXCLUDED.source_id, author_key=EXCLUDED.author_key,
			author_id=EXCLUDED.author_id, author_name=EXCLUDED.author_name, author_handle=EXCLUDED.author_handle,
			author_avatar_url=EXCLUDED.author_avatar_url, content=EXCLUDED.content,
			content_warning=EXCLUDED.content_warning, posted_at=EXCLUDED.posted_at, scraped_at=EXCLUDED.scraped_at,
			source_url=EXCLUDED.source_url, language=EXCLUDED.language, visibility=EXCLUDED.visibility,
			age_rating=EXCLUDED.age_rating, tags_json=EXCLUDED.tags_json,
			canonical_tags_json=EXCLUDED.canonical_tags_json, attachments_json=EXCLUDED.attachments_json,
			reply_to_url=EXCLUDED.reply_to_url, repost_of_url=EXCLUDED.repost_of_url,
			quote_of_url=EXCLUDED.quote_of_url, metrics_json=EXCLUDED.metrics_json,
			extra_json=EXCLUDED.extra_json, updated_at=EXCLUDED.updated_at`,
		post.PostKey, post.Source, post.SourceID, post.AuthorKey, post.AuthorID, post.AuthorName, post.AuthorHandle, post.AuthorAvatarURL,
		post.Content, post.ContentWarning, formatNullableTime(post.PostedAt), post.ScrapedAt.UTC().Format(time.RFC3339Nano),
		post.SourceURL, nullableString(post.Language), post.Visibility, nullableString(post.AgeRating),
		string(tagsJSON), string(canonJSON), string(attJSON),
		post.ReplyToURL, post.RepostOfURL, post.QuoteOfURL, string(metricsJSON), string(extraJSON), now, now,
	)
	if err != nil {
		return err
	}
	_, _ = q.Exec(ctx, `DELETE FROM post_tags WHERE post_key=$1`, post.PostKey)
	for _, t := range s.Catalog.ExpandImplications(post.CanonicalTags) {
		_, _ = q.Exec(ctx, `INSERT INTO post_tags(post_key, tag_name) VALUES($1, $2) ON CONFLICT DO NOTHING`, post.PostKey, t)
	}
	return nil
}

func (s *Service) UpsertPost(ctx context.Context, post archive.GalleryPost) (archive.GalleryPost, error) {
	post.Normalize()
	if err := s.Store.UpsertPost(post, ""); err != nil {
		return archive.GalleryPost{}, err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return archive.GalleryPost{}, err
	}
	defer tx.Rollback(ctx)
	if err := s.indexPostTx(ctx, tx, post); err != nil {
		return archive.GalleryPost{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return archive.GalleryPost{}, err
	}
	return post, nil
}

type PostListResult struct {
	Items  []archive.GalleryPost `json:"items"`
	Total  int64                 `json:"total"`
	Limit  int                   `json:"limit"`
	Offset int                   `json:"offset"`
}

func (s *Service) ListPosts(ctx context.Context, source, query string, limit, offset int, viewer *auth.User) (PostListResult, error) {
	if limit <= 0 {
		limit = 30
	}
	if limit > 100 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if viewer == nil {
		where = append(where, "visibility = 'public'")
		where = append(where, "(age_rating IS NULL OR age_rating NOT IN ('r18', 'r18g'))")
	} else {
		if !viewer.Preferences.ShowR18 {
			where = append(where, "(age_rating IS NULL OR age_rating <> 'r18')")
		}
		if !viewer.Preferences.ShowR18G {
			where = append(where, "(age_rating IS NULL OR age_rating <> 'r18g')")
		}
	}
	if src := strings.TrimSpace(source); src != "" {
		where = append(where, "source = "+arg(archive.NormalizePostSource(src)))
	}
	if q := strings.TrimSpace(query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		p := arg(like)
		where = append(where, fmt.Sprintf("(LOWER(content) LIKE %s OR LOWER(author_name) LIKE %s OR LOWER(author_handle) LIKE %s)", p, p, p))
	}
	whereSQL := strings.Join(where, " AND ")
	var total int64
	if err := s.DB.QueryRow(ctx, "SELECT COUNT(*) FROM posts WHERE "+whereSQL, args...).Scan(&total); err != nil {
		return PostListResult{}, err
	}
	limP := arg(limit)
	offP := arg(offset)
	rows, err := s.DB.Query(ctx,
		fmt.Sprintf(`SELECT post_key, source, source_id, author_key, author_id, author_name, author_handle, author_avatar_url,
		 content, content_warning, posted_at, scraped_at, source_url, language, visibility, age_rating,
		 tags_json, canonical_tags_json, attachments_json, reply_to_url, repost_of_url, quote_of_url, metrics_json, extra_json
		 FROM posts WHERE %s ORDER BY COALESCE(posted_at, scraped_at) DESC, post_key DESC LIMIT %s OFFSET %s`, whereSQL, limP, offP),
		args...,
	)
	if err != nil {
		return PostListResult{}, err
	}
	defer rows.Close()
	items := []archive.GalleryPost{}
	for rows.Next() {
		var p archive.GalleryPost
		var postedRaw, scrapedRaw, lang, rating sql.NullString
		var tagsRaw, canonRaw, attRaw, metricsRaw, extraRaw string
		if err := rows.Scan(
			&p.PostKey, &p.Source, &p.SourceID, &p.AuthorKey, &p.AuthorID, &p.AuthorName, &p.AuthorHandle, &p.AuthorAvatarURL,
			&p.Content, &p.ContentWarning, &postedRaw, &scrapedRaw, &p.SourceURL, &lang, &p.Visibility, &rating,
			&tagsRaw, &canonRaw, &attRaw, &p.ReplyToURL, &p.RepostOfURL, &p.QuoteOfURL, &metricsRaw, &extraRaw,
		); err != nil {
			return PostListResult{}, err
		}
		p.PostedAt = parseNullableTime(postedRaw.String)
		if t := parseNullableTime(scrapedRaw.String); t != nil {
			p.ScrapedAt = *t
		}
		p.Language = lang.String
		p.AgeRating = rating.String
		_ = json.Unmarshal([]byte(tagsRaw), &p.Tags)
		_ = json.Unmarshal([]byte(canonRaw), &p.CanonicalTags)
		_ = json.Unmarshal([]byte(attRaw), &p.Attachments)
		_ = json.Unmarshal([]byte(metricsRaw), &p.Metrics)
		_ = json.Unmarshal([]byte(extraRaw), &p.Extra)
		items = append(items, p)
	}
	return PostListResult{Items: items, Total: total, Limit: limit, Offset: offset}, rows.Err()
}

// ExportAllPosts returns every post row stored in the SQL database for backup or mode conversion.
func (s *Service) ExportAllPosts(ctx context.Context) ([]archive.GalleryPost, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT post_key, source, source_id, author_key, author_id, author_name, author_handle, author_avatar_url,
		 content, content_warning, posted_at, scraped_at, source_url, language, visibility, age_rating,
		 tags_json, canonical_tags_json, attachments_json, reply_to_url, repost_of_url, quote_of_url, metrics_json, extra_json
		 FROM posts ORDER BY post_key ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []archive.GalleryPost{}
	for rows.Next() {
		var p archive.GalleryPost
		var postedRaw, scrapedRaw, lang, rating sql.NullString
		var tagsRaw, canonRaw, attRaw, metricsRaw, extraRaw string
		if err := rows.Scan(
			&p.PostKey, &p.Source, &p.SourceID, &p.AuthorKey, &p.AuthorID, &p.AuthorName, &p.AuthorHandle, &p.AuthorAvatarURL,
			&p.Content, &p.ContentWarning, &postedRaw, &scrapedRaw, &p.SourceURL, &lang, &p.Visibility, &rating,
			&tagsRaw, &canonRaw, &attRaw, &p.ReplyToURL, &p.RepostOfURL, &p.QuoteOfURL, &metricsRaw, &extraRaw,
		); err != nil {
			return nil, err
		}
		p.PostedAt = parseNullableTime(postedRaw.String)
		if t := parseNullableTime(scrapedRaw.String); t != nil {
			p.ScrapedAt = *t
		}
		p.Language = lang.String
		p.AgeRating = rating.String
		_ = json.Unmarshal([]byte(tagsRaw), &p.Tags)
		_ = json.Unmarshal([]byte(canonRaw), &p.CanonicalTags)
		_ = json.Unmarshal([]byte(attRaw), &p.Attachments)
		_ = json.Unmarshal([]byte(metricsRaw), &p.Metrics)
		_ = json.Unmarshal([]byte(extraRaw), &p.Extra)
		p.Normalize()
		out = append(out, p)
	}
	return out, rows.Err()
}

// ---------- Entities ----------

type Entity struct {
	ID         string         `json:"id"`
	Type       string         `json:"type"`
	EntityID   string         `json:"entity_id"`
	Name       string         `json:"name"`
	Metadata   map[string]any `json:"metadata"`
	AssetCount int64          `json:"asset_count"`
	CreatedAt  time.Time      `json:"created_at"`
	UpdatedAt  time.Time      `json:"updated_at"`
}

func (s *Service) ListEntities(ctx context.Context, entityType, q string) ([]Entity, error) {
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if t := strings.TrimSpace(entityType); t != "" {
		where = append(where, "e.entity_type = "+arg(strings.ToLower(t)))
	}
	if sQ := strings.TrimSpace(q); sQ != "" {
		p := arg("%" + strings.ToLower(sQ) + "%")
		where = append(where, fmt.Sprintf("(LOWER(e.name) LIKE %s OR LOWER(e.entity_id) LIKE %s)", p, p))
	}
	rows, err := s.DB.Query(ctx,
		fmt.Sprintf(`SELECT e.id, e.entity_type, e.entity_id, e.name, e.metadata_json, e.created_at, e.updated_at,
		 (SELECT COUNT(*) FROM entity_assets ea WHERE ea.entity_pk = e.id) AS cnt
		 FROM entities e WHERE %s ORDER BY e.entity_type ASC, e.name ASC`, strings.Join(where, " AND ")),
		args...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Entity{}
	for rows.Next() {
		var e Entity
		var metaRaw, createdRaw, updatedRaw string
		if err := rows.Scan(&e.ID, &e.Type, &e.EntityID, &e.Name, &metaRaw, &createdRaw, &updatedRaw, &e.AssetCount); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(metaRaw), &e.Metadata)
		if e.Metadata == nil {
			e.Metadata = map[string]any{}
		}
		if t := parseNullableTime(createdRaw); t != nil {
			e.CreatedAt = *t
		}
		if t := parseNullableTime(updatedRaw); t != nil {
			e.UpdatedAt = *t
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Service) UpsertEntity(ctx context.Context, entityType, entityID, name string, metadata map[string]any) (Entity, error) {
	entityType = strings.ToLower(strings.TrimSpace(entityType))
	entityID = strings.TrimSpace(entityID)
	name = strings.TrimSpace(name)
	if entityType == "" || entityID == "" || name == "" {
		return Entity{}, errors.New("entity type, entity_id, and name are required")
	}
	if metadata == nil {
		metadata = map[string]any{}
	}
	metaJSON, _ := json.Marshal(metadata)
	now := time.Now().UTC()
	var existingID string
	err := s.DB.QueryRow(ctx, `SELECT id FROM entities WHERE entity_type=$1 AND entity_id=$2`, entityType, entityID).Scan(&existingID)
	if err == nil && existingID != "" {
		_, err = s.DB.Exec(ctx,
			`UPDATE entities SET name=$1, metadata_json=$2, updated_at=$3 WHERE id=$4`,
			name, string(metaJSON), now.Format(time.RFC3339Nano), existingID,
		)
		if err != nil {
			return Entity{}, err
		}
		return s.GetEntity(ctx, existingID)
	}
	pk, err := appcrypto.RandomToken(12)
	if err != nil {
		return Entity{}, err
	}
	_, err = s.DB.Exec(ctx,
		`INSERT INTO entities(id, entity_type, entity_id, name, metadata_json, created_at, updated_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7)`,
		pk, entityType, entityID, name, string(metaJSON), now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return Entity{}, err
	}
	return s.GetEntity(ctx, pk)
}

func (s *Service) GetEntity(ctx context.Context, id string) (Entity, error) {
	var e Entity
	var metaRaw, createdRaw, updatedRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT e.id, e.entity_type, e.entity_id, e.name, e.metadata_json, e.created_at, e.updated_at,
		 (SELECT COUNT(*) FROM entity_assets ea WHERE ea.entity_pk = e.id)
		 FROM entities e WHERE e.id=$1`, id,
	).Scan(&e.ID, &e.Type, &e.EntityID, &e.Name, &metaRaw, &createdRaw, &updatedRaw, &e.AssetCount)
	if err != nil {
		return Entity{}, err
	}
	_ = json.Unmarshal([]byte(metaRaw), &e.Metadata)
	if e.Metadata == nil {
		e.Metadata = map[string]any{}
	}
	if t := parseNullableTime(createdRaw); t != nil {
		e.CreatedAt = *t
	}
	if t := parseNullableTime(updatedRaw); t != nil {
		e.UpdatedAt = *t
	}
	return e, nil
}

func (s *Service) LinkEntityAssets(ctx context.Context, entityPK string, assetKeys []string) (int, error) {
	linked := 0
	for _, k := range assetKeys {
		k = strings.TrimSpace(k)
		if k == "" {
			continue
		}
		res, err := s.DB.Exec(ctx,
			`INSERT INTO entity_assets(entity_pk, asset_key) VALUES($1, $2) ON CONFLICT DO NOTHING`,
			entityPK, k,
		)
		if err == nil && database.RowsAffected(res) > 0 {
			linked++
		}
	}
	return linked, nil
}

func (s *Service) UnlinkEntityAsset(ctx context.Context, entityPK, assetKey string) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM entity_assets WHERE entity_pk=$1 AND asset_key=$2`, entityPK, assetKey)
	return err
}

func (s *Service) EntityAssets(ctx context.Context, entityPK string, limit, offset int, viewer *auth.User) (AssetListResult, error) {
	if limit <= 0 {
		limit = 40
	}
	where := []string{
		"EXISTS (SELECT 1 FROM entity_assets ea WHERE ea.entity_pk = $1 AND ea.asset_key = a.asset_key)",
		"(a.deletion_status IS NULL OR a.deletion_status = '')",
	}
	args := []any{entityPK}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if viewer == nil {
		where = append(where, "a.visibility = 'public'", "(a.age_rating IS NULL OR a.age_rating NOT IN ('r18', 'r18g'))")
	} else {
		if !viewer.Preferences.ShowR18 {
			where = append(where, "(a.age_rating IS NULL OR a.age_rating <> 'r18')")
		}
		if !viewer.Preferences.ShowR18G {
			where = append(where, "(a.age_rating IS NULL OR a.age_rating <> 'r18g')")
		}
	}
	whereSQL := strings.Join(where, " AND ")
	var total int64
	if err := s.DB.QueryRow(ctx, "SELECT COUNT(*) FROM assets a WHERE "+whereSQL, args...).Scan(&total); err != nil {
		return AssetListResult{}, err
	}
	limP := arg(limit)
	offP := arg(offset)
	rows, err := s.DB.Query(ctx,
		fmt.Sprintf(`SELECT %s FROM assets a WHERE %s ORDER BY COALESCE(a.published_at, a.ingested_at) DESC LIMIT %s OFFSET %s`,
			assetSelectColumns, whereSQL, limP, offP),
		args...,
	)
	if err != nil {
		return AssetListResult{}, err
	}
	defer rows.Close()
	items := []AssetView{}
	keys := []string{}
	for rows.Next() {
		v, err := scanAssetRow(rows)
		if err != nil {
			return AssetListResult{}, err
		}
		items = append(items, v)
		keys = append(keys, v.AssetKey)
	}
	tagMap, _ := s.loadTagsForAssets(ctx, keys)
	for i := range items {
		items[i].DerivedTags = tags.SortTagNames(tagMap[items[i].AssetKey])
	}
	return AssetListResult{Items: items, Total: total, Limit: limit, Offset: offset, SortBy: "published_at", SortOrder: "desc"}, rows.Err()
}

// ---------- Virtual Folders ----------

type VirtualFolder struct {
	Name        string `json:"name"`
	Group       string `json:"group"`
	Query       string `json:"query"`
	Description string `json:"description"`
}

func (s *Service) ListVirtualFolders(ctx context.Context) ([]VirtualFolder, error) {
	rows, err := s.DB.Query(ctx, `SELECT name, folder_group, query, description FROM virtual_folders ORDER BY folder_group ASC, name ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VirtualFolder{}
	for rows.Next() {
		var vf VirtualFolder
		if err := rows.Scan(&vf.Name, &vf.Group, &vf.Query, &vf.Description); err != nil {
			return nil, err
		}
		out = append(out, vf)
	}
	return out, rows.Err()
}

func (s *Service) UpsertVirtualFolder(ctx context.Context, vf VirtualFolder) (VirtualFolder, error) {
	vf.Name = strings.TrimSpace(vf.Name)
	vf.Query = strings.TrimSpace(vf.Query)
	if vf.Name == "" || vf.Query == "" {
		return VirtualFolder{}, errors.New("virtual folder name and query are required")
	}
	if strings.TrimSpace(vf.Group) == "" {
		vf.Group = "custom"
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.DB.Exec(ctx,
		`INSERT INTO virtual_folders(name, folder_group, query, description, created_at, updated_at)
		 VALUES($1, $2, $3, $4, $5, $6)
		 ON CONFLICT(name) DO UPDATE SET folder_group=EXCLUDED.folder_group, query=EXCLUDED.query, description=EXCLUDED.description, updated_at=EXCLUDED.updated_at`,
		vf.Name, vf.Group, vf.Query, strings.TrimSpace(vf.Description), now, now,
	)
	return vf, err
}

func (s *Service) DeleteVirtualFolder(ctx context.Context, name string) error {
	res, err := s.DB.Exec(ctx, `DELETE FROM virtual_folders WHERE name=$1`, strings.TrimSpace(name))
	if err != nil {
		return err
	}
	if database.RowsAffected(res) == 0 {
		return database.ErrNoRows
	}
	return nil
}
