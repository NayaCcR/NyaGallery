package gallery

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/exif"
	"github.com/nayaccr/nyagallery/internal/media"
	"github.com/nayaccr/nyagallery/internal/tags"
)

type AssetView struct {
	archive.AssetMetadata
	DerivedTags      []string              `json:"derived_tags"`
	OriginalAPI      string                `json:"original_api_url"`
	PreviewAPI       string                `json:"preview_api_url"`
	ThumbAPI         string                `json:"thumb_api_url"`
	DescriptionInfo  *AssetDescriptionInfo `json:"description_info,omitempty"`
	DuplicateSkipped bool                  `json:"duplicate_skipped,omitempty"`
}

func enrichAssetURLs(v *AssetView) {
	v.OriginalAPI = fmt.Sprintf("/api/v1/assets/%s/file?variant=original", v.AssetKey)
	v.PreviewAPI = fmt.Sprintf("/api/v1/assets/%s/file?variant=preview", v.AssetKey)
	v.ThumbAPI = fmt.Sprintf("/api/v1/assets/%s/file?variant=thumb", v.AssetKey)
}

func (s *Service) computeAllTags(meta archive.AssetMetadata) []string {
	var w, h int
	if meta.Width != nil {
		w = *meta.Width
	}
	if meta.Height != nil {
		h = *meta.Height
	}
	isAI := meta.IsAIGenerated != nil && *meta.IsAIGenerated
	isAnim := meta.IsAnimated != nil && *meta.IsAnimated
	return s.Catalog.CanonicalizeTags(tags.CanonicalizeInput{
		SourceTags:       meta.SourceTags,
		SourceTagDetails: meta.SourceTagDetails,
		CanonicalTags:    meta.CanonicalTags,
		Source:           meta.Source,
		ArtistName:       meta.ArtistName,
		UploaderUsername: meta.UploaderUsername,
		Width:            w,
		Height:           h,
		ArtworkDate:      meta.ArtworkDate,
		SourceType:       meta.SourceType,
		AgeRating:        meta.AgeRating,
		IsAIGenerated:    isAI,
		IsAnimated:       isAnim,
		MimeType:         meta.MimeType,
	})
}

func (s *Service) indexAssetTx(ctx context.Context, q database.Queryer, meta archive.AssetMetadata) error {
	meta.Normalize()
	allTags := s.computeAllTags(meta)

	srcTagsJSON, _ := json.Marshal(meta.SourceTags)
	srcDetailsJSON, _ := json.Marshal(meta.SourceTagDetails)
	canonTagsJSON, _ := json.Marshal(meta.CanonicalTags)
	extra := meta.Extra
	if extra == nil {
		extra = map[string]any{}
	}
	extraJSON, _ := json.Marshal(extra)
	now := time.Now().UTC().Format(time.RFC3339Nano)

	_, err := q.Exec(ctx,
		`INSERT INTO assets (
			asset_key, source, source_id, page_index, title, artist_id, artist_name,
			original_url, original_filename, original_path, metadata_group_key, storage_strategy,
			file_sha256, file_size, mime_type, width, height,
			source_type, age_rating, is_ai_generated, is_animated,
			source_tags_json, source_tag_details_json, canonical_tags_json,
			artwork_date, source_updated_date,
			published_at, source_updated_at, captured_at, uploaded_at, scraped_at, ingested_at,
			uploader_user_id, uploader_username, visibility,
			deletion_status, deleted_at, deleted_by_user_id, deleted_by_username,
			extra_json, created_at, updated_at
		) VALUES (
			$1,$2,$3,$4,$5,$6,$7,
			$8,$9,$10,$11,$12,
			$13,$14,$15,$16,$17,
			$18,$19,$20,$21,
			$22,$23,$24,
			$25,$26,
			$27,$28,$29,$30,$31,$32,
			$33,$34,$35,
			$36,$37,$38,$39,
			$40,$41,$42
		)
		ON CONFLICT(asset_key) DO UPDATE SET
			source=EXCLUDED.source, source_id=EXCLUDED.source_id, page_index=EXCLUDED.page_index,
			title=EXCLUDED.title, artist_id=EXCLUDED.artist_id, artist_name=EXCLUDED.artist_name,
			original_url=EXCLUDED.original_url, original_filename=EXCLUDED.original_filename,
			original_path=EXCLUDED.original_path, metadata_group_key=EXCLUDED.metadata_group_key,
			storage_strategy=EXCLUDED.storage_strategy, file_sha256=EXCLUDED.file_sha256,
			file_size=EXCLUDED.file_size, mime_type=EXCLUDED.mime_type, width=EXCLUDED.width, height=EXCLUDED.height,
			source_type=EXCLUDED.source_type, age_rating=EXCLUDED.age_rating,
			is_ai_generated=EXCLUDED.is_ai_generated, is_animated=EXCLUDED.is_animated,
			source_tags_json=EXCLUDED.source_tags_json, source_tag_details_json=EXCLUDED.source_tag_details_json,
			canonical_tags_json=EXCLUDED.canonical_tags_json,
			artwork_date=EXCLUDED.artwork_date, source_updated_date=EXCLUDED.source_updated_date,
			published_at=EXCLUDED.published_at, source_updated_at=EXCLUDED.source_updated_at,
			captured_at=EXCLUDED.captured_at, uploaded_at=EXCLUDED.uploaded_at,
			scraped_at=EXCLUDED.scraped_at, ingested_at=EXCLUDED.ingested_at,
			uploader_user_id=EXCLUDED.uploader_user_id, uploader_username=EXCLUDED.uploader_username,
			visibility=EXCLUDED.visibility, deletion_status=EXCLUDED.deletion_status,
			deleted_at=EXCLUDED.deleted_at, deleted_by_user_id=EXCLUDED.deleted_by_user_id,
			deleted_by_username=EXCLUDED.deleted_by_username, extra_json=EXCLUDED.extra_json,
			updated_at=EXCLUDED.updated_at`,
		meta.AssetKey, meta.Source, meta.SourceID, intPtrToAny(meta.PageIndex), meta.Title, meta.ArtistID, meta.ArtistName,
		meta.OriginalURL, meta.OriginalFilename, meta.OriginalPath, meta.MetadataGroupKey, meta.StorageStrategy,
		meta.FileSHA256, meta.FileSize, meta.MimeType, intPtrToAny(meta.Width), intPtrToAny(meta.Height),
		nullableString(meta.SourceType), nullableString(meta.AgeRating), boolPtrToAny(meta.IsAIGenerated), boolPtrToAny(meta.IsAnimated),
		string(srcTagsJSON), string(srcDetailsJSON), string(canonTagsJSON),
		nullableString(meta.ArtworkDate), nullableString(meta.SourceUpdatedDate),
		formatNullableTime(meta.PublishedAt), formatNullableTime(meta.SourceUpdatedAt),
		formatNullableTime(meta.CapturedAt), formatNullableTime(meta.UploadedAt),
		formatNullableTime(meta.ScrapedAt), meta.IngestedAt.UTC().Format(time.RFC3339Nano),
		nullableString(meta.UploaderUserID), nullableString(meta.UploaderUsername), meta.Visibility,
		nullableString(meta.DeletionStatus), formatNullableTime(meta.DeletedAt),
		nullableString(meta.DeletedByUserID), nullableString(meta.DeletedByUsername),
		string(extraJSON), now, now,
	)
	if err != nil {
		return err
	}

	if _, err := q.Exec(ctx, `DELETE FROM asset_tags WHERE asset_key=$1`, meta.AssetKey); err != nil {
		return err
	}
	explicit := make(map[string]bool, len(meta.CanonicalTags))
	for _, ct := range meta.CanonicalTags {
		if r := s.Catalog.Resolve(ct); r != "" {
			explicit[r] = true
		} else if c, err := tags.CanonicalTagName(ct); err == nil {
			explicit[c] = true
		}
	}
	for _, tagName := range allTags {
		derived := 1
		if explicit[tagName] {
			derived = 0
		}
		if _, err := q.Exec(ctx,
			`INSERT INTO asset_tags(asset_key, tag_name, is_derived) VALUES($1, $2, $3) ON CONFLICT DO NOTHING`,
			meta.AssetKey, tagName, derived,
		); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) UpsertAsset(ctx context.Context, meta archive.AssetMetadata, prevGroupKey string) (AssetView, error) {
	meta.Normalize()
	if err := s.Store.UpsertAsset(meta, prevGroupKey); err != nil {
		return AssetView{}, err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return AssetView{}, err
	}
	defer tx.Rollback(ctx)
	if err := s.indexAssetTx(ctx, tx, meta); err != nil {
		return AssetView{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return AssetView{}, err
	}
	_ = s.Catalog.Save(s.Store.TagsPath())
	return s.GetAsset(ctx, meta.AssetKey)
}

type UploadInput struct {
	Reader           io.Reader
	Filename         string
	Title            string
	ArtistID         string
	ArtistName       string
	AgeRating        string
	Visibility       string
	IsAIGenerated    *bool
	CanonicalTags    []string
	SourceTags       []string
	UploaderUserID   string
	UploaderUsername string
	StorageStrategy  string
	DuplicatePolicy  string // "skip" | "overwrite" | "keep_both"
	FallbackTime     *time.Time
	OriginalURL      string
	SourceOverride   string
	SkipTranscode    bool
}

func (s *Service) FindAssetKeyBySHA256(ctx context.Context, sha256Hex string) (string, bool) {
	var key string
	err := s.DB.QueryRow(ctx,
		`SELECT asset_key FROM assets WHERE file_sha256=$1 AND (deletion_status IS NULL OR deletion_status='') ORDER BY ingested_at ASC LIMIT 1`,
		sha256Hex,
	).Scan(&key)
	return key, err == nil && key != ""
}

func (s *Service) IngestLocalUpload(ctx context.Context, in UploadInput) (AssetView, error) {
	if in.Filename == "" {
		in.Filename = "upload.png"
	}
	sourceName := strings.ToLower(strings.TrimSpace(in.SourceOverride))
	if sourceName == "" {
		sourceName = "upload"
	}
	baseStem := strings.TrimSuffix(filepath.Base(in.Filename), filepath.Ext(in.Filename))
	creator := archive.CreatorDirSegment(in.ArtistID, in.ArtistName, in.UploaderUsername)
	stored, err := s.Store.SaveOriginal(in.Reader, sourceName, creator, baseStem, in.Filename)
	if err != nil {
		return AssetView{}, err
	}

	dupPolicy := strings.ToLower(strings.TrimSpace(in.DuplicatePolicy))
	if dupPolicy == "" {
		dupPolicy = "skip"
	}
	var duplicateOf string
	if existingKey, found := s.FindAssetKeyBySHA256(ctx, stored.SHA256); found {
		switch dupPolicy {
		case "skip":
			existing, err := s.GetAsset(ctx, existingKey)
			if err == nil {
				existing.DuplicateSkipped = true
				return existing, nil
			}
		case "overwrite":
			patch := AssetPatch{}
			if strings.TrimSpace(in.Title) != "" {
				t := strings.TrimSpace(in.Title)
				patch.Title = &t
			}
			if strings.TrimSpace(in.ArtistID) != "" {
				a := strings.TrimSpace(in.ArtistID)
				patch.ArtistID = &a
			}
			if strings.TrimSpace(in.ArtistName) != "" {
				a := strings.TrimSpace(in.ArtistName)
				patch.ArtistName = &a
			}
			if strings.TrimSpace(in.AgeRating) != "" {
				r := strings.TrimSpace(in.AgeRating)
				patch.AgeRating = &r
			}
			if strings.TrimSpace(in.Visibility) != "" {
				v := strings.TrimSpace(in.Visibility)
				patch.Visibility = &v
			}
			if in.IsAIGenerated != nil {
				patch.IsAIGenerated = in.IsAIGenerated
			}
			if len(in.CanonicalTags) > 0 {
				tagsCopy := append([]string(nil), in.CanonicalTags...)
				patch.CanonicalTags = &tagsCopy
			}
			if len(in.SourceTags) > 0 {
				stCopy := append([]string(nil), in.SourceTags...)
				patch.SourceTags = &stCopy
			}
			return s.UpdateAsset(ctx, existingKey, patch)
		case "keep_both":
			duplicateOf = existingKey
		}
	}

	localAbs, err := archive.SafeJoinUnder(s.Store.Root, stored.RelPath)
	if err != nil {
		return AssetView{}, err
	}

	isText := archive.IsTextFile(in.Filename, stored.MimeType)

	// Extract EXIF (camera, GPS, captured_at) and SD / NovelAI / ComfyUI generation prompt in pure Go.
	var exifRes exif.Result
	if !isText {
		tz := s.MediaCfg.ExifTimezone
		if tz == "" {
			tz = "UTC"
		}
		exifRes = exif.ExtractFile(localAbs, tz)
	}

	now := time.Now().UTC()
	sourceID := stored.SHA256[:16]
	if duplicateOf != "" {
		if suffix, rErr := appcrypto.RandomToken(4); rErr == nil {
			sourceID = sourceID + "_" + archive.SafeKeyPart(suffix)
		}
	}

	title := strings.TrimSpace(in.Title)
	var artworkDate string
	var publishedAt *time.Time
	extra := map[string]any{}
	if !isText {
		exifRes.MergeIntoExtra(extra)
	} else if tStats, tErr := analyzeTextFile(localAbs, in.Filename, stored.MimeType); tErr == nil {
		applyTextExtra(extra, tStats)
	}
	if duplicateOf != "" {
		extra["duplicate_of"] = duplicateOf
	}

	capturedAt := exifRes.CapturedAt
	if capturedAt == nil && in.FallbackTime != nil && !in.FallbackTime.IsZero() {
		ft := in.FallbackTime.UTC()
		capturedAt = &ft
		extra["captured_at"] = ft.Format(time.RFC3339Nano)
		extra["captured_at_source"] = "file_mtime"
	}

	if parsed := archive.ParsePixivFilename(in.Filename); parsed != nil {
		if title == "" && parsed.Title != "" {
			title = parsed.Title
		}
		if parsed.ArtworkDate != "" {
			artworkDate = parsed.ArtworkDate
			publishedAt = parseNullableTime(parsed.ArtworkDate)
			extra["filename_date"] = parsed.ArtworkDate
		}
		extra["pixiv_artwork_id"] = parsed.PixivID
		if parsed.PageIndex != nil {
			extra["pixiv_page_index"] = *parsed.PageIndex
		}
	}
	if title == "" {
		title = baseStem
	}

	isVideo := !isText && media.IsVideoFile(in.Filename, stored.MimeType)
	isUgoira := !isText && strings.HasSuffix(strings.ToLower(in.Filename), ".ugoira.zip")

	var wPtr, hPtr *int
	if stored.Width > 0 {
		w := stored.Width
		wPtr = &w
	}
	if stored.Height > 0 {
		h := stored.Height
		hPtr = &h
	}
	if isVideo && s.Media != nil && s.Media.Status().Available {
		if vInfo, vErr := media.ProbeVideoInfo(ctx, s.Media.Status().Path, localAbs); vErr == nil {
			if vInfo.Width > 0 && vInfo.Height > 0 {
				w, h := vInfo.Width, vInfo.Height
				wPtr, hPtr = &w, &h
			}
			if vInfo.DurationSec > 0 {
				extra["duration_seconds"] = vInfo.DurationSec
			}
			if vInfo.Codec != "" {
				extra["video_codec"] = vInfo.Codec
			}
		}
	}

	isAI := in.IsAIGenerated
	if isAI == nil && exifRes.AIGeneration != nil {
		b := true
		isAI = &b
	}

	isAnim := !isText && (stored.MimeType == "image/gif" || stored.MimeType == "image/apng" || isUgoira || isVideo)
	var animPtr *bool
	if isAnim {
		animPtr = &isAnim
	}

	sourceType := "illustration"
	if isText {
		sourceType = "text"
	} else if isUgoira {
		sourceType = "ugoira"
	} else if isVideo {
		sourceType = "video"
	}

	// For videos, extract the lightweight cover poster right away (takes ~0.2s) before any remote cleanup
	// so gallery cards immediately display a crisp cover frame with accurate dimensions.
	posterReady := false
	if isVideo && !in.SkipTranscode && s.Media != nil && s.Media.Status().Available {
		pCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		_, pErr := media.TranscodeVideoPoster(pCtx, localAbs, stored.RelPath, media.TranscodeOptions{
			FFmpegPath:     s.Media.Status().Path,
			StorageRoot:    s.Store.Root,
			PreviewMaxEdge: s.MediaCfg.PreviewMaxEdge,
			ThumbMaxEdge:   s.MediaCfg.ThumbMaxEdge,
			Timeout:        15 * time.Second,
		})
		cancel()
		if pErr == nil {
			posterReady = true
		}
	}

	strategyName := strings.TrimSpace(in.StorageStrategy)
	if strategyName == "" && s.Storage != nil {
		strategyName = s.Storage.DefaultName()
	}
	if strategyName == "" {
		strategyName = "local"
	}
	if s.Storage != nil && strategyName != "local" {
		if b, bErr := s.Storage.Backend(strategyName); bErr == nil && b.IsRemote() {
			if pushErr := s.Storage.PushLocalFile(ctx, strategyName, stored.RelPath, localAbs, stored.MimeType); pushErr != nil {
				return AssetView{}, fmt.Errorf("upload original to remote strategy %q: %w", strategyName, pushErr)
			}
			// Remove staged local copy since authoritative file now lives remotely (+ warm remote-cache).
			if !stored.Reused {
				_ = os.Remove(localAbs)
			}
		}
	}

	meta := archive.AssetMetadata{
		Source:           sourceName,
		SourceID:         sourceID,
		Title:            title,
		ArtistID:         strings.TrimSpace(in.ArtistID),
		ArtistName:       strings.TrimSpace(in.ArtistName),
		OriginalURL:      strings.TrimSpace(in.OriginalURL),
		OriginalFilename: baseStem,
		OriginalPath:     stored.RelPath,
		StorageStrategy:  strategyName,
		FileSHA256:       stored.SHA256,
		FileSize:         stored.Size,
		MimeType:         stored.MimeType,
		Width:            wPtr,
		Height:           hPtr,
		SourceType:       sourceType,
		AgeRating:        in.AgeRating,
		IsAIGenerated:    isAI,
		IsAnimated:       animPtr,
		SourceTags:       in.SourceTags,
		CanonicalTags:    in.CanonicalTags,
		ArtworkDate:      artworkDate,
		PublishedAt:      publishedAt,
		CapturedAt:       capturedAt,
		UploadedAt:       &now,
		IngestedAt:       now,
		UploaderUserID:   in.UploaderUserID,
		UploaderUsername: in.UploaderUsername,
		Visibility:       in.Visibility,
		Extra:            extra,
	}
	if meta.AgeRating == "" {
		meta.AgeRating = "safe"
	}
	view, err := s.UpsertAsset(ctx, meta, "")
	if err != nil {
		return AssetView{}, err
	}
	shouldTranscode := !isText && (strings.HasPrefix(stored.MimeType, "image/") || isUgoira || (isVideo && !posterReady))
	if !in.SkipTranscode && shouldTranscode && s.Media != nil && s.Media.Status().Available {
		_, _ = s.Media.Enqueue(ctx, view.AssetKey, "auto")
	}
	return view, nil
}

type AssetFilter struct {
	Query          string
	Source         string
	MediaType      string // "" | "all" | "visual" | "image" | "video" | "text"
	Rating         string
	Artist         string
	Uploader       string
	After          string
	Before         string
	TimeField      string
	SortBy         string
	SortOrder      string
	IncludeDeleted bool
	OnlyDeleted    bool
	ExcludeAI      bool
	Limit          int
	Offset         int
	Viewer         *auth.User // nil for guest
}

func appendMediaTypeFilter(where *[]string, mediaType string) {
	switch strings.ToLower(strings.TrimSpace(mediaType)) {
	case "visual":
		*where = append(*where, "(COALESCE(a.source_type, '') <> 'text' AND LOWER(COALESCE(a.mime_type, '')) NOT LIKE 'text/%')")
	case "image":
		*where = append(*where, "(COALESCE(a.source_type, '') NOT IN ('video', 'text') AND LOWER(COALESCE(a.mime_type, '')) NOT LIKE 'video/%' AND LOWER(COALESCE(a.mime_type, '')) NOT LIKE 'text/%')")
	case "video":
		*where = append(*where, "(a.source_type = 'video' OR LOWER(COALESCE(a.mime_type, '')) LIKE 'video/%')")
	case "text":
		*where = append(*where, "(a.source_type = 'text' OR LOWER(COALESCE(a.mime_type, '')) LIKE 'text/%')")
	}
}

type AssetListResult struct {
	Items      []AssetView      `json:"items"`
	Total      int64            `json:"total"`
	Limit      int              `json:"limit"`
	Offset     int              `json:"offset"`
	Parsed     tags.SearchQuery `json:"parsed_query"`
	SortBy     string           `json:"sort_by"`
	SortOrder  string           `json:"sort_order"`
}

func resolveOrderColumn(sortBy string) (string, string) {
	switch strings.ToLower(strings.TrimSpace(sortBy)) {
	case "scraped_at":
		return "COALESCE(a.scraped_at, a.ingested_at)", "scraped_at"
	case "uploaded_at":
		return "COALESCE(a.uploaded_at, a.ingested_at)", "uploaded_at"
	case "published_at", "artwork_date":
		return "COALESCE(a.published_at, a.ingested_at)", "published_at"
	case "source_updated_at":
		return "COALESCE(a.source_updated_at, a.ingested_at)", "source_updated_at"
	case "captured_at":
		return "COALESCE(a.captured_at, a.ingested_at)", "captured_at"
	case "asset_key":
		return "a.asset_key", "asset_key"
	case "original_filename":
		return "a.original_filename", "original_filename"
	case "title":
		return "a.title", "title"
	case "artist_name", "artist":
		return "a.artist_name", "artist_name"
	case "source":
		return "a.source", "source"
	case "source_id":
		return "a.source_id", "source_id"
	default:
		return "a.ingested_at", "ingested_at"
	}
}

func (s *Service) SearchAssets(ctx context.Context, f AssetFilter) (AssetListResult, error) {
	if f.Limit <= 0 {
		f.Limit = 40
	}
	if f.Limit > 200 {
		f.Limit = 200
	}
	if f.Offset < 0 {
		f.Offset = 0
	}

	parsed := s.Catalog.ParseQuery(f.Query)
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}

	// Deletion status
	if f.OnlyDeleted {
		where = append(where, "a.deletion_status IS NOT NULL AND a.deletion_status <> ''")
	} else if !f.IncludeDeleted {
		where = append(where, "(a.deletion_status IS NULL OR a.deletion_status = '')")
	}

	// Content safety & visibility policy
	if f.Viewer == nil {
		where = append(where, "a.visibility = 'public'")
		where = append(where, "(a.age_rating IS NULL OR a.age_rating NOT IN ('r18', 'r18g'))")
	} else {
		if !f.Viewer.HasPermission("admin") {
			p := arg(f.Viewer.ID)
			where = append(where, fmt.Sprintf("(a.visibility = 'public' OR a.uploader_user_id = %s)", p))
		}
		if !f.Viewer.Preferences.ShowR18 {
			where = append(where, "(a.age_rating IS NULL OR a.age_rating <> 'r18')")
		}
		if !f.Viewer.Preferences.ShowR18G {
			where = append(where, "(a.age_rating IS NULL OR a.age_rating <> 'r18g')")
		}
		if !f.Viewer.Preferences.ShowAI {
			where = append(where, "(a.is_ai_generated IS NULL OR a.is_ai_generated = 0)")
		}
	}

	if src := strings.TrimSpace(f.Source); src != "" {
		where = append(where, "a.source = "+arg(strings.ToLower(src)))
	}
	appendMediaTypeFilter(&where, f.MediaType)
	if f.ExcludeAI {
		where = append(where, "(a.is_ai_generated IS NULL OR a.is_ai_generated = 0)")
	}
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
		where = append(where, fmt.Sprintf("(LOWER(a.original_filename) LIKE %s OR LOWER(a.title) LIKE %s OR LOWER(a.artist_name) LIKE %s OR (a.source_type = 'text' AND LOWER(a.extra_json) LIKE %s))", p, p, p, p))
	}
	for _, term := range parsed.FilenameExcluded {
		like := "%" + strings.ToLower(term) + "%"
		p := arg(like)
		where = append(where, fmt.Sprintf("(LOWER(a.original_filename) NOT LIKE %s AND LOWER(a.title) NOT LIKE %s)", p, p))
	}

	whereSQL := strings.Join(where, " AND ")
	var total int64
	if err := s.DB.QueryRow(ctx, "SELECT COUNT(*) FROM assets a WHERE "+whereSQL, args...).Scan(&total); err != nil {
		return AssetListResult{}, err
	}

	orderCol, sortName := resolveOrderColumn(f.SortBy)
	dir := "DESC"
	sortOrder := "desc"
	if strings.EqualFold(f.SortOrder, "asc") {
		dir = "ASC"
		sortOrder = "asc"
	}

	limitP := arg(f.Limit)
	offsetP := arg(f.Offset)
	querySQL := fmt.Sprintf(
		`SELECT %s FROM assets a WHERE %s ORDER BY %s %s, a.asset_key %s LIMIT %s OFFSET %s`,
		assetSelectColumns, whereSQL, orderCol, dir, dir, limitP, offsetP,
	)

	rows, err := s.DB.Query(ctx, querySQL, args...)
	if err != nil {
		return AssetListResult{}, err
	}
	defer rows.Close()

	items := make([]AssetView, 0)
	keys := make([]string, 0)
	for rows.Next() {
		v, err := scanAssetRow(rows)
		if err != nil {
			return AssetListResult{}, err
		}
		items = append(items, v)
		keys = append(keys, v.AssetKey)
	}
	if err := rows.Err(); err != nil {
		return AssetListResult{}, err
	}

	tagMap, err := s.loadTagsForAssets(ctx, keys)
	if err == nil {
		for i := range items {
			items[i].DerivedTags = tags.SortTagNames(tagMap[items[i].AssetKey])
		}
	}

	return AssetListResult{
		Items:     items,
		Total:     total,
		Limit:     f.Limit,
		Offset:    f.Offset,
		Parsed:    parsed,
		SortBy:    sortName,
		SortOrder: sortOrder,
	}, nil
}

const assetSelectColumns = `
	a.asset_key, a.source, a.source_id, a.page_index, a.title, a.artist_id, a.artist_name,
	a.original_url, a.original_filename, a.original_path, a.metadata_group_key, a.storage_strategy,
	a.file_sha256, a.file_size, a.mime_type, a.width, a.height,
	a.source_type, a.age_rating, a.is_ai_generated, a.is_animated,
	a.source_tags_json, a.source_tag_details_json, a.canonical_tags_json,
	a.artwork_date, a.source_updated_date,
	a.published_at, a.source_updated_at, a.captured_at, a.uploaded_at, a.scraped_at, a.ingested_at,
	a.uploader_user_id, a.uploader_username, a.visibility,
	a.deletion_status, a.deleted_at, a.deleted_by_user_id, a.deleted_by_username,
	a.extra_json
`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanAssetRow(sc rowScanner) (AssetView, error) {
	var m archive.AssetMetadata
	var pageIdx, width, height sql.NullInt64
	var sourceType, ageRating, artworkDate, srcUpdDate sql.NullString
	var isAI, isAnim sql.NullInt64
	var srcTagsRaw, srcDetailsRaw, canonTagsRaw, extraRaw string
	var pubRaw, srcUpdAtRaw, capRaw, uplRaw, scrRaw, ingRaw sql.NullString
	var uplUID, uplUname, delStatus, delAtRaw, delUID, delUname sql.NullString

	err := sc.Scan(
		&m.AssetKey, &m.Source, &m.SourceID, &pageIdx, &m.Title, &m.ArtistID, &m.ArtistName,
		&m.OriginalURL, &m.OriginalFilename, &m.OriginalPath, &m.MetadataGroupKey, &m.StorageStrategy,
		&m.FileSHA256, &m.FileSize, &m.MimeType, &width, &height,
		&sourceType, &ageRating, &isAI, &isAnim,
		&srcTagsRaw, &srcDetailsRaw, &canonTagsRaw,
		&artworkDate, &srcUpdDate,
		&pubRaw, &srcUpdAtRaw, &capRaw, &uplRaw, &scrRaw, &ingRaw,
		&uplUID, &uplUname, &m.Visibility,
		&delStatus, &delAtRaw, &delUID, &delUname,
		&extraRaw,
	)
	if err != nil {
		return AssetView{}, err
	}
	if pageIdx.Valid {
		v := int(pageIdx.Int64)
		m.PageIndex = &v
	}
	if width.Valid {
		v := int(width.Int64)
		m.Width = &v
	}
	if height.Valid {
		v := int(height.Int64)
		m.Height = &v
	}
	m.SourceType = sourceType.String
	m.AgeRating = ageRating.String
	if isAI.Valid {
		b := isAI.Int64 != 0
		m.IsAIGenerated = &b
	}
	if isAnim.Valid {
		b := isAnim.Int64 != 0
		m.IsAnimated = &b
	}
	_ = json.Unmarshal([]byte(srcTagsRaw), &m.SourceTags)
	_ = json.Unmarshal([]byte(srcDetailsRaw), &m.SourceTagDetails)
	_ = json.Unmarshal([]byte(canonTagsRaw), &m.CanonicalTags)
	_ = json.Unmarshal([]byte(extraRaw), &m.Extra)
	if m.SourceTags == nil {
		m.SourceTags = []string{}
	}
	if m.CanonicalTags == nil {
		m.CanonicalTags = []string{}
	}
	m.ArtworkDate = artworkDate.String
	m.SourceUpdatedDate = srcUpdDate.String
	m.PublishedAt = parseNullableTime(pubRaw.String)
	m.SourceUpdatedAt = parseNullableTime(srcUpdAtRaw.String)
	m.CapturedAt = parseNullableTime(capRaw.String)
	m.UploadedAt = parseNullableTime(uplRaw.String)
	m.ScrapedAt = parseNullableTime(scrRaw.String)
	if t := parseNullableTime(ingRaw.String); t != nil {
		m.IngestedAt = *t
	}
	m.UploaderUserID = uplUID.String
	m.UploaderUsername = uplUname.String
	m.DeletionStatus = delStatus.String
	m.DeletedAt = parseNullableTime(delAtRaw.String)
	m.DeletedByUserID = delUID.String
	m.DeletedByUsername = delUname.String

	view := AssetView{AssetMetadata: m, DerivedTags: []string{}}
	enrichAssetURLs(&view)
	return view, nil
}

func (s *Service) loadTagsForAssets(ctx context.Context, keys []string) (map[string][]string, error) {
	result := make(map[string][]string, len(keys))
	if len(keys) == 0 {
		return result, nil
	}
	placeholders := make([]string, len(keys))
	args := make([]any, len(keys))
	for i, k := range keys {
		placeholders[i] = fmt.Sprintf("$%d", i+1)
		args[i] = k
	}
	rows, err := s.DB.Query(ctx,
		fmt.Sprintf(`SELECT asset_key, tag_name FROM asset_tags WHERE asset_key IN (%s)`, strings.Join(placeholders, ",")),
		args...,
	)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var ak, tn string
		if rows.Scan(&ak, &tn) == nil {
			result[ak] = append(result[ak], tn)
		}
	}
	return result, rows.Err()
}

// ExportAllAssets returns every asset metadata record stored in the SQL database
// (including soft-deleted records) for backup or metadata backend conversion.
func (s *Service) ExportAllAssets(ctx context.Context) ([]archive.AssetMetadata, error) {
	rows, err := s.DB.Query(ctx, fmt.Sprintf(`SELECT %s FROM assets a ORDER BY a.asset_key ASC`, assetSelectColumns))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []archive.AssetMetadata{}
	for rows.Next() {
		view, err := scanAssetRow(rows)
		if err != nil {
			return nil, err
		}
		meta := view.AssetMetadata
		meta.Normalize()
		out = append(out, meta)
	}
	return out, rows.Err()
}

func (s *Service) GetAsset(ctx context.Context, assetKey string) (AssetView, error) {
	row := s.DB.QueryRow(ctx, fmt.Sprintf(`SELECT %s FROM assets a WHERE a.asset_key=$1`, assetSelectColumns), assetKey)
	view, err := scanAssetRow(row)
	if err != nil {
		return AssetView{}, err
	}
	tagMap, err := s.loadTagsForAssets(ctx, []string{assetKey})
	if err == nil {
		view.DerivedTags = tags.SortTagNames(tagMap[assetKey])
	}
	view.DescriptionInfo = s.resolveAssetDescription(ctx, view.AssetMetadata)
	return view, nil
}

type AssetPatch struct {
	Title            *string   `json:"title"`
	ArtistID         *string   `json:"artist_id"`
	ArtistName       *string   `json:"artist_name"`
	AgeRating        *string   `json:"age_rating"`
	Visibility       *string   `json:"visibility"`
	IsAIGenerated    *bool     `json:"is_ai_generated"`
	CanonicalTags    *[]string `json:"canonical_tags"`
	SourceTags       *[]string `json:"source_tags"`
	Description      *string   `json:"description"`
	ResetDescription bool      `json:"reset_description"`
	EditedBy         string    `json:"-"`
}

func (s *Service) UpdateAsset(ctx context.Context, assetKey string, patch AssetPatch) (AssetView, error) {
	current, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return AssetView{}, err
	}
	prevGroup := current.MetadataGroupKey
	meta := current.AssetMetadata
	if patch.Title != nil {
		meta.Title = strings.TrimSpace(*patch.Title)
	}
	if patch.ArtistID != nil {
		meta.ArtistID = strings.TrimSpace(*patch.ArtistID)
	}
	if patch.ArtistName != nil {
		meta.ArtistName = strings.TrimSpace(*patch.ArtistName)
	}
	if patch.AgeRating != nil {
		meta.AgeRating = archive.NormalizeAgeRating(*patch.AgeRating)
	}
	if patch.Visibility != nil {
		v := strings.ToLower(strings.TrimSpace(*patch.Visibility))
		if v == "public" || v == "private" {
			meta.Visibility = v
		}
	}
	if patch.IsAIGenerated != nil {
		meta.IsAIGenerated = patch.IsAIGenerated
	}
	if patch.CanonicalTags != nil {
		meta.CanonicalTags = *patch.CanonicalTags
	}
	if patch.SourceTags != nil {
		meta.SourceTags = *patch.SourceTags
	}
	s.applyDescriptionPatch(ctx, &meta, patch)
	updated, err := s.UpsertAsset(ctx, meta, prevGroup)
	if err != nil {
		return AssetView{}, err
	}
	updated.DescriptionInfo = s.resolveAssetDescription(ctx, updated.AssetMetadata)
	return updated, nil
}

func (s *Service) SoftDeleteAsset(ctx context.Context, assetKey string, actor auth.User, status string) (AssetView, error) {
	current, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return AssetView{}, err
	}
	if status == "" {
		status = "deleted"
	}
	now := time.Now().UTC()
	meta := current.AssetMetadata
	meta.DeletionStatus = status
	meta.DeletedAt = &now
	meta.DeletedByUserID = actor.ID
	meta.DeletedByUsername = actor.Username
	return s.UpsertAsset(ctx, meta, current.MetadataGroupKey)
}

func (s *Service) RestoreAsset(ctx context.Context, assetKey string) (AssetView, error) {
	current, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return AssetView{}, err
	}
	meta := current.AssetMetadata
	meta.DeletionStatus = ""
	meta.DeletedAt = nil
	meta.DeletedByUserID = ""
	meta.DeletedByUsername = ""
	return s.UpsertAsset(ctx, meta, current.MetadataGroupKey)
}

func (s *Service) RandomAssets(ctx context.Context, count int, viewer *auth.User, query, mediaType string) ([]AssetView, error) {
	if count <= 0 {
		count = 12
	}
	if count > 50 {
		count = 50
	}
	res, err := s.SearchAssets(ctx, AssetFilter{
		Query:     query,
		MediaType: mediaType,
		Limit:     200,
		Viewer:    viewer,
	})
	if err != nil {
		return nil, err
	}
	if len(res.Items) <= count {
		return res.Items, nil
	}
	// Deterministic-free lightweight shuffle using current time seed
	items := res.Items
	seed := uint64(time.Now().UnixNano())
	for i := len(items) - 1; i > 0; i-- {
		seed = seed*6364136223846793005 + 1442695040888963407
		j := int(seed % uint64(i+1))
		items[i], items[j] = items[j], items[i]
	}
	return items[:count], nil
}

type TimelineGroup struct {
	Bucket string      `json:"bucket"`
	Count  int         `json:"count"`
	Items  []AssetView `json:"items"`
}

type TimelineResult struct {
	TimeField string          `json:"time_field"`
	Granular  string          `json:"granularity"`
	Total     int64           `json:"total"`
	Groups    []TimelineGroup `json:"groups"`
}

func (s *Service) Timeline(ctx context.Context, f AssetFilter, granularity string) (TimelineResult, error) {
	if f.TimeField == "" {
		f.TimeField = "ingested_at"
	}
	f.SortBy = f.TimeField
	if f.SortOrder == "" {
		f.SortOrder = "desc"
	}
	if f.Limit <= 0 {
		f.Limit = 80
	}
	gran := strings.ToLower(strings.TrimSpace(granularity))
	if gran != "day" && gran != "month" && gran != "year" {
		gran = "day"
	}

	list, err := s.SearchAssets(ctx, f)
	if err != nil {
		return TimelineResult{}, err
	}

	bucketOrder := []string{}
	bucketMap := make(map[string][]AssetView)
	for _, item := range list.Items {
		var ts *time.Time
		switch list.SortBy {
		case "scraped_at":
			ts = item.ScrapedAt
		case "uploaded_at":
			ts = item.UploadedAt
		case "published_at":
			ts = item.PublishedAt
		case "source_updated_at":
			ts = item.SourceUpdatedAt
		case "captured_at":
			ts = item.CapturedAt
		default:
			t := item.IngestedAt
			ts = &t
		}
		label := "unknown"
		if ts != nil && !ts.IsZero() {
			u := ts.UTC()
			switch gran {
			case "year":
				label = u.Format("2006")
			case "month":
				label = u.Format("2006-01")
			default:
				label = u.Format("2006-01-02")
			}
		}
		if _, exists := bucketMap[label]; !exists {
			bucketOrder = append(bucketOrder, label)
		}
		bucketMap[label] = append(bucketMap[label], item)
	}

	groups := make([]TimelineGroup, 0, len(bucketOrder))
	for _, b := range bucketOrder {
		items := bucketMap[b]
		groups = append(groups, TimelineGroup{
			Bucket: b,
			Count:  len(items),
			Items:  items,
		})
	}
	return TimelineResult{
		TimeField: list.SortBy,
		Granular:  gran,
		Total:     list.Total,
		Groups:    groups,
	}, nil
}

func (s *Service) ResolveLocalFilePath(ctx context.Context, assetKey, variant string) (string, string, error) {
	asset, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return "", "", err
	}
	rel := asset.OriginalPath
	if variant == "preview" || variant == "thumb" {
		subDir := "preview"
		if variant == "thumb" {
			subDir = "thumbs"
		}
		if strings.HasPrefix(rel, "original/") {
			base := strings.TrimPrefix(rel, "original/")
			noExt := strings.TrimSuffix(base, filepath.Ext(base))
			if strings.HasSuffix(strings.ToLower(base), ".ugoira.zip") {
				noExt = base[:len(base)-len(".ugoira.zip")]
			}
			for _, ext := range []string{".avif", ".webp", ".jpg"} {
				cand, err := archive.SafeJoinUnder(s.Store.Root, subDir+"/"+noExt+ext)
				if err == nil {
					if info, statErr := statFile(cand); statErr == nil && info.Size() > 0 {
						return cand, asset.OriginalFilename, nil
					}
				}
			}
		}
	}
	if asset.StorageStrategy != "" && asset.StorageStrategy != "local" {
		if s.Storage == nil {
			return "", "", errors.New("remote storage manager is not configured")
		}
		cached, err := s.Storage.FetchToLocalCache(ctx, asset.StorageStrategy, rel)
		if err != nil {
			return "", "", err
		}
		return cached, asset.OriginalFilename, nil
	}
	abs, err := archive.SafeJoinUnder(s.Store.Root, rel)
	if err != nil {
		return "", "", err
	}
	return abs, asset.OriginalFilename, nil
}
