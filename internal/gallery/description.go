package gallery

import (
	"context"
	"database/sql"
	"encoding/json"
	"html"
	"regexp"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
)

// AssetDescriptionInfo summarizes the effective caption/description of an asset,
// its provenance (from upstream source, from linked post, manually written, or manually edited),
// and preserves the original source/post text even after manual edits.
type AssetDescriptionInfo struct {
	Text             string `json:"text"`
	Origin           string `json:"origin"` // "none" | "source" | "post" | "manual" | "edited"
	SourceLabel      string `json:"source_label,omitempty"`
	SourceText       string `json:"source_text,omitempty"`
	AttachmentAlt    string `json:"attachment_alt,omitempty"`
	IsManuallyEdited bool   `json:"is_manually_edited"`
	EditedAt         string `json:"edited_at,omitempty"`
	EditedBy         string `json:"edited_by,omitempty"`
	LinkedPostKey    string `json:"linked_post_key,omitempty"`
	LinkedPostURL    string `json:"linked_post_url,omitempty"`
	LinkedPostCW     string `json:"linked_post_cw,omitempty"`
}

var (
	htmlBreakRe = regexp.MustCompile(`(?i)<br\s*/?>`)
	htmlBlockRe = regexp.MustCompile(`(?i)</(?:p|div|li|h[1-6])>`)
	htmlTagRe   = regexp.MustCompile(`<[^>]+>`)
)

func cleanPotentialHTMLCaption(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.Contains(s, "<") && strings.Contains(s, ">") {
		s = htmlBreakRe.ReplaceAllString(s, "\n")
		s = htmlBlockRe.ReplaceAllString(s, "\n")
		s = htmlTagRe.ReplaceAllString(s, "")
		s = html.UnescapeString(s)
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.TrimSpace(s)
}

func displaySourceLabel(source string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "pixiv":
		return "Pixiv"
	case "x", "twitter":
		return "X"
	case "misskey":
		return "Misskey"
	case "fanbox":
		return "FANBOX"
	case "upload":
		return "本地上传"
	case "watch":
		return "目录监听"
	case "manual":
		return "帖子"
	default:
		s := strings.TrimSpace(source)
		if s == "" {
			return "来源"
		}
		return strings.ToUpper(s[:1]) + s[1:]
	}
}

func extraString(extra map[string]any, key string) string {
	if extra == nil {
		return ""
	}
	v, ok := extra[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s)
	}
	return ""
}

func extraBool(extra map[string]any, key string) bool {
	if extra == nil {
		return false
	}
	v, ok := extra[key]
	if !ok || v == nil {
		return false
	}
	switch t := v.(type) {
	case bool:
		return t
	case string:
		return strings.EqualFold(t, "true") || t == "1"
	case float64:
		return t != 0
	case int:
		return t != 0
	}
	return false
}

type linkedPostSnippet struct {
	PostKey        string
	Source         string
	Content        string
	ContentWarning string
	SourceURL      string
	AttachmentAlt  string
}

func (s *Service) findLinkedPostForAsset(ctx context.Context, meta archive.AssetMetadata) *linkedPostSnippet {
	scanPostRow := func(row *sql.Row) (*linkedPostSnippet, bool) {
		var pKey, src, content, cw, srcURL, attRaw string
		if err := row.Scan(&pKey, &src, &content, &cw, &srcURL, &attRaw); err != nil {
			return nil, false
		}
		var atts []archive.PostAttachment
		_ = json.Unmarshal([]byte(attRaw), &atts)
		alt := ""
		matchedAttachment := false
		for _, a := range atts {
			if a.AssetKey == meta.AssetKey {
				matchedAttachment = true
				alt = strings.TrimSpace(a.Description)
				break
			}
		}
		// Fallback index match for page_index if attachments don't carry asset_key yet.
		if !matchedAttachment && meta.PageIndex != nil && *meta.PageIndex >= 0 && *meta.PageIndex < len(atts) {
			alt = strings.TrimSpace(atts[*meta.PageIndex].Description)
		}
		return &linkedPostSnippet{
			PostKey:        pKey,
			Source:         src,
			Content:        strings.TrimSpace(content),
			ContentWarning: strings.TrimSpace(cw),
			SourceURL:      strings.TrimSpace(srcURL),
			AttachmentAlt:  alt,
		}, true
	}

	// 1. Direct deterministic primary-key hit (works immediately for X / Misskey / FANBOX scraped posts).
	if meta.Source != "" && meta.SourceID != "" {
		candKey := archive.MakePostKey(meta.Source, meta.SourceID)
		row := s.DB.QueryRow(ctx,
			`SELECT post_key, source, content, content_warning, source_url, attachments_json
			 FROM posts WHERE post_key = $1 LIMIT 1`,
			candKey,
		)
		if hit, ok := scanPostRow(row); ok {
			return hit
		}
	}

	// 2. Fallback: find a post whose attachments_json references this exact asset_key.
	if meta.AssetKey != "" {
		likePattern := `%"asset_key":"` + meta.AssetKey + `"%`
		rows, err := s.DB.Query(ctx,
			`SELECT post_key, source, content, content_warning, source_url, attachments_json
			 FROM posts WHERE attachments_json LIKE $1
			 ORDER BY COALESCE(posted_at, scraped_at) DESC LIMIT 5`,
			likePattern,
		)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var pKey, src, content, cw, srcURL, attRaw string
				if err := rows.Scan(&pKey, &src, &content, &cw, &srcURL, &attRaw); err != nil {
					continue
				}
				var atts []archive.PostAttachment
				_ = json.Unmarshal([]byte(attRaw), &atts)
				for _, a := range atts {
					if a.AssetKey == meta.AssetKey {
						return &linkedPostSnippet{
							PostKey:        pKey,
							Source:         src,
							Content:        strings.TrimSpace(content),
							ContentWarning: strings.TrimSpace(cw),
							SourceURL:      strings.TrimSpace(srcURL),
							AttachmentAlt:  strings.TrimSpace(a.Description),
						}
					}
				}
			}
		}
	}
	return nil
}

func extractSourceCaptionFromExtra(meta archive.AssetMetadata) string {
	for _, key := range []string{"source_description", "caption", "pixiv_description", "illust_comment", "comment"} {
		if raw := extraString(meta.Extra, key); raw != "" {
			return cleanPotentialHTMLCaption(raw)
		}
	}
	// Legacy imports may store upstream caption under extra["description"] without description_edited flag.
	if !extraBool(meta.Extra, "description_edited") && meta.Source != "" && meta.Source != "upload" && meta.Source != "watch" {
		if raw := extraString(meta.Extra, "description"); raw != "" {
			return cleanPotentialHTMLCaption(raw)
		}
	}
	return ""
}

func (s *Service) resolveAssetDescription(ctx context.Context, meta archive.AssetMetadata) *AssetDescriptionInfo {
	post := s.findLinkedPostForAsset(ctx, meta)
	sourceCaption := extractSourceCaptionFromExtra(meta)

	originFromPost := false
	baseSourceText := sourceCaption
	sourceLabel := displaySourceLabel(meta.Source)
	if post != nil {
		if post.Content != "" {
			// Prefer linked post text when present (or when extra didn't separately capture it).
			if baseSourceText == "" || post.Source == meta.Source {
				baseSourceText = post.Content
				originFromPost = true
				sourceLabel = displaySourceLabel(post.Source)
			}
		}
	}

	editedFlag := extraBool(meta.Extra, "description_edited")
	manualText := ""
	if editedFlag {
		manualText = extraString(meta.Extra, "description")
	} else if (meta.Source == "upload" || meta.Source == "watch" || meta.Source == "") && extraString(meta.Extra, "description") != "" {
		manualText = extraString(meta.Extra, "description")
		editedFlag = true
	}

	info := &AssetDescriptionInfo{
		SourceLabel: sourceLabel,
		SourceText:  baseSourceText,
		EditedAt:    extraString(meta.Extra, "description_edited_at"),
		EditedBy:    extraString(meta.Extra, "description_edited_by"),
	}
	if post != nil {
		info.LinkedPostKey = post.PostKey
		info.LinkedPostURL = post.SourceURL
		info.LinkedPostCW = post.ContentWarning
		info.AttachmentAlt = post.AttachmentAlt
	} else if cw := extraString(meta.Extra, "content_warning"); cw != "" {
		info.LinkedPostCW = cw
	}

	switch {
	case editedFlag && manualText != "":
		info.Text = manualText
		info.IsManuallyEdited = true
		if baseSourceText != "" {
			info.Origin = "edited"
		} else {
			info.Origin = "manual"
		}
	case baseSourceText != "":
		info.Text = baseSourceText
		info.IsManuallyEdited = false
		if originFromPost {
			info.Origin = "post"
		} else {
			info.Origin = "source"
		}
	default:
		info.Text = ""
		info.Origin = "none"
		info.IsManuallyEdited = false
	}

	return info
}

func (s *Service) applyDescriptionPatch(ctx context.Context, meta *archive.AssetMetadata, patch AssetPatch) {
	if !patch.ResetDescription && patch.Description == nil {
		return
	}
	if meta.Extra == nil {
		meta.Extra = map[string]any{}
	}

	// Preserve any legacy unflagged upstream caption into source_description before overwriting extra["description"].
	if extraString(meta.Extra, "source_description") == "" {
		if legacy := extractSourceCaptionFromExtra(*meta); legacy != "" {
			meta.Extra["source_description"] = legacy
		}
	}

	clearManual := func() {
		delete(meta.Extra, "description")
		delete(meta.Extra, "description_edited")
		delete(meta.Extra, "description_edited_at")
		delete(meta.Extra, "description_edited_by")
	}

	if patch.ResetDescription {
		clearManual()
		return
	}

	next := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(*patch.Description, "\r\n", "\n"), "\r", "\n"))
	if next == "" {
		clearManual()
		return
	}

	// If the saved text matches the upstream source/post text verbatim, treat as unedited from source.
	baseSource := extractSourceCaptionFromExtra(*meta)
	if post := s.findLinkedPostForAsset(ctx, *meta); post != nil && post.Content != "" {
		if baseSource == "" || post.Source == meta.Source {
			baseSource = post.Content
		}
	}
	if baseSource != "" && next == strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(baseSource, "\r\n", "\n"), "\r", "\n")) {
		clearManual()
		return
	}

	meta.Extra["description"] = next
	meta.Extra["description_edited"] = true
	meta.Extra["description_edited_at"] = time.Now().UTC().Format(time.RFC3339)
	if strings.TrimSpace(patch.EditedBy) != "" {
		meta.Extra["description_edited_by"] = strings.TrimSpace(patch.EditedBy)
	}
}
