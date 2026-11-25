package archive

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/nayaccr/nyagallery/internal/tags"
)

const (
	MetadataSchemaV2 = "nyagallery.bucket_metadata.v2"
	PostSchemaV2     = "nyagallery.author_posts.v2"
)

var (
	safeKeyRe       = regexp.MustCompile(`[^A-Za-z0-9_.-]+`)
	datePrefixRe    = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$`)
	pixivFilenameRe = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})[_\s-]+(.+?)(\d{5,})(?:_p(\d+))?$`)
	pixivSimpleRe   = regexp.MustCompile(`^(\d{5,})_p(\d+)(?:_.*)?$`)
)

type AssetMetadata struct {
	AssetKey          string                 `json:"asset_key"`
	Source            string                 `json:"source"`
	SourceID          string                 `json:"source_id"`
	PageIndex         *int                   `json:"page_index,omitempty"`
	Title             string                 `json:"title"`
	ArtistID          string                 `json:"artist_id,omitempty"`
	ArtistName        string                 `json:"artist_name,omitempty"`
	OriginalURL       string                 `json:"original_url,omitempty"`
	OriginalFilename  string                 `json:"original_filename"`
	OriginalPath      string                 `json:"original_path"`
	MetadataGroupKey  string                 `json:"metadata_group_key"`
	StorageStrategy   string                 `json:"storage_strategy,omitempty"`
	FileSHA256        string                 `json:"file_sha256"`
	FileSize          int64                  `json:"file_size,omitempty"`
	MimeType          string                 `json:"mime_type,omitempty"`
	Width             *int                   `json:"width,omitempty"`
	Height            *int                   `json:"height,omitempty"`
	SourceType        string                 `json:"source_type,omitempty"`
	AgeRating         string                 `json:"age_rating,omitempty"`
	IsAIGenerated     *bool                  `json:"is_ai_generated,omitempty"`
	IsAnimated        *bool                  `json:"is_animated,omitempty"`
	SourceTags        []string               `json:"source_tags"`
	SourceTagDetails  []tags.SourceTagDetail `json:"source_tag_details,omitempty"`
	CanonicalTags     []string               `json:"canonical_tags"`
	ArtworkDate       string                 `json:"artwork_date,omitempty"`
	SourceUpdatedDate string                 `json:"source_updated_date,omitempty"`
	PublishedAt       *time.Time             `json:"published_at,omitempty"`
	SourceUpdatedAt   *time.Time             `json:"source_updated_at,omitempty"`
	CapturedAt        *time.Time             `json:"captured_at,omitempty"`
	UploadedAt        *time.Time             `json:"uploaded_at,omitempty"`
	ScrapedAt         *time.Time             `json:"scraped_at,omitempty"`
	IngestedAt        time.Time              `json:"ingested_at"`
	UploaderUserID    string                 `json:"uploader_user_id,omitempty"`
	UploaderUsername  string                 `json:"uploader_username,omitempty"`
	Visibility        string                 `json:"visibility,omitempty"`
	DeletionStatus    string                 `json:"deletion_status,omitempty"`
	DeletedAt         *time.Time             `json:"deleted_at,omitempty"`
	DeletedByUserID   string                 `json:"deleted_by_user_id,omitempty"`
	DeletedByUsername string                 `json:"deleted_by_username,omitempty"`
	Extra             map[string]any         `json:"extra,omitempty"`
}

func (m *AssetMetadata) Normalize() {
	m.Source = strings.ToLower(strings.TrimSpace(m.Source))
	if m.Source == "" {
		m.Source = "upload"
	}
	if m.AssetKey == "" && m.SourceID != "" {
		m.AssetKey = MakeAssetKey(m.Source, m.SourceID, m.PageIndex)
	}
	m.MetadataGroupKey = MakeMetadataGroupKey(
		m.Source, m.ArtistID, m.ArtistName, m.UploaderUserID, m.UploaderUsername,
	)
	if m.StorageStrategy == "" {
		m.StorageStrategy = "local"
	}
	if m.Visibility == "" {
		m.Visibility = "public"
	}
	m.SourceType = NormalizeSourceType(m.SourceType)
	m.AgeRating = NormalizeAgeRating(m.AgeRating)
	if m.ArtworkDate != "" {
		m.ArtworkDate = NormalizeDateValue(m.ArtworkDate)
	}
	if m.SourceUpdatedDate != "" {
		m.SourceUpdatedDate = NormalizeDateValue(m.SourceUpdatedDate)
	}
	if m.IngestedAt.IsZero() {
		switch {
		case m.ScrapedAt != nil && !m.ScrapedAt.IsZero():
			m.IngestedAt = m.ScrapedAt.UTC()
		case m.UploadedAt != nil && !m.UploadedAt.IsZero():
			m.IngestedAt = m.UploadedAt.UTC()
		default:
			m.IngestedAt = time.Now().UTC()
		}
	} else {
		m.IngestedAt = m.IngestedAt.UTC()
	}
	if m.SourceTags == nil {
		m.SourceTags = []string{}
	}
	if m.CanonicalTags == nil {
		m.CanonicalTags = []string{}
	}
	m.OriginalPath = filepath.ToSlash(strings.TrimPrefix(filepath.ToSlash(m.OriginalPath), "/"))
}

type PostAttachment struct {
	AssetKey     string `json:"asset_key,omitempty"`
	RemoteURL    string `json:"remote_url,omitempty"`
	ThumbnailURL string `json:"thumbnail_url,omitempty"`
	MimeType     string `json:"mime_type,omitempty"`
	Width        *int   `json:"width,omitempty"`
	Height       *int   `json:"height,omitempty"`
	Description  string `json:"description,omitempty"`
	IsSensitive  bool   `json:"is_sensitive,omitempty"`
}

type GalleryPost struct {
	PostKey         string           `json:"post_key"`
	Source          string           `json:"source"`
	SourceID        string           `json:"source_id"`
	AuthorKey       string           `json:"author_key"`
	AuthorID        string           `json:"author_id,omitempty"`
	AuthorName      string           `json:"author_name,omitempty"`
	AuthorHandle    string           `json:"author_handle,omitempty"`
	AuthorAvatarURL string           `json:"author_avatar_url,omitempty"`
	Content         string           `json:"content"`
	ContentWarning  string           `json:"content_warning,omitempty"`
	PostedAt        *time.Time       `json:"posted_at,omitempty"`
	ScrapedAt       time.Time        `json:"scraped_at"`
	SourceURL       string           `json:"source_url,omitempty"`
	Language        string           `json:"language,omitempty"`
	Visibility      string           `json:"visibility,omitempty"`
	AgeRating       string           `json:"age_rating,omitempty"`
	Tags            []string         `json:"tags"`
	CanonicalTags   []string         `json:"canonical_tags"`
	Attachments     []PostAttachment `json:"attachments"`
	ReplyToURL      string           `json:"reply_to_url,omitempty"`
	RepostOfURL     string           `json:"repost_of_url,omitempty"`
	QuoteOfURL      string           `json:"quote_of_url,omitempty"`
	Metrics         map[string]int   `json:"metrics,omitempty"`
	Extra           map[string]any   `json:"extra,omitempty"`
}

func (p *GalleryPost) Normalize() {
	p.Source = NormalizePostSource(p.Source)
	if p.PostKey == "" && p.SourceID != "" {
		p.PostKey = MakePostKey(p.Source, p.SourceID)
	}
	p.AuthorKey = MakePostAuthorKey(p.Source, p.AuthorID, p.AuthorHandle, p.AuthorName)
	if p.Visibility == "" {
		p.Visibility = "public"
	}
	p.AgeRating = NormalizeAgeRating(p.AgeRating)
	if p.ScrapedAt.IsZero() {
		p.ScrapedAt = time.Now().UTC()
	} else {
		p.ScrapedAt = p.ScrapedAt.UTC()
	}
	if p.Tags == nil {
		p.Tags = []string{}
	}
	if p.CanonicalTags == nil {
		p.CanonicalTags = []string{}
	}
	if p.Attachments == nil {
		p.Attachments = []PostAttachment{}
	}
}

func SafeKeyPart(value string) string {
	v := strings.TrimSpace(value)
	v = safeKeyRe.ReplaceAllString(v, "_")
	v = strings.Trim(v, "._-")
	return v
}

func SafeReadableSegment(value string, maxRunes int) string {
	var b strings.Builder
	prevSep := false
	for _, r := range strings.TrimSpace(value) {
		if unicode.IsControl(r) || strings.ContainsRune(`/\:*?"<>|`, r) {
			if !prevSep {
				b.WriteByte('_')
				prevSep = true
			}
			continue
		}
		if unicode.IsSpace(r) {
			if !prevSep {
				b.WriteByte('_')
				prevSep = true
			}
			continue
		}
		b.WriteRune(r)
		prevSep = false
	}
	cleaned := strings.Trim(b.String(), "._- ")
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return "untitled"
	}
	if maxRunes > 0 {
		runes := []rune(cleaned)
		if len(runes) > maxRunes {
			cleaned = strings.Trim(string(runes[:maxRunes]), "._- ")
			if cleaned == "" {
				return "untitled"
			}
		}
	}
	return cleaned
}

func MakeAssetKey(source, sourceID string, pageIndex *int) string {
	s := SafeKeyPart(strings.ToLower(source))
	if s == "" {
		s = "upload"
	}
	id := SafeKeyPart(sourceID)
	if id == "" {
		id = "unknown"
	}
	base := s + "_" + id
	if s == "pixiv" {
		base = id
	}
	if pageIndex != nil && *pageIndex >= 0 {
		base = fmt.Sprintf("%s_p%d", base, *pageIndex)
	}
	return base
}

// MakeMetadataGroupKey implements the 5-level deterministic bucket fallback chain:
// 1. artist_id -> <source>_<artist_id>
// 2. artist_name -> <source>_artist_<artist_name>
// 3. uploader_user_id -> user_<uploader_user_id>
// 4. uploader_username -> user_<uploader_username>
// 5. fallback -> <source>_unknown
func MakeMetadataGroupKey(source, artistID, artistName, uploaderUserID, uploaderUsername string) string {
	s := SafeKeyPart(strings.ToLower(source))
	if s == "" {
		s = "upload"
	}
	if aid := SafeKeyPart(artistID); aid != "" {
		return s + "_" + aid
	}
	if aname := SafeKeyPart(artistName); aname != "" {
		return s + "_artist_" + aname
	}
	if uid := SafeKeyPart(uploaderUserID); uid != "" {
		return "user_" + uid
	}
	if uname := SafeKeyPart(uploaderUsername); uname != "" {
		return "user_" + uname
	}
	return s + "_unknown"
}

func NormalizePostSource(value string) string {
	v := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(value)), "-", "_")
	switch v {
	case "twitter", "tweet":
		return "x"
	case "misskey_io":
		return "misskey"
	case "fediverse":
		return "mastodon"
	case "upload", "":
		return "manual"
	}
	cleaned := SafeKeyPart(v)
	if cleaned == "" {
		return "manual"
	}
	return cleaned
}

func MakePostKey(source, sourceID string) string {
	return SafeKeyPart(NormalizePostSource(source)) + "_" + SafeKeyPart(sourceID)
}

func MakePostAuthorKey(source, authorID, authorHandle, authorName string) string {
	s := SafeKeyPart(NormalizePostSource(source))
	if id := SafeKeyPart(authorID); id != "" {
		return s + "_" + id
	}
	if h := SafeKeyPart(authorHandle); h != "" {
		return s + "_handle_" + h
	}
	if n := SafeKeyPart(authorName); n != "" {
		return s + "_author_" + n
	}
	return s + "_unknown"
}

func NormalizeSourceType(value string) string {
	v := strings.ToLower(strings.TrimSpace(value))
	switch v {
	case "":
		return ""
	case "illust", "illustrations", "image":
		return "illustration"
	case "ugoira", "manga", "novel", "video":
		return v
	default:
		return SafeKeyPart(v)
	}
}

func NormalizeAgeRating(value string) string {
	v := strings.ReplaceAll(strings.ReplaceAll(strings.ToLower(strings.TrimSpace(value)), "_", "-"), " ", "-")
	switch v {
	case "":
		return ""
	case "0", "all-ages", "safe", "general":
		return "safe"
	case "1", "r18", "r-18":
		return "r18"
	case "2", "r18g", "r-18g":
		return "r18g"
	default:
		return SafeKeyPart(v)
	}
}

func NormalizeDateValue(value string) string {
	v := strings.TrimSpace(value)
	if v == "" {
		return ""
	}
	if m := datePrefixRe.FindStringSubmatch(v); m != nil {
		return m[1]
	}
	return v
}

type ParsedPixivFilename struct {
	ArtworkDate string
	Title       string
	PixivID     string
	PageIndex   *int
}

func ParsePixivFilename(filename string) *ParsedPixivFilename {
	base := filepath.Base(filename)
	ext := filepath.Ext(base)
	stem := strings.TrimSpace(strings.TrimSuffix(base, ext))
	m := pixivFilenameRe.FindStringSubmatch(stem)
	if m == nil {
		if sm := pixivSimpleRe.FindStringSubmatch(stem); sm != nil {
			var pageIdx *int
			if n, err := strconv.Atoi(sm[2]); err == nil {
				pageIdx = &n
			}
			return &ParsedPixivFilename{
				PixivID:   sm[1],
				PageIndex: pageIdx,
			}
		}
		return nil
	}
	body := strings.Trim(m[2], " _-")
	pid := m[3]
	title := strings.Trim(strings.TrimSuffix(body, pid), " _-")
	if title == "" {
		title = body
	}
	var pageIdx *int
	if m[4] != "" {
		if n, err := strconv.Atoi(m[4]); err == nil {
			pageIdx = &n
		}
	}
	return &ParsedPixivFilename{
		ArtworkDate: m[1],
		Title:       title,
		PixivID:     pid,
		PageIndex:   pageIdx,
	}
}
