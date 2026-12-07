package gallery

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/nayaccr/nyagallery/internal/archive"
)

const (
	MaxTextAssetBytes  = 10 * 1024 * 1024 // 10 MiB max for inline text create/edit
	MaxInlineReadBytes = 2 * 1024 * 1024  // 2 MiB max returned inline via JSON text endpoint
	maxExcerptRunes    = 320
)

var ErrNotTextAsset = errors.New("asset is not a text document")

type TextStats struct {
	Format    string
	Excerpt   string
	CharCount int
	LineCount int
	WordCount int
}

// IsTextAsset reports whether an asset metadata record represents a text document.
func IsTextAsset(meta archive.AssetMetadata) bool {
	if strings.EqualFold(meta.SourceType, "text") {
		return true
	}
	return archive.IsTextFile(meta.OriginalPath, meta.MimeType)
}

func stripUTF8BOM(raw []byte) []byte {
	return bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
}

func isCJKLike(r rune) bool {
	return unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r)
}

func countWordsCJK(s string) int {
	count := 0
	inWord := false
	for _, r := range s {
		if isCJKLike(r) {
			if inWord {
				count++
				inWord = false
			}
			count++
			continue
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
			inWord = true
		} else if inWord {
			count++
			inWord = false
		}
	}
	if inWord {
		count++
	}
	return count
}

func buildTextExcerpt(text, format string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := strings.Split(text, "\n")
	out := make([]string, 0, 12)
	inFence := false
	totalRunes := 0

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if format == "markdown" {
			if strings.HasPrefix(line, "```") || strings.HasPrefix(line, "~~~") {
				inFence = !inFence
				continue
			}
			if !inFence {
				line = strings.TrimLeft(line, "#")
				line = strings.TrimSpace(line)
				line = strings.TrimPrefix(line, "> ")
				line = strings.TrimPrefix(line, "- ")
				line = strings.TrimPrefix(line, "* ")
			}
		}
		if line == "" {
			continue
		}
		out = append(out, line)
		totalRunes += utf8.RuneCountInString(line) + 1
		if totalRunes >= maxExcerptRunes+40 || len(out) >= 10 {
			break
		}
	}
	joined := strings.Join(out, "\n")
	runes := []rune(joined)
	if len(runes) > maxExcerptRunes {
		return strings.TrimSpace(string(runes[:maxExcerptRunes])) + "…"
	}
	return joined
}

func AnalyzeText(raw []byte, filename, mimeType string) TextStats {
	clean := stripUTF8BOM(raw)
	text := string(clean)
	format := archive.TextFormat(filename, mimeType)

	norm := strings.ReplaceAll(text, "\r\n", "\n")
	norm = strings.ReplaceAll(norm, "\r", "\n")
	lineCount := 0
	if len(norm) > 0 {
		lineCount = strings.Count(norm, "\n") + 1
	}

	return TextStats{
		Format:    format,
		Excerpt:   buildTextExcerpt(norm, format),
		CharCount: utf8.RuneCountInString(norm),
		LineCount: lineCount,
		WordCount: countWordsCJK(norm),
	}
}

func applyTextExtra(extra map[string]any, stats TextStats) {
	if extra == nil {
		return
	}
	extra["text_format"] = stats.Format
	extra["text_excerpt"] = stats.Excerpt
	extra["text_char_count"] = stats.CharCount
	extra["text_line_count"] = stats.LineCount
	extra["text_word_count"] = stats.WordCount
}

func analyzeTextFile(absPath, filename, mimeType string) (TextStats, error) {
	f, err := os.Open(absPath)
	if err != nil {
		return TextStats{}, err
	}
	defer f.Close()
	// Read up to 4 MiB for accurate stats and preview excerpt without exhausting memory on giant logs.
	raw, err := io.ReadAll(io.LimitReader(f, 4*1024*1024))
	if err != nil {
		return TextStats{}, err
	}
	return AnalyzeText(raw, filename, mimeType), nil
}

type CreateTextInput struct {
	Title            string   `json:"title"`
	Content          string   `json:"content"`
	Format           string   `json:"format"` // "markdown" | "plain" | "json" | "yaml" | "toml"
	Filename         string   `json:"filename"`
	ArtistID         string   `json:"artist_id"`
	ArtistName       string   `json:"artist_name"`
	AgeRating        string   `json:"age_rating"`
	Visibility       string   `json:"visibility"`
	IsAIGenerated    *bool    `json:"is_ai_generated"`
	CanonicalTags    []string `json:"canonical_tags"`
	StorageStrategy  string   `json:"storage_strategy"`
	DuplicatePolicy  string   `json:"duplicate_policy"`
	UploaderUserID   string   `json:"-"`
	UploaderUsername string   `json:"-"`
}

func (s *Service) CreateTextAsset(ctx context.Context, in CreateTextInput) (AssetView, error) {
	if strings.TrimSpace(in.Content) == "" {
		return AssetView{}, errors.New("text content cannot be empty")
	}
	if len(in.Content) > MaxTextAssetBytes {
		return AssetView{}, fmt.Errorf("text content exceeds limit (%d MB)", MaxTextAssetBytes>>20)
	}
	format := strings.ToLower(strings.TrimSpace(in.Format))
	if format == "" {
		format = "markdown"
	}
	ext, _ := archive.TextExtensionForFormat(format)

	title := strings.TrimSpace(in.Title)
	filename := strings.TrimSpace(in.Filename)
	if filename == "" {
		stem := title
		if stem == "" {
			stem = "note_" + time.Now().UTC().Format("20060102_150405")
		}
		filename = archive.SafeReadableSegment(stem, 64) + ext
	} else if !archive.IsTextFile(filename, "") {
		filename = filename + ext
	}
	if title == "" {
		title = strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename))
	}

	dupPolicy := strings.TrimSpace(in.DuplicatePolicy)
	if dupPolicy == "" {
		dupPolicy = "skip"
	}

	return s.IngestLocalUpload(ctx, UploadInput{
		Reader:           strings.NewReader(in.Content),
		Filename:         filename,
		Title:            title,
		ArtistID:         in.ArtistID,
		ArtistName:       in.ArtistName,
		AgeRating:        in.AgeRating,
		Visibility:       in.Visibility,
		IsAIGenerated:    in.IsAIGenerated,
		CanonicalTags:    in.CanonicalTags,
		UploaderUserID:   in.UploaderUserID,
		UploaderUsername: in.UploaderUsername,
		StorageStrategy:  in.StorageStrategy,
		DuplicatePolicy:  dupPolicy,
		SkipTranscode:    true,
	})
}

type TextContentView struct {
	AssetKey  string `json:"asset_key"`
	Content   string `json:"content"`
	Format    string `json:"format"`
	MimeType  string `json:"mime_type"`
	FileSize  int64  `json:"file_size"`
	CharCount int    `json:"char_count"`
	LineCount int    `json:"line_count"`
	WordCount int    `json:"word_count"`
	Truncated bool   `json:"truncated"`
}

func (s *Service) GetAssetText(ctx context.Context, assetKey string) (TextContentView, error) {
	asset, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return TextContentView{}, err
	}
	if !IsTextAsset(asset.AssetMetadata) {
		return TextContentView{}, ErrNotTextAsset
	}
	absPath, _, err := s.ResolveLocalFilePath(ctx, assetKey, "original")
	if err != nil {
		return TextContentView{}, err
	}
	f, err := os.Open(absPath)
	if err != nil {
		return TextContentView{}, err
	}
	defer f.Close()

	raw, err := io.ReadAll(io.LimitReader(f, MaxInlineReadBytes+1))
	if err != nil {
		return TextContentView{}, err
	}
	truncated := false
	if len(raw) > MaxInlineReadBytes {
		truncated = true
		raw = raw[:MaxInlineReadBytes]
		// Ensure we don't slice in the middle of a multi-byte UTF-8 rune.
		for len(raw) > 0 && !utf8.Valid(raw[max(0, len(raw)-4):]) {
			raw = raw[:len(raw)-1]
		}
	}
	clean := stripUTF8BOM(raw)
	stats := AnalyzeText(clean, asset.OriginalPath, asset.MimeType)

	return TextContentView{
		AssetKey:  asset.AssetKey,
		Content:   string(clean),
		Format:    stats.Format,
		MimeType:  asset.MimeType,
		FileSize:  asset.FileSize,
		CharCount: stats.CharCount,
		LineCount: stats.LineCount,
		WordCount: stats.WordCount,
		Truncated: truncated,
	}, nil
}

type UpdateTextInput struct {
	Content string  `json:"content"`
	Title   *string `json:"title"`
	Format  *string `json:"format"`
}

func (s *Service) UpdateAssetText(ctx context.Context, assetKey string, in UpdateTextInput) (AssetView, error) {
	current, err := s.GetAsset(ctx, assetKey)
	if err != nil {
		return AssetView{}, err
	}
	if !IsTextAsset(current.AssetMetadata) {
		return AssetView{}, ErrNotTextAsset
	}
	if len(in.Content) > MaxTextAssetBytes {
		return AssetView{}, fmt.Errorf("text content exceeds limit (%d MB)", MaxTextAssetBytes>>20)
	}

	meta := current.AssetMetadata
	oldRelPath := meta.OriginalPath
	if in.Title != nil {
		if trimmed := strings.TrimSpace(*in.Title); trimmed != "" {
			meta.Title = trimmed
		}
	}

	baseStem := meta.OriginalFilename
	if strings.TrimSpace(baseStem) == "" {
		baseStem = strings.TrimSuffix(filepath.Base(meta.OriginalPath), filepath.Ext(meta.OriginalPath))
	}
	ext := strings.ToLower(filepath.Ext(meta.OriginalPath))
	if in.Format != nil && strings.TrimSpace(*in.Format) != "" {
		ext, _ = archive.TextExtensionForFormat(*in.Format)
	} else if ext == "" {
		ext, _ = archive.TextExtensionForFormat(archive.TextFormat(meta.OriginalPath, meta.MimeType))
	}
	filename := baseStem + ext

	creator := archive.CreatorDirSegment(meta.ArtistID, meta.ArtistName, meta.UploaderUsername)
	stored, err := s.Store.SaveOriginal(strings.NewReader(in.Content), meta.Source, creator, baseStem, filename)
	if err != nil {
		return AssetView{}, err
	}

	localAbs, err := archive.SafeJoinUnder(s.Store.Root, stored.RelPath)
	if err != nil {
		return AssetView{}, err
	}

	strategyName := strings.TrimSpace(meta.StorageStrategy)
	if strategyName == "" {
		strategyName = "local"
	}
	if s.Storage != nil && strategyName != "local" {
		if b, bErr := s.Storage.Backend(strategyName); bErr == nil && b.IsRemote() {
			if pushErr := s.Storage.PushLocalFile(ctx, strategyName, stored.RelPath, localAbs, stored.MimeType); pushErr != nil {
				return AssetView{}, fmt.Errorf("upload updated text to remote strategy %q: %w", strategyName, pushErr)
			}
			if !stored.Reused {
				_ = os.Remove(localAbs)
			}
		}
	}

	stats := AnalyzeText([]byte(in.Content), filename, stored.MimeType)
	if meta.Extra == nil {
		meta.Extra = map[string]any{}
	}
	applyTextExtra(meta.Extra, stats)

	now := time.Now().UTC()
	meta.OriginalPath = stored.RelPath
	meta.FileSHA256 = stored.SHA256
	meta.FileSize = stored.Size
	meta.MimeType = stored.MimeType
	meta.SourceType = "text"
	meta.SourceUpdatedAt = &now

	updated, err := s.UpsertAsset(ctx, meta, current.MetadataGroupKey)
	if err != nil {
		return AssetView{}, err
	}

	// Clean up obsolete local original file if path changed and no other asset references it.
	if oldRelPath != "" && oldRelPath != stored.RelPath && strategyName == "local" {
		var refs int64
		if qErr := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM assets WHERE original_path=$1`, oldRelPath).Scan(&refs); qErr == nil && refs == 0 {
			if oldAbs, jErr := archive.SafeJoinUnder(s.Store.Root, oldRelPath); jErr == nil {
				_ = os.Remove(oldAbs)
			}
		}
	}

	return updated, nil
}
