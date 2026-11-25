package archive

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"path"
	"path/filepath"
	"strings"
)

func CreatorDirSegment(artistID, artistName, uploaderUsername string) string {
	if s := SafeKeyPart(artistID); s != "" {
		return s
	}
	if s := SafeReadableSegment(artistName, 48); s != "" && s != "untitled" {
		return s
	}
	if s := SafeReadableSegment(uploaderUsername, 48); s != "" && s != "untitled" {
		return s
	}
	return "unknown"
}

func CleanExtension(filename, mimeType string) string {
	lower := strings.ToLower(strings.TrimSpace(filename))
	if strings.HasSuffix(lower, ".ugoira.zip") {
		return ".ugoira.zip"
	}
	ext := strings.ToLower(path.Ext(lower))
	if ext != "" && len(ext) <= 10 {
		valid := true
		for _, ch := range ext[1:] {
			if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
				valid = false
				break
			}
		}
		if valid {
			return ext
		}
	}
	switch strings.ToLower(strings.SplitN(mimeType, ";", 2)[0]) {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/avif":
		return ".avif"
	case "video/mp4":
		return ".mp4"
	case "video/webm":
		return ".webm"
	case "video/quicktime":
		return ".mov"
	case "application/zip":
		return ".zip"
	case "text/markdown":
		return ".md"
	case "text/plain":
		return ".txt"
	case "application/json":
		return ".json"
	case "text/yaml", "application/yaml", "application/x-yaml":
		return ".yaml"
	case "application/toml", "text/toml":
		return ".toml"
	case "text/csv":
		return ".csv"
	default:
		return ".bin"
	}
}

var textExtMime = map[string]string{
	".txt":      "text/plain; charset=utf-8",
	".md":       "text/markdown; charset=utf-8",
	".markdown": "text/markdown; charset=utf-8",
	".mdx":      "text/markdown; charset=utf-8",
	".rst":      "text/plain; charset=utf-8",
	".org":      "text/plain; charset=utf-8",
	".log":      "text/plain; charset=utf-8",
	".prompt":   "text/plain; charset=utf-8",
	".lrc":      "text/plain; charset=utf-8",
	".srt":      "text/plain; charset=utf-8",
	".vtt":      "text/vtt; charset=utf-8",
	".ini":      "text/plain; charset=utf-8",
	".conf":     "text/plain; charset=utf-8",
	".csv":      "text/csv; charset=utf-8",
	".tsv":      "text/tab-separated-values; charset=utf-8",
	".json":     "application/json; charset=utf-8",
	".yaml":     "text/yaml; charset=utf-8",
	".yml":      "text/yaml; charset=utf-8",
	".toml":     "application/toml; charset=utf-8",
}

// IsTextFile reports whether the given filename or MIME type represents a supported text document asset.
func IsTextFile(filename, mimeType string) bool {
	ext := strings.ToLower(path.Ext(strings.TrimSpace(filename)))
	if _, ok := textExtMime[ext]; ok {
		return true
	}
	baseMime := strings.ToLower(strings.TrimSpace(strings.SplitN(mimeType, ";", 2)[0]))
	if strings.HasPrefix(baseMime, "text/") && baseMime != "text/html" {
		return true
	}
	switch baseMime {
	case "application/json", "application/yaml", "application/x-yaml", "application/toml":
		return true
	}
	return false
}

// TextFormat returns a normalized UI format label ("markdown", "plain", "json", "yaml", "toml", "csv").
func TextFormat(filename, mimeType string) string {
	ext := strings.ToLower(path.Ext(strings.TrimSpace(filename)))
	switch ext {
	case ".md", ".markdown", ".mdx":
		return "markdown"
	case ".json":
		return "json"
	case ".yaml", ".yml":
		return "yaml"
	case ".toml":
		return "toml"
	case ".csv", ".tsv":
		return "csv"
	}
	baseMime := strings.ToLower(strings.TrimSpace(strings.SplitN(mimeType, ";", 2)[0]))
	switch baseMime {
	case "text/markdown":
		return "markdown"
	case "application/json":
		return "json"
	case "text/yaml", "application/yaml", "application/x-yaml":
		return "yaml"
	case "application/toml", "text/toml":
		return "toml"
	case "text/csv", "text/tab-separated-values":
		return "csv"
	default:
		return "plain"
	}
}

// TextExtensionForFormat maps a user-chosen text format to canonical extension and MIME type.
func TextExtensionForFormat(format string) (string, string) {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "markdown", "md":
		return ".md", "text/markdown; charset=utf-8"
	case "json":
		return ".json", "application/json; charset=utf-8"
	case "yaml", "yml":
		return ".yaml", "text/yaml; charset=utf-8"
	case "toml":
		return ".toml", "application/toml; charset=utf-8"
	default:
		return ".txt", "text/plain; charset=utf-8"
	}
}

// BuildOriginalRelPath constructs the human-readable short-hash archival path:
// original/<source>/<creator>/<readable_stem>_<shaPrefix><ext>
func BuildOriginalRelPath(source, creator, readableStem, sha256Hex, ext string, hashLen int) string {
	s := SafeKeyPart(strings.ToLower(source))
	if s == "" {
		s = "upload"
	}
	c := SafeReadableSegment(creator, 48)
	stem := SafeReadableSegment(readableStem, 80)
	if hashLen <= 0 {
		hashLen = 8
	}
	sha := strings.ToLower(strings.TrimSpace(sha256Hex))
	if len(sha) > hashLen {
		sha = sha[:hashLen]
	}
	if ext == "" {
		ext = ".bin"
	}
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	filename := fmt.Sprintf("%s_%s%s", stem, sha, ext)
	return path.Join("original", s, c, filename)
}

func SafeJoinUnder(root, rel string) (string, error) {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	cleaned := filepath.Clean(filepath.FromSlash(strings.TrimPrefix(rel, "/")))
	candidate := filepath.Join(absRoot, cleaned)
	relCheck, err := filepath.Rel(absRoot, candidate)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		return "", errors.New("path escapes storage root")
	}
	return candidate, nil
}

type ImageProbe struct {
	Width    int
	Height   int
	MimeType string
}

// ProbeImageHeader reads image dimensions & MIME from header bytes only
// without decoding the full pixel buffer into memory.
func ProbeImageHeader(header []byte, filename string) ImageProbe {
	mimeType := http.DetectContentType(header)
	lower := strings.ToLower(strings.TrimSpace(filename))
	if strings.HasSuffix(lower, ".ugoira.zip") {
		return ImageProbe{MimeType: "application/zip"}
	}
	if w, h, ok := probeWebP(header); ok {
		return ImageProbe{Width: w, Height: h, MimeType: "image/webp"}
	}
	// Detect ISO BMFF containers (MP4 / MOV / AVIF) via the ftyp box at offset 4.
	if len(header) >= 12 && string(header[4:8]) == "ftyp" {
		brand := string(header[8:12])
		switch {
		case brand == "avif" || brand == "avis":
			return ImageProbe{MimeType: "image/avif"}
		case brand == "qt  ":
			return ImageProbe{MimeType: "video/quicktime"}
		default:
			return ImageProbe{MimeType: "video/mp4"}
		}
	}
	// Detect WebM / Matroska via EBML header.
	if len(header) >= 4 && header[0] == 0x1a && header[1] == 0x45 && header[2] == 0xdf && header[3] == 0xa3 {
		if strings.HasSuffix(lower, ".mkv") {
			return ImageProbe{MimeType: "video/x-matroska"}
		}
		return ImageProbe{MimeType: "video/webm"}
	}
	if cfg, format, err := image.DecodeConfig(bytes.NewReader(header)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
		switch format {
		case "png":
			mimeType = "image/png"
		case "jpeg":
			mimeType = "image/jpeg"
		case "gif":
			mimeType = "image/gif"
		}
		return ImageProbe{Width: cfg.Width, Height: cfg.Height, MimeType: mimeType}
	}
	if mapped, ok := textExtMime[path.Ext(lower)]; ok {
		return ImageProbe{MimeType: mapped}
	}
	if mimeType == "application/octet-stream" {
		switch path.Ext(lower) {
		case ".mp4", ".m4v":
			mimeType = "video/mp4"
		case ".webm":
			mimeType = "video/webm"
		case ".mov":
			mimeType = "video/quicktime"
		case ".avif":
			mimeType = "image/avif"
		case ".webp":
			mimeType = "image/webp"
		}
	}
	return ImageProbe{MimeType: mimeType}
}

func probeWebP(b []byte) (int, int, bool) {
	if len(b) < 30 || string(b[0:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunk := string(b[12:16])
	switch chunk {
	case "VP8X":
		if len(b) < 30 {
			return 0, 0, false
		}
		w := 1 + int(b[24]) | int(b[25])<<8 | int(b[26])<<16
		h := 1 + int(b[27]) | int(b[28])<<8 | int(b[29])<<16
		return w, h, w > 0 && h > 0
	case "VP8 ":
		if len(b) < 30 || b[23] != 0x9d || b[24] != 0x01 || b[25] != 0x2a {
			return 0, 0, false
		}
		w := int(binary.LittleEndian.Uint16(b[26:28]) & 0x3fff)
		h := int(binary.LittleEndian.Uint16(b[28:30]) & 0x3fff)
		return w, h, w > 0 && h > 0
	case "VP8L":
		if len(b) < 25 || b[20] != 0x2f {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(b[21:25])
		w := int(bits&0x3fff) + 1
		h := int((bits>>14)&0x3fff) + 1
		return w, h, w > 0 && h > 0
	}
	return 0, 0, false
}

func ReadHeaderPrefix(r io.Reader, n int) ([]byte, error) {
	if n <= 0 {
		n = 64 * 1024
	}
	buf := make([]byte, n)
	readN, err := io.ReadFull(r, buf)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, err
	}
	return buf[:readN], nil
}
