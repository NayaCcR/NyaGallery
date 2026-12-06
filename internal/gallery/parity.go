package gallery

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/tags"
)

const (
	ShareTokenPrefix = "nysl_"
)

var (
	ErrShareInvalid          = errors.New("share link is invalid, revoked, or expired")
	ErrSharePasswordRequired = errors.New("share link password required")
	ErrShareWrongPassword    = errors.New("incorrect share link password")
	ErrShortLinkInvalid      = errors.New("short link is invalid, revoked, or expired")
	ErrForbidden             = errors.New("permission denied")

	slugPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{2,64}$`)
)

// ---------- Siblings (Multi-Page Artwork Navigation) ----------

func canViewerSeeRow(a AssetView, viewer *auth.User) bool {
	if a.DeletionStatus != "" && (viewer == nil || !viewer.HasPermission("admin")) {
		return false
	}
	if viewer == nil {
		if a.Visibility != "public" {
			return false
		}
		return a.AgeRating != "r18" && a.AgeRating != "r18g"
	}
	if a.Visibility != "public" && !viewer.HasPermission("admin") && a.UploaderUserID != viewer.ID {
		return false
	}
	return true
}

func pageSortOrder(a AssetView) int {
	if a.PageIndex != nil {
		return *a.PageIndex
	}
	if a.Extra != nil {
		if raw, ok := a.Extra["pixiv_page_index"]; ok {
			switch v := raw.(type) {
			case float64:
				return int(v)
			case int:
				return v
			case string:
				if n, err := strconv.Atoi(v); err == nil {
					return n
				}
			}
		}
	}
	return 0
}

func (s *Service) AssetSiblings(ctx context.Context, assetKey string, viewer *auth.User) ([]AssetView, error) {
	anchor, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return nil, err
	}
	if !canViewerSeeRow(anchor, viewer) {
		return nil, ErrForbidden
	}

	rows, err := s.DB.Query(ctx,
		fmt.Sprintf(
			`SELECT %s FROM assets a
			 WHERE a.source = $1 AND a.source_id = $2
			   AND (a.deletion_status IS NULL OR a.deletion_status = '')
			 ORDER BY COALESCE(a.page_index, 0) ASC, a.asset_key ASC`,
			assetSelectColumns,
		),
		anchor.Source, anchor.SourceID,
	)
	if err != nil {
		return nil, err
	}
	items := []AssetView{}
	seen := map[string]bool{}
	for rows.Next() {
		v, sErr := scanAssetRow(rows)
		if sErr != nil {
			rows.Close()
			return nil, sErr
		}
		if canViewerSeeRow(v, viewer) {
			items = append(items, v)
			seen[v.AssetKey] = true
		}
	}
	rows.Close()

	// Fallback for manually uploaded multi-page Pixiv files sharing pixiv_artwork_id in extra_json.
	if len(items) <= 1 && anchor.Extra != nil {
		if pid, ok := anchor.Extra["pixiv_artwork_id"].(string); ok && strings.TrimSpace(pid) != "" {
			pattern := fmt.Sprintf(`%%"pixiv_artwork_id":"%s"%%`, strings.TrimSpace(pid))
			pRows, pErr := s.DB.Query(ctx,
				fmt.Sprintf(
					`SELECT %s FROM assets a
					 WHERE a.extra_json LIKE $1
					   AND (a.deletion_status IS NULL OR a.deletion_status = '')
					 ORDER BY a.original_filename ASC, a.asset_key ASC
					 LIMIT 200`,
					assetSelectColumns,
				),
				pattern,
			)
			if pErr == nil {
				for pRows.Next() {
					v, sErr := scanAssetRow(pRows)
					if sErr != nil {
						continue
					}
					if seen[v.AssetKey] || !canViewerSeeRow(v, viewer) {
						continue
					}
					if v.Extra != nil {
						if otherPID, _ := v.Extra["pixiv_artwork_id"].(string); otherPID == pid {
							items = append(items, v)
							seen[v.AssetKey] = true
						}
					}
				}
				pRows.Close()
			}
		}
	}

	if len(items) == 0 {
		items = []AssetView{anchor}
	}
	sort.SliceStable(items, func(i, j int) bool {
		pi, pj := pageSortOrder(items[i]), pageSortOrder(items[j])
		if pi != pj {
			return pi < pj
		}
		return items[i].AssetKey < items[j].AssetKey
	})

	keys := make([]string, len(items))
	for i := range items {
		keys[i] = items[i].AssetKey
	}
	if tagMap, tErr := s.loadTagsForAssets(ctx, keys); tErr == nil {
		for i := range items {
			items[i].DerivedTags = tags.SortTagNames(tagMap[items[i].AssetKey])
		}
	}
	return items, nil
}

// ---------- Permanent Purge ----------

func (s *Service) PurgeAsset(ctx context.Context, assetKey string) error {
	current, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return err
	}

	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	_, _ = tx.Exec(ctx, `DELETE FROM transcode_jobs WHERE asset_key=$1`, assetKey)
	_, _ = tx.Exec(ctx, `DELETE FROM entity_assets WHERE asset_key=$1`, assetKey)
	_, _ = tx.Exec(ctx, `DELETE FROM asset_tags WHERE asset_key=$1`, assetKey)
	if _, err := tx.Exec(ctx, `DELETE FROM assets WHERE asset_key=$1`, assetKey); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}

	_ = s.Store.DeleteAsset(current.AssetKey, current.MetadataGroupKey)

	// Check if any remaining asset still shares the same original_path (e.g. keep_both duplicate).
	var refCount int64
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM assets WHERE original_path=$1`, current.OriginalPath).Scan(&refCount)
	if refCount == 0 && strings.TrimSpace(current.OriginalPath) != "" {
		rel := current.OriginalPath
		if strings.HasPrefix(rel, "original/") {
			base := strings.TrimPrefix(rel, "original/")
			noExt := strings.TrimSuffix(base, filepath.Ext(base))
			if strings.HasSuffix(strings.ToLower(base), ".ugoira.zip") {
				noExt = base[:len(base)-len(".ugoira.zip")]
			}
			for _, subDir := range []string{"preview", "thumbs"} {
				for _, ext := range []string{".avif", ".webp", ".jpg"} {
					if cand, pErr := archive.SafeJoinUnder(s.Store.Root, subDir+"/"+noExt+ext); pErr == nil {
						_ = os.Remove(cand)
					}
				}
			}
		}
		if current.StorageStrategy != "" && current.StorageStrategy != "local" && s.Storage != nil {
			if backend, bErr := s.Storage.Backend(current.StorageStrategy); bErr == nil && backend.IsRemote() {
				_ = backend.Delete(ctx, rel)
			}
		}
		if localAbs, pErr := archive.SafeJoinUnder(s.Store.Root, rel); pErr == nil {
			_ = os.Remove(localAbs)
		}
	}
	return nil
}

// ---------- Bulk Asset Operations ----------

type BulkAssetRequest struct {
	AssetKeys  []string `json:"asset_keys"`
	Action     string   `json:"action"` // visibility | rating | add_tags | remove_tags | delete | restore
	Visibility string   `json:"visibility,omitempty"`
	AgeRating  string   `json:"age_rating,omitempty"`
	Tags       []string `json:"tags,omitempty"`
}

type BulkAssetResult struct {
	Action    string   `json:"action"`
	Processed int      `json:"processed"`
	Skipped   int      `json:"skipped"`
	Errors    []string `json:"errors,omitempty"`
}

func (s *Service) BulkUpdateAssets(ctx context.Context, req BulkAssetRequest, actor auth.User) (BulkAssetResult, error) {
	action := strings.ToLower(strings.TrimSpace(req.Action))
	switch action {
	case "visibility", "rating", "add_tags", "remove_tags", "delete", "restore":
	default:
		return BulkAssetResult{}, fmt.Errorf("unsupported bulk action: %q", req.Action)
	}
	if len(req.AssetKeys) == 0 {
		return BulkAssetResult{}, errors.New("asset_keys must not be empty")
	}
	if len(req.AssetKeys) > 200 {
		return BulkAssetResult{}, errors.New("at most 200 assets may be updated in a single batch")
	}

	res := BulkAssetResult{Action: action}
	seen := make(map[string]bool, len(req.AssetKeys))

	for _, rawKey := range req.AssetKeys {
		key := strings.TrimSpace(rawKey)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true

		switch action {
		case "visibility":
			v := strings.ToLower(strings.TrimSpace(req.Visibility))
			if v != "public" && v != "private" {
				return res, errors.New("visibility must be public or private")
			}
			if _, err := s.UpdateAsset(ctx, key, AssetPatch{Visibility: &v}); err != nil {
				res.Skipped++
				res.Errors = append(res.Errors, key+": "+err.Error())
			} else {
				res.Processed++
			}
		case "rating":
			r := archive.NormalizeAgeRating(req.AgeRating)
			if r == "" {
				return res, errors.New("age_rating must be safe, r18, or r18g")
			}
			if _, err := s.UpdateAsset(ctx, key, AssetPatch{AgeRating: &r}); err != nil {
				res.Skipped++
				res.Errors = append(res.Errors, key+": "+err.Error())
			} else {
				res.Processed++
			}
		case "add_tags", "remove_tags":
			asset, err := s.GetAsset(ctx, key)
			if err != nil {
				res.Skipped++
				res.Errors = append(res.Errors, key+": "+err.Error())
				continue
			}
			tagSet := make(map[string]bool, len(asset.CanonicalTags))
			for _, t := range asset.CanonicalTags {
				if clean := strings.TrimSpace(t); clean != "" {
					tagSet[clean] = true
				}
			}
			for _, rawTag := range req.Tags {
				t := strings.TrimSpace(rawTag)
				if t == "" {
					continue
				}
				resolved := s.Catalog.Resolve(t)
				if resolved == "" {
					if c, cErr := tags.CanonicalTagName(t); cErr == nil {
						resolved = c
					} else {
						resolved = t
					}
				}
				if action == "add_tags" {
					tagSet[resolved] = true
				} else {
					delete(tagSet, t)
					delete(tagSet, resolved)
				}
			}
			nextTags := make([]string, 0, len(tagSet))
			for t := range tagSet {
				nextTags = append(nextTags, t)
			}
			sort.Strings(nextTags)
			if _, err := s.UpdateAsset(ctx, key, AssetPatch{CanonicalTags: &nextTags}); err != nil {
				res.Skipped++
				res.Errors = append(res.Errors, key+": "+err.Error())
			} else {
				res.Processed++
			}
		case "delete":
			if _, err := s.SoftDeleteAsset(ctx, key, actor, "deleted"); err != nil {
				res.Skipped++
				res.Errors = append(res.Errors, key+": "+err.Error())
			} else {
				res.Processed++
			}
		case "restore":
			if _, err := s.RestoreAsset(ctx, key); err != nil {
				res.Skipped++
				res.Errors = append(res.Errors, key+": "+err.Error())
			} else {
				res.Processed++
			}
		}
	}
	return res, nil
}

// ---------- Sensitive Hidden Count ----------

type SensitiveCount struct {
	HiddenTotal int64 `json:"hidden_total"`
	HiddenR18   int64 `json:"hidden_r18"`
	HiddenR18G  int64 `json:"hidden_r18g"`
	HiddenAI    int64 `json:"hidden_ai"`
}

func (s *Service) SensitiveHiddenCount(ctx context.Context, f AssetFilter) (SensitiveCount, error) {
	hideR18 := f.Viewer == nil || !f.Viewer.Preferences.ShowR18
	hideR18G := f.Viewer == nil || !f.Viewer.Preferences.ShowR18G
	hideAI := (f.Viewer != nil && !f.Viewer.Preferences.ShowAI) || f.ExcludeAI
	if !hideR18 && !hideR18G && !hideAI {
		return SensitiveCount{}, nil
	}

	parsed := s.Catalog.ParseQuery(f.Query)
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}

	if f.OnlyDeleted {
		where = append(where, "a.deletion_status IS NOT NULL AND a.deletion_status <> ''")
	} else if !f.IncludeDeleted {
		where = append(where, "(a.deletion_status IS NULL OR a.deletion_status = '')")
	}

	// Keep visibility filter identical to SearchAssets, omitting only rating/AI suppression.
	if f.Viewer == nil {
		where = append(where, "a.visibility = 'public'")
	} else if !f.Viewer.HasPermission("admin") {
		p := arg(f.Viewer.ID)
		where = append(where, fmt.Sprintf("(a.visibility = 'public' OR a.uploader_user_id = %s)", p))
	}

	if src := strings.TrimSpace(f.Source); src != "" {
		where = append(where, "a.source = "+arg(strings.ToLower(src)))
	}
	appendMediaTypeFilter(&where, f.MediaType)
	if rating := archive.NormalizeAgeRating(f.Rating); rating != "" {
		where = append(where, "a.age_rating = "+arg(rating))
	}
	if artist := strings.TrimSpace(f.Artist); artist != "" {
		like := "%" + strings.ToLower(artist) + "%"
		p1 := arg(like)
		p2 := arg(strings.ToLower(artist))
		where = append(where, fmt.Sprintf("(LOWER(a.artist_name) LIKE %s OR LOWER(a.artist_id) = %s)", p1, p2))
	}
	if uploader := strings.TrimSpace(f.Uploader); uploader != "" {
		where = append(where, "LOWER(a.uploader_username) = "+arg(strings.ToLower(uploader)))
	}

	timeCol, _ := resolveOrderColumn(f.TimeField)
	if f.TimeField == "" {
		timeCol = "a.ingested_at"
	}
	if after := strings.TrimSpace(f.After); after != "" {
		where = append(where, fmt.Sprintf("%s >= %s", timeCol, arg(after)))
	}
	if before := strings.TrimSpace(f.Before); before != "" {
		where = append(where, fmt.Sprintf("%s <= %s", timeCol, arg(before)))
	}

	for _, reqTag := range parsed.Required {
		p := arg(reqTag)
		where = append(where, fmt.Sprintf("EXISTS (SELECT 1 FROM asset_tags at WHERE at.asset_key = a.asset_key AND at.tag_name = %s)", p))
	}
	for _, excTag := range parsed.Excluded {
		p := arg(excTag)
		where = append(where, fmt.Sprintf("NOT EXISTS (SELECT 1 FROM asset_tags at WHERE at.asset_key = a.asset_key AND at.tag_name = %s)", p))
	}
	if parsed.ExcludeHidden {
		where = append(where, "NOT EXISTS (SELECT 1 FROM asset_tags at WHERE at.asset_key = a.asset_key AND (at.tag_name = 'meta:hide' OR at.tag_name LIKE 'meta:hide_%' OR at.tag_name LIKE 'meta:hide-%'))")
	}
	for _, term := range parsed.FilenameRequired {
		like := "%" + strings.ToLower(term) + "%"
		p := arg(like)
		where = append(where, fmt.Sprintf("(LOWER(a.original_filename) LIKE %s OR LOWER(a.title) LIKE %s OR LOWER(a.artist_name) LIKE %s)", p, p, p))
	}
	for _, term := range parsed.FilenameExcluded {
		like := "%" + strings.ToLower(term) + "%"
		p := arg(like)
		where = append(where, fmt.Sprintf("(LOWER(a.original_filename) NOT LIKE %s AND LOWER(a.title) NOT LIKE %s)", p, p))
	}

	hiddenConds := []string{}
	r18Expr := "0=1"
	r18gExpr := "0=1"
	aiExpr := "0=1"
	if hideR18 {
		r18Expr = "a.age_rating = 'r18'"
		hiddenConds = append(hiddenConds, r18Expr)
	}
	if hideR18G {
		r18gExpr = "a.age_rating = 'r18g'"
		hiddenConds = append(hiddenConds, r18gExpr)
	}
	if hideAI {
		aiExpr = "a.is_ai_generated = 1"
		hiddenConds = append(hiddenConds, aiExpr)
	}

	q := fmt.Sprintf(
		`SELECT
			COALESCE(SUM(CASE WHEN (%s) THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN (%s) THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN (%s) THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN (%s) THEN 1 ELSE 0 END), 0)
		 FROM assets a WHERE %s`,
		strings.Join(hiddenConds, " OR "),
		r18Expr,
		r18gExpr,
		aiExpr,
		strings.Join(where, " AND "),
	)
	var out SensitiveCount
	if err := s.DB.QueryRow(ctx, q, args...).Scan(&out.HiddenTotal, &out.HiddenR18, &out.HiddenR18G, &out.HiddenAI); err != nil {
		return SensitiveCount{}, err
	}
	return out, nil
}

// ---------- Direct Image / Random Public Safe Picker ----------

func (s *Service) PickRandomPublicAsset(ctx context.Context, query, source, orientation string) (AssetView, error) {
	res, err := s.SearchAssets(ctx, AssetFilter{
		Query:     query,
		Source:    source,
		MediaType: "image",
		Limit:     200,
		Viewer:    nil, // enforces public & safe (no r18/r18g, non-deleted)
	})
	if err != nil {
		return AssetView{}, err
	}
	orient := strings.ToLower(strings.TrimSpace(orientation))
	candidates := make([]AssetView, 0, len(res.Items))
	for _, item := range res.Items {
		if item.SourceType == "video" || item.SourceType == "text" {
			continue
		}
		if orient != "" {
			if item.Width == nil || item.Height == nil || *item.Width <= 0 || *item.Height <= 0 {
				continue
			}
			w, h := *item.Width, *item.Height
			switch orient {
			case "landscape", "wide", "horizontal":
				if w <= h {
					continue
				}
			case "portrait", "tall", "vertical":
				if h <= w {
					continue
				}
			case "square":
				diff := w - h
				if diff < 0 {
					diff = -diff
				}
				if float64(diff)/float64(max(w, h)) > 0.12 {
					continue
				}
			}
		}
		candidates = append(candidates, item)
	}
	if len(candidates) == 0 {
		return AssetView{}, database.ErrNoRows
	}
	nBig, rErr := rand.Int(rand.Reader, big.NewInt(int64(len(candidates))))
	idx := 0
	if rErr == nil {
		idx = int(nBig.Int64())
	} else {
		idx = int(time.Now().UnixNano() % int64(len(candidates)))
	}
	return candidates[idx], nil
}

// ---------- Likes ----------

type LikeSummary struct {
	Count int64 `json:"count"`
	Liked bool  `json:"liked"`
}

func (s *Service) GetAssetLikes(ctx context.Context, assetKey, viewerUserID string) (LikeSummary, error) {
	var out LikeSummary
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM asset_likes WHERE asset_key=$1`, assetKey).Scan(&out.Count); err != nil {
		return out, err
	}
	if strings.TrimSpace(viewerUserID) != "" {
		var exists int
		if err := s.DB.QueryRow(ctx, `SELECT 1 FROM asset_likes WHERE asset_key=$1 AND user_id=$2`, assetKey, viewerUserID).Scan(&exists); err == nil && exists == 1 {
			out.Liked = true
		}
	}
	return out, nil
}

func (s *Service) SetAssetLike(ctx context.Context, assetKey, userID string, liked bool) (LikeSummary, error) {
	if _, err := s.GetAsset(ctx, assetKey); err != nil {
		return LikeSummary{}, err
	}
	if liked {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := s.DB.Exec(ctx,
			`INSERT INTO asset_likes(asset_key, user_id, created_at) VALUES($1, $2, $3) ON CONFLICT DO NOTHING`,
			assetKey, userID, now,
		)
		if err != nil {
			return LikeSummary{}, err
		}
	} else {
		_, err := s.DB.Exec(ctx, `DELETE FROM asset_likes WHERE asset_key=$1 AND user_id=$2`, assetKey, userID)
		if err != nil {
			return LikeSummary{}, err
		}
	}
	return s.GetAssetLikes(ctx, assetKey, userID)
}

// ---------- Comments ----------

type AssetComment struct {
	ID          string    `json:"id"`
	AssetKey    string    `json:"asset_key"`
	UserID      string    `json:"user_id"`
	Username    string    `json:"username"`
	DisplayName string    `json:"display_name"`
	AvatarURL   string    `json:"avatar_url,omitempty"`
	Content     string    `json:"content"`
	CreatedAt   time.Time `json:"created_at"`
}

func (s *Service) ListComments(ctx context.Context, assetKey string) ([]AssetComment, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT c.id, c.asset_key, COALESCE(c.user_id, ''), c.username,
		        COALESCE(u.display_name, c.username), COALESCE(p.avatar_path, ''),
		        c.content, c.created_at
		 FROM asset_comments c
		 LEFT JOIN users u ON u.id = c.user_id
		 LEFT JOIN user_profiles p ON p.user_id = c.user_id
		 WHERE c.asset_key = $1
		 ORDER BY c.created_at ASC`,
		assetKey,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []AssetComment{}
	for rows.Next() {
		var item AssetComment
		var avatarPath, createdRaw string
		if err := rows.Scan(
			&item.ID, &item.AssetKey, &item.UserID, &item.Username,
			&item.DisplayName, &avatarPath, &item.Content, &createdRaw,
		); err != nil {
			return nil, err
		}
		if strings.TrimSpace(avatarPath) != "" && item.UserID != "" {
			item.AvatarURL = "/api/v1/users/" + url.PathEscape(item.UserID) + "/avatar"
		}
		if t := parseNullableTime(createdRaw); t != nil {
			item.CreatedAt = *t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) AddComment(ctx context.Context, assetKey string, user auth.User, content string) (AssetComment, error) {
	asset, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return AssetComment{}, err
	}
	clean := strings.TrimSpace(content)
	if clean == "" {
		return AssetComment{}, errors.New("comment content cannot be empty")
	}
	if len([]rune(clean)) > 2000 {
		return AssetComment{}, errors.New("comment content is too long (max 2000 chars)")
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return AssetComment{}, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx,
		`INSERT INTO asset_comments(id, asset_key, user_id, username, content, created_at, updated_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7)`,
		id, assetKey, user.ID, user.Username, clean, nowStr, nowStr,
	)
	if err != nil {
		return AssetComment{}, err
	}

	// Notify uploader in-app when someone else comments on their artwork.
	if asset.UploaderUserID != "" && asset.UploaderUserID != user.ID {
		preview := clean
		if runes := []rune(preview); len(runes) > 80 {
			preview = string(runes[:80]) + "…"
		}
		actorName := user.DisplayName
		if actorName == "" {
			actorName = user.Username
		}
		title := fmt.Sprintf("%s 评论了你的作品", actorName)
		_ = s.PushNotification(ctx, asset.UploaderUserID, "comment", title, preview, "/asset/"+url.PathEscape(assetKey))
	}

	displayName := user.DisplayName
	if displayName == "" {
		displayName = user.Username
	}
	return AssetComment{
		ID:          id,
		AssetKey:    assetKey,
		UserID:      user.ID,
		Username:    user.Username,
		DisplayName: displayName,
		AvatarURL:   user.AvatarURL,
		Content:     clean,
		CreatedAt:   now,
	}, nil
}

func (s *Service) DeleteComment(ctx context.Context, assetKey, commentID string, actor auth.User) error {
	var ownerID string
	err := s.DB.QueryRow(ctx,
		`SELECT COALESCE(user_id, '') FROM asset_comments WHERE id=$1 AND asset_key=$2`,
		commentID, assetKey,
	).Scan(&ownerID)
	if err != nil {
		return err
	}
	if ownerID != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	_, err = s.DB.Exec(ctx, `DELETE FROM asset_comments WHERE id=$1`, commentID)
	return err
}

// ---------- Share Links ----------

type ShareLinkItem struct {
	ID          string     `json:"id"`
	TokenPrefix string     `json:"token_prefix"`
	AssetKey    string     `json:"asset_key"`
	CreatedBy   string     `json:"created_by,omitempty"`
	HasPassword bool       `json:"has_password"`
	MaxUses     int        `json:"max_uses"`
	AccessCount int        `json:"access_count"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
}

type ShareLinkResolved struct {
	Link  ShareLinkItem `json:"link"`
	Asset AssetView     `json:"asset"`
}

func (s *Service) CreateShareLink(ctx context.Context, box *appcrypto.Box, assetKey, creatorID, password string, expireDays, maxUses int) (string, ShareLinkItem, error) {
	if _, err := s.GetAsset(ctx, assetKey); err != nil {
		return "", ShareLinkItem{}, err
	}
	rawRand, err := appcrypto.RandomToken(20)
	if err != nil {
		return "", ShareLinkItem{}, err
	}
	token := ShareTokenPrefix + rawRand
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return "", ShareLinkItem{}, err
	}
	prefix := token
	if len(prefix) > 14 {
		prefix = prefix[:14]
	}

	var pwHash string
	if pw := strings.TrimSpace(password); pw != "" {
		pwHash, err = auth.HashPassword(pw)
		if err != nil {
			return "", ShareLinkItem{}, err
		}
	}
	if maxUses < 0 {
		maxUses = 0
	}
	now := time.Now().UTC()
	var exp *time.Time
	if expireDays > 0 {
		t := now.AddDate(0, 0, expireDays)
		exp = &t
	}
	tokenHash := box.Digest([]byte(token))
	_, err = s.DB.Exec(ctx,
		`INSERT INTO share_links(id, token_hash, token_prefix, asset_key, created_by, password_hash, max_uses, access_count, expires_at, created_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7, 0, $8, $9)`,
		id, tokenHash, prefix, assetKey, nullableString(creatorID), pwHash, maxUses, formatNullableTime(exp), now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return "", ShareLinkItem{}, err
	}
	return token, ShareLinkItem{
		ID:          id,
		TokenPrefix: prefix,
		AssetKey:    assetKey,
		CreatedBy:   creatorID,
		HasPassword: pwHash != "",
		MaxUses:     maxUses,
		AccessCount: 0,
		ExpiresAt:   exp,
		CreatedAt:   now,
	}, nil
}

func (s *Service) ListShareLinks(ctx context.Context, assetKey string) ([]ShareLinkItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, token_prefix, asset_key, COALESCE(created_by, ''), password_hash, max_uses, access_count, expires_at, revoked_at, created_at
		 FROM share_links WHERE asset_key=$1 ORDER BY created_at DESC`,
		assetKey,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ShareLinkItem{}
	for rows.Next() {
		var item ShareLinkItem
		var pwHash string
		var expRaw, revRaw, creRaw sql.NullString
		if err := rows.Scan(
			&item.ID, &item.TokenPrefix, &item.AssetKey, &item.CreatedBy, &pwHash,
			&item.MaxUses, &item.AccessCount, &expRaw, &revRaw, &creRaw,
		); err != nil {
			return nil, err
		}
		item.HasPassword = pwHash != ""
		item.ExpiresAt = parseNullableTime(expRaw.String)
		item.RevokedAt = parseNullableTime(revRaw.String)
		if t := parseNullableTime(creRaw.String); t != nil {
			item.CreatedAt = *t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) RevokeShareLink(ctx context.Context, id string, actor auth.User) error {
	var createdBy string
	err := s.DB.QueryRow(ctx, `SELECT COALESCE(created_by, '') FROM share_links WHERE id=$1`, id).Scan(&createdBy)
	if err != nil {
		return err
	}
	if createdBy != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx, `UPDATE share_links SET revoked_at=$1 WHERE id=$2`, now, id)
	return err
}

func (s *Service) ResolveShareLink(ctx context.Context, box *appcrypto.Box, token, password string, incrementCount bool) (ShareLinkResolved, error) {
	if strings.TrimSpace(token) == "" {
		return ShareLinkResolved{}, ErrShareInvalid
	}
	tokenHash := box.Digest([]byte(strings.TrimSpace(token)))
	var item ShareLinkItem
	var pwHash string
	var expRaw, revRaw, creRaw sql.NullString
	err := s.DB.QueryRow(ctx,
		`SELECT id, token_prefix, asset_key, COALESCE(created_by, ''), password_hash, max_uses, access_count, expires_at, revoked_at, created_at
		 FROM share_links WHERE token_hash=$1`,
		tokenHash,
	).Scan(
		&item.ID, &item.TokenPrefix, &item.AssetKey, &item.CreatedBy, &pwHash,
		&item.MaxUses, &item.AccessCount, &expRaw, &revRaw, &creRaw,
	)
	if err != nil {
		return ShareLinkResolved{}, ErrShareInvalid
	}
	item.HasPassword = pwHash != ""
	item.ExpiresAt = parseNullableTime(expRaw.String)
	item.RevokedAt = parseNullableTime(revRaw.String)
	if t := parseNullableTime(creRaw.String); t != nil {
		item.CreatedAt = *t
	}
	if item.RevokedAt != nil {
		return ShareLinkResolved{}, ErrShareInvalid
	}
	if item.ExpiresAt != nil && time.Now().UTC().After(*item.ExpiresAt) {
		return ShareLinkResolved{}, ErrShareInvalid
	}
	if item.MaxUses > 0 {
		if incrementCount && item.AccessCount >= item.MaxUses {
			return ShareLinkResolved{}, ErrShareInvalid
		}
		if !incrementCount && item.AccessCount > item.MaxUses {
			return ShareLinkResolved{}, ErrShareInvalid
		}
	}
	if pwHash != "" {
		if strings.TrimSpace(password) == "" {
			return ShareLinkResolved{}, ErrSharePasswordRequired
		}
		if !auth.VerifyPassword(pwHash, strings.TrimSpace(password)) {
			return ShareLinkResolved{}, ErrShareWrongPassword
		}
	}

	asset, err := s.GetAsset(ctx, item.AssetKey)
	if err != nil || asset.DeletionStatus != "" {
		return ShareLinkResolved{}, ErrShareInvalid
	}
	if incrementCount {
		_, _ = s.DB.Exec(ctx, `UPDATE share_links SET access_count = access_count + 1 WHERE id=$1`, item.ID)
		item.AccessCount++
	}
	return ShareLinkResolved{Link: item, Asset: asset}, nil
}

// ---------- Short Links ----------

type ShortLinkItem struct {
	ID          string     `json:"id"`
	Slug        string     `json:"slug"`
	AssetKey    string     `json:"asset_key"`
	CreatedBy   string     `json:"created_by,omitempty"`
	AccessCount int        `json:"access_count"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
}

func randomSlug(length int) (string, error) {
	const alphabet = "23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ"
	out := make([]byte, length)
	maxIdx := big.NewInt(int64(len(alphabet)))
	for i := range out {
		n, err := rand.Int(rand.Reader, maxIdx)
		if err != nil {
			return "", err
		}
		out[i] = alphabet[n.Int64()]
	}
	return string(out), nil
}

func (s *Service) CreateShortLink(ctx context.Context, assetKey, creatorID, customSlug string, expireDays int) (ShortLinkItem, error) {
	if _, err := s.GetAsset(ctx, assetKey); err != nil {
		return ShortLinkItem{}, err
	}
	slug := strings.TrimSpace(customSlug)
	if slug == "" {
		var err error
		slug, err = randomSlug(7)
		if err != nil {
			return ShortLinkItem{}, err
		}
	} else if !slugPattern.MatchString(slug) {
		return ShortLinkItem{}, errors.New("slug must be 2-64 characters of A-Z, a-z, 0-9, -, or _")
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return ShortLinkItem{}, err
	}
	now := time.Now().UTC()
	var exp *time.Time
	if expireDays > 0 {
		t := now.AddDate(0, 0, expireDays)
		exp = &t
	}
	_, err = s.DB.Exec(ctx,
		`INSERT INTO short_links(id, slug, asset_key, created_by, access_count, expires_at, created_at)
		 VALUES($1, $2, $3, $4, 0, $5, $6)`,
		id, slug, assetKey, nullableString(creatorID), formatNullableTime(exp), now.Format(time.RFC3339Nano),
	)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return ShortLinkItem{}, errors.New("short link slug already exists")
		}
		return ShortLinkItem{}, err
	}
	return ShortLinkItem{
		ID:          id,
		Slug:        slug,
		AssetKey:    assetKey,
		CreatedBy:   creatorID,
		AccessCount: 0,
		ExpiresAt:   exp,
		CreatedAt:   now,
	}, nil
}

func (s *Service) ListShortLinks(ctx context.Context, assetKey string) ([]ShortLinkItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, slug, asset_key, COALESCE(created_by, ''), access_count, expires_at, revoked_at, created_at
		 FROM short_links WHERE asset_key=$1 ORDER BY created_at DESC`,
		assetKey,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ShortLinkItem{}
	for rows.Next() {
		var item ShortLinkItem
		var expRaw, revRaw, creRaw sql.NullString
		if err := rows.Scan(
			&item.ID, &item.Slug, &item.AssetKey, &item.CreatedBy,
			&item.AccessCount, &expRaw, &revRaw, &creRaw,
		); err != nil {
			return nil, err
		}
		item.ExpiresAt = parseNullableTime(expRaw.String)
		item.RevokedAt = parseNullableTime(revRaw.String)
		if t := parseNullableTime(creRaw.String); t != nil {
			item.CreatedAt = *t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) RevokeShortLink(ctx context.Context, id string, actor auth.User) error {
	var createdBy string
	err := s.DB.QueryRow(ctx, `SELECT COALESCE(created_by, '') FROM short_links WHERE id=$1`, id).Scan(&createdBy)
	if err != nil {
		return err
	}
	if createdBy != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx, `UPDATE short_links SET revoked_at=$1 WHERE id=$2`, now, id)
	return err
}

func (s *Service) ResolveShortLink(ctx context.Context, slug string) (ShortLinkItem, error) {
	var item ShortLinkItem
	var expRaw, revRaw, creRaw sql.NullString
	err := s.DB.QueryRow(ctx,
		`SELECT id, slug, asset_key, COALESCE(created_by, ''), access_count, expires_at, revoked_at, created_at
		 FROM short_links WHERE slug=$1`,
		strings.TrimSpace(slug),
	).Scan(
		&item.ID, &item.Slug, &item.AssetKey, &item.CreatedBy,
		&item.AccessCount, &expRaw, &revRaw, &creRaw,
	)
	if err != nil {
		return ShortLinkItem{}, ErrShortLinkInvalid
	}
	item.ExpiresAt = parseNullableTime(expRaw.String)
	item.RevokedAt = parseNullableTime(revRaw.String)
	if t := parseNullableTime(creRaw.String); t != nil {
		item.CreatedAt = *t
	}
	if item.RevokedAt != nil {
		return ShortLinkItem{}, ErrShortLinkInvalid
	}
	if item.ExpiresAt != nil && time.Now().UTC().After(*item.ExpiresAt) {
		return ShortLinkItem{}, ErrShortLinkInvalid
	}
	_, _ = s.DB.Exec(ctx, `UPDATE short_links SET access_count = access_count + 1 WHERE id=$1`, item.ID)
	item.AccessCount++
	return item, nil
}

// ---------- In-App Notifications ----------

type NotificationItem struct {
	ID        string     `json:"id"`
	UserID    string     `json:"user_id"`
	Kind      string     `json:"kind"`
	Title     string     `json:"title"`
	Body      string     `json:"body"`
	Link      string     `json:"link"`
	ReadAt    *time.Time `json:"read_at,omitempty"`
	CreatedAt time.Time  `json:"created_at"`
}

func (s *Service) PushNotification(ctx context.Context, userID, kind, title, body, link string) error {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(title) == "" {
		return nil
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return err
	}
	if strings.TrimSpace(kind) == "" {
		kind = "info"
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx,
		`INSERT INTO notifications(id, user_id, kind, title, body, link, created_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7)`,
		id, userID, kind, strings.TrimSpace(title), strings.TrimSpace(body), strings.TrimSpace(link), now,
	)
	return err
}

func (s *Service) ListNotifications(ctx context.Context, userID string, limit int) ([]NotificationItem, int64, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	var unread int64
	_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id=$1 AND read_at IS NULL`, userID).Scan(&unread)

	rows, err := s.DB.Query(ctx,
		`SELECT id, user_id, kind, title, body, link, read_at, created_at
		 FROM notifications WHERE user_id=$1
		 ORDER BY created_at DESC LIMIT $2`,
		userID, limit,
	)
	if err != nil {
		return nil, unread, err
	}
	defer rows.Close()

	out := []NotificationItem{}
	for rows.Next() {
		var item NotificationItem
		var readRaw, creRaw sql.NullString
		if err := rows.Scan(
			&item.ID, &item.UserID, &item.Kind, &item.Title, &item.Body, &item.Link, &readRaw, &creRaw,
		); err != nil {
			return nil, unread, err
		}
		item.ReadAt = parseNullableTime(readRaw.String)
		if t := parseNullableTime(creRaw.String); t != nil {
			item.CreatedAt = *t
		}
		out = append(out, item)
	}
	return out, unread, rows.Err()
}

func (s *Service) MarkNotificationsRead(ctx context.Context, userID, notificationID string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if strings.TrimSpace(notificationID) == "" {
		_, err := s.DB.Exec(ctx, `UPDATE notifications SET read_at=$1 WHERE user_id=$2 AND read_at IS NULL`, now, userID)
		return err
	}
	_, err := s.DB.Exec(ctx, `UPDATE notifications SET read_at=$1 WHERE user_id=$2 AND id=$3`, now, userID, notificationID)
	return err
}

// ---------- Tag Catalog Export ----------

func (s *Service) ExportTagsCSV(ctx context.Context) ([]byte, error) {
	counts := map[string]int64{}
	rows, err := s.DB.Query(ctx,
		`SELECT at.tag_name, COUNT(*)
		 FROM asset_tags at
		 JOIN assets a ON a.asset_key = at.asset_key
		 WHERE a.deletion_status IS NULL OR a.deletion_status = ''
		 GROUP BY at.tag_name`,
	)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var name string
			var cnt int64
			if rows.Scan(&name, &cnt) == nil {
				counts[name] = cnt
			}
		}
	}

	var buf bytes.Buffer
	// Write UTF-8 BOM for spreadsheet compatibility with CJK labels.
	buf.Write([]byte{0xEF, 0xBB, 0xBF})
	w := csv.NewWriter(&buf)
	_ = w.Write([]string{"name", "category", "count", "aliases", "implications", "suggestions", "labels_json", "description"})
	for _, t := range s.Catalog.ListTags("") {
		labelsRaw, _ := json.Marshal(t.Labels)
		_ = w.Write([]string{
			t.Name,
			t.Category,
			strconv.FormatInt(counts[t.Name], 10),
			strings.Join(t.Aliases, "|"),
			strings.Join(t.Implications, "|"),
			strings.Join(t.Suggestions, "|"),
			string(labelsRaw),
			t.Description,
		})
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
