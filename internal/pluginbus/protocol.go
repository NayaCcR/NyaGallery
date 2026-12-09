package pluginbus

type SourceTagRecord struct {
	Name           string `json:"name"`
	TranslatedName string `json:"translated_name,omitempty"`
	Locale         string `json:"locale,omitempty"`
}

type MediaDownloadSpec struct {
	URL         string            `json:"url"`
	Filename    string            `json:"filename,omitempty"`
	PageIndex   *int              `json:"page_index,omitempty"`
	Headers     map[string]string `json:"headers,omitempty"`
	Width       *int              `json:"width,omitempty"`
	Height      *int              `json:"height,omitempty"`
	MimeType    string            `json:"mime_type,omitempty"`
	IsAnimated  *bool             `json:"is_animated,omitempty"`
	InlineB64   string            `json:"inline_base64,omitempty"` // optional for small synthetic/wasm payloads
}

type ArtworkRecord struct {
	Source           string              `json:"source"`
	SourceID         string              `json:"source_id"`
	Title            string              `json:"title"`
	ArtistID         string              `json:"artist_id,omitempty"`
	ArtistName       string              `json:"artist_name,omitempty"`
	OriginalURL      string              `json:"original_url,omitempty"`
	ArtworkDate      string              `json:"artwork_date,omitempty"`
	PublishedAt      string              `json:"published_at,omitempty"`
	SourceUpdatedAt  string              `json:"source_updated_at,omitempty"`
	SourceType       string              `json:"source_type,omitempty"`
	AgeRating        string              `json:"age_rating,omitempty"`
	IsAIGenerated    *bool               `json:"is_ai_generated,omitempty"`
	IsAnimated       *bool               `json:"is_animated,omitempty"`
	SourceTags       []string            `json:"source_tags,omitempty"`
	SourceTagDetails []SourceTagRecord   `json:"source_tag_details,omitempty"`
	CanonicalTags    []string            `json:"canonical_tags,omitempty"`
	Media            []MediaDownloadSpec `json:"media"`
	Extra            map[string]any      `json:"extra,omitempty"`
}

type PostAttachmentRecord struct {
	AssetKey     string `json:"asset_key,omitempty"`
	RemoteURL    string `json:"remote_url,omitempty"`
	ThumbnailURL string `json:"thumbnail_url,omitempty"`
	MimeType     string `json:"mime_type,omitempty"`
	Width        *int   `json:"width,omitempty"`
	Height       *int   `json:"height,omitempty"`
	Description  string `json:"description,omitempty"`
	IsSensitive  bool   `json:"is_sensitive,omitempty"`
}

type PostRecord struct {
	Source          string                 `json:"source"`
	SourceID        string                 `json:"source_id"`
	AuthorID        string                 `json:"author_id,omitempty"`
	AuthorName      string                 `json:"author_name,omitempty"`
	AuthorHandle    string                 `json:"author_handle,omitempty"`
	AuthorAvatarURL string                 `json:"author_avatar_url,omitempty"`
	Content         string                 `json:"content"`
	ContentWarning  string                 `json:"content_warning,omitempty"`
	PostedAt        string                 `json:"posted_at,omitempty"`
	SourceURL       string                 `json:"source_url,omitempty"`
	Language        string                 `json:"language,omitempty"`
	Visibility      string                 `json:"visibility,omitempty"`
	AgeRating       string                 `json:"age_rating,omitempty"`
	Tags            []string               `json:"tags,omitempty"`
	CanonicalTags   []string               `json:"canonical_tags,omitempty"`
	Attachments     []PostAttachmentRecord `json:"attachments,omitempty"`
	Metrics         map[string]int         `json:"metrics,omitempty"`
	Extra           map[string]any         `json:"extra,omitempty"`
}

type InvokeRequest struct {
	Action     string         `json:"action"`               // "scrape" | "preview" | "service" | "event" | "health"
	PluginID   string         `json:"plugin_id"`
	Capability string         `json:"capability,omitempty"` // for action="service"
	Event      string         `json:"event,omitempty"`      // for action="event"
	Payload    map[string]any `json:"payload,omitempty"`
	Config     map[string]any `json:"config,omitempty"`
	APIBase    string         `json:"api_base,omitempty"`
	Token      string         `json:"token,omitempty"`
}

type InvokeResponse struct {
	OK       bool            `json:"ok"`
	Error    string          `json:"error,omitempty"`
	Artworks []ArtworkRecord `json:"artworks,omitempty"`
	Posts    []PostRecord    `json:"posts,omitempty"`
	Result   any             `json:"result,omitempty"`
	Logs     []string        `json:"logs,omitempty"`
}
