package exif

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

type CameraInfo struct {
	Make  string `json:"make,omitempty"`
	Model string `json:"model,omitempty"`
}

type GPSInfo struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

type AIGenerationInfo struct {
	Engine         string            `json:"engine"` // "sd_a1111" | "novelai" | "comfyui"
	Prompt         string            `json:"prompt,omitempty"`
	NegativePrompt string            `json:"negative_prompt,omitempty"`
	Parameters     map[string]string `json:"parameters,omitempty"`
	Raw            string            `json:"raw,omitempty"`
}

type Result struct {
	CapturedAt         *time.Time        `json:"captured_at,omitempty"`
	CapturedAtSource   string            `json:"captured_at_source,omitempty"`
	TimezoneSource     string            `json:"timezone_source,omitempty"`
	Camera             *CameraInfo       `json:"camera,omitempty"`
	GPS                *GPSInfo          `json:"gps,omitempty"`
	AIGeneration       *AIGenerationInfo `json:"ai_generation,omitempty"`
	TextChunks         map[string]string `json:"text_chunks,omitempty"`
}

func (r Result) MergeIntoExtra(extra map[string]any) {
	if extra == nil {
		return
	}
	if r.Camera != nil && (r.Camera.Make != "" || r.Camera.Model != "") {
		extra["camera"] = map[string]string{"make": r.Camera.Make, "model": r.Camera.Model}
	}
	if r.GPS != nil {
		extra["gps"] = map[string]float64{"latitude": r.GPS.Latitude, "longitude": r.GPS.Longitude}
	}
	if r.CapturedAt != nil && !r.CapturedAt.IsZero() {
		extra["captured_at"] = r.CapturedAt.UTC().Format(time.RFC3339Nano)
		if r.CapturedAtSource != "" {
			extra["captured_at_source"] = r.CapturedAtSource
		}
		if r.TimezoneSource != "" {
			extra["captured_at_timezone_source"] = r.TimezoneSource
		}
	}
	if r.AIGeneration != nil {
		extra["ai_generation"] = r.AIGeneration
	}
}

var offsetTZRe = regexp.MustCompile(`^([+-])(\d{2}):(\d{2})$`)

func ParseTimezone(value string) *time.Location {
	v := strings.TrimSpace(value)
	if v == "" || strings.EqualFold(v, "UTC") {
		return time.UTC
	}
	if m := offsetTZRe.FindStringSubmatch(v); m != nil {
		h, _ := strconv.Atoi(m[2])
		min, _ := strconv.Atoi(m[3])
		if h <= 23 && min <= 59 {
			sec := (h*60 + min) * 60
			if m[1] == "-" {
				sec = -sec
			}
			return time.FixedZone(v, sec)
		}
	}
	if loc, err := time.LoadLocation(v); err == nil {
		return loc
	}
	return time.UTC
}

func ExtractFile(path string, defaultTZ string) Result {
	f, err := os.Open(path)
	if err != nil {
		return Result{}
	}
	defer f.Close()
	// Metadata chunks live near the beginning/headers; cap read to 16 MiB for safety.
	data, err := io.ReadAll(io.LimitReader(f, 16<<20))
	if err != nil || len(data) < 12 {
		return Result{}
	}
	return ExtractBytes(data, defaultTZ)
}

func ExtractBytes(data []byte, defaultTZ string) Result {
	var res Result
	loc := ParseTimezone(defaultTZ)

	switch {
	case len(data) >= 8 && bytes.Equal(data[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		parsePNG(data, loc, &res)
	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		parseJPEG(data, loc, &res)
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		parseWebP(data, loc, &res)
	}
	return res
}

// ==================== PNG Chunks (tEXt, zTXt, iTXt, eXIf) ====================

func parsePNG(data []byte, defaultLoc *time.Location, res *Result) {
	chunks := make(map[string]string)
	pos := 8
	for pos+12 <= len(data) {
		length := int(binary.BigEndian.Uint32(data[pos : pos+4]))
		ctype := string(data[pos+4 : pos+8])
		pos += 8
		if length < 0 || pos+length+4 > len(data) {
			break
		}
		payload := data[pos : pos+length]
		pos += length + 4 // skip CRC

		switch ctype {
		case "tEXt":
			if nul := bytes.IndexByte(payload, 0); nul > 0 {
				k := string(payload[:nul])
				v := string(payload[nul+1:])
				chunks[k] = v
			}
		case "zTXt":
			if nul := bytes.IndexByte(payload, 0); nul > 0 && nul+2 <= len(payload) && payload[nul+1] == 0 {
				k := string(payload[:nul])
				if raw, err := inflateZlib(payload[nul+2:], 4<<20); err == nil {
					chunks[k] = string(raw)
				}
			}
		case "iTXt":
			if k, v, ok := parseITXt(payload); ok {
				chunks[k] = v
			}
		case "eXIf":
			parseTIFF(payload, defaultLoc, res)
		case "IEND":
			pos = len(data)
		}
	}
	if len(chunks) > 0 {
		res.TextChunks = chunks
		if ai := parseAIFromTextChunks(chunks); ai != nil {
			res.AIGeneration = ai
		}
	}
}

func parseITXt(payload []byte) (string, string, bool) {
	nul := bytes.IndexByte(payload, 0)
	if nul <= 0 || nul+3 > len(payload) {
		return "", "", false
	}
	key := string(payload[:nul])
	compFlag := payload[nul+1]
	compMethod := payload[nul+2]
	rest := payload[nul+3:]
	// Skip language tag + NUL + translated keyword + NUL
	idx1 := bytes.IndexByte(rest, 0)
	if idx1 < 0 {
		return "", "", false
	}
	rest = rest[idx1+1:]
	idx2 := bytes.IndexByte(rest, 0)
	if idx2 < 0 {
		return "", "", false
	}
	textBytes := rest[idx2+1:]
	if compFlag == 1 && compMethod == 0 {
		raw, err := inflateZlib(textBytes, 4<<20)
		if err != nil {
			return "", "", false
		}
		return key, string(raw), true
	}
	return key, string(textBytes), true
}

func inflateZlib(src []byte, maxBytes int64) ([]byte, error) {
	zr, err := zlib.NewReader(bytes.NewReader(src))
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	return io.ReadAll(io.LimitReader(zr, maxBytes))
}

func parseAIFromTextChunks(chunks map[string]string) *AIGenerationInfo {
	// 1. Stable Diffusion Automatic1111 "parameters"
	if params, ok := chunks["parameters"]; ok && strings.TrimSpace(params) != "" {
		return parseSDA1111(params)
	}
	// 2. NovelAI ("Software": "NovelAI" or Comment JSON with "uc" + "steps")
	if strings.Contains(strings.ToLower(chunks["Software"]), "novelai") || strings.Contains(strings.ToLower(chunks["Source"]), "novelai") {
		info := &AIGenerationInfo{
			Engine:     "novelai",
			Prompt:     strings.TrimSpace(chunks["Description"]),
			Parameters: map[string]string{},
			Raw:        chunks["Comment"],
		}
		if comment := strings.TrimSpace(chunks["Comment"]); comment != "" {
			var obj map[string]any
			if json.Unmarshal([]byte(comment), &obj) == nil {
				if p, ok := obj["prompt"].(string); ok && p != "" {
					info.Prompt = p
				}
				if uc, ok := obj["uc"].(string); ok && uc != "" {
					info.NegativePrompt = uc
				}
				for _, k := range []string{"steps", "scale", "seed", "sampler", "strength", "noise"} {
					if v, exists := obj[k]; exists {
						info.Parameters[k] = jsonScalar(v)
					}
				}
			}
		}
		return info
	}
	// 3. ComfyUI ("prompt" + "workflow" JSON)
	if pRaw, ok := chunks["prompt"]; ok && strings.HasPrefix(strings.TrimSpace(pRaw), "{") {
		if _, hasWF := chunks["workflow"]; hasWF || strings.Contains(pRaw, `"class_type"`) {
			return &AIGenerationInfo{
				Engine: "comfyui",
				Raw:    truncateString(pRaw, 8000),
			}
		}
	}
	return nil
}

func parseSDA1111(raw string) *AIGenerationInfo {
	text := strings.TrimSpace(raw)
	if text == "" {
		return nil
	}
	info := &AIGenerationInfo{
		Engine:     "sd_a1111",
		Parameters: map[string]string{},
		Raw:        truncateString(text, 8000),
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	var promptLines, negLines []string
	var paramLine string
	inNeg := false
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if i == len(lines)-1 && strings.Contains(trimmed, "Steps:") {
			paramLine = trimmed
			break
		}
		if strings.HasPrefix(trimmed, "Negative prompt:") {
			inNeg = true
			rest := strings.TrimSpace(strings.TrimPrefix(trimmed, "Negative prompt:"))
			if rest != "" {
				negLines = append(negLines, rest)
			}
			continue
		}
		if inNeg {
			negLines = append(negLines, line)
		} else {
			promptLines = append(promptLines, line)
		}
	}
	info.Prompt = strings.TrimSpace(strings.Join(promptLines, "\n"))
	info.NegativePrompt = strings.TrimSpace(strings.Join(negLines, "\n"))
	if paramLine != "" {
		for _, pair := range strings.Split(paramLine, ",") {
			if idx := strings.IndexByte(pair, ':'); idx > 0 {
				k := strings.TrimSpace(pair[:idx])
				v := strings.TrimSpace(pair[idx+1:])
				if k != "" && v != "" {
					info.Parameters[k] = v
				}
			}
		}
	}
	return info
}

func jsonScalar(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(x)
	default:
		b, _ := json.Marshal(x)
		return string(b)
	}
}

func truncateString(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "…"
}

// ==================== JPEG & WebP EXIF ====================

func parseJPEG(data []byte, defaultLoc *time.Location, res *Result) {
	pos := 2
	for pos+4 <= len(data) {
		if data[pos] != 0xFF {
			break
		}
		for pos < len(data) && data[pos] == 0xFF {
			pos++
		}
		if pos >= len(data) {
			break
		}
		marker := data[pos]
		pos++
		if marker == 0xDA || marker == 0xD9 { // SOS / EOI
			break
		}
		if pos+2 > len(data) {
			break
		}
		segLen := int(binary.BigEndian.Uint16(data[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(data) {
			break
		}
		payload := data[pos+2 : pos+segLen]
		pos += segLen

		if marker == 0xE1 && len(payload) > 6 && string(payload[:6]) == "Exif\x00\x00" {
			parseTIFF(payload[6:], defaultLoc, res)
			return
		}
	}
}

func parseWebP(data []byte, defaultLoc *time.Location, res *Result) {
	pos := 12
	for pos+8 <= len(data) {
		fourCC := string(data[pos : pos+4])
		size := int(binary.LittleEndian.Uint32(data[pos+4 : pos+8]))
		pos += 8
		if size < 0 || pos+size > len(data) {
			break
		}
		payload := data[pos : pos+size]
		pos += size
		if size%2 == 1 {
			pos++
		}
		if fourCC == "EXIF" {
			if len(payload) > 6 && string(payload[:6]) == "Exif\x00\x00" {
				payload = payload[6:]
			}
			parseTIFF(payload, defaultLoc, res)
			return
		}
	}
}

func parseTIFF(tiff []byte, defaultLoc *time.Location, res *Result) {
	if len(tiff) < 8 {
		return
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return
	}
	if order.Uint16(tiff[2:4]) != 42 {
		return
	}
	ifd0Offset := int(order.Uint32(tiff[4:8]))
	ifd0 := readIFD(tiff, order, ifd0Offset)

	makeStr := cleanASCII(ifd0[0x010F])
	modelStr := cleanASCII(ifd0[0x0110])
	if makeStr != "" || modelStr != "" {
		res.Camera = &CameraInfo{Make: makeStr, Model: modelStr}
	}

	var exifIFD, gpsIFD map[uint16][]byte
	if raw, ok := ifd0[0x8769]; ok && len(raw) >= 4 {
		exifIFD = readIFD(tiff, order, int(order.Uint32(raw[:4])))
	}
	if raw, ok := ifd0[0x8825]; ok && len(raw) >= 4 {
		gpsIFD = readIFD(tiff, order, int(order.Uint32(raw[:4])))
	}

	// Capture time priority: DateTimeOriginal -> DateTimeDigitized -> DateTime
	type dtCandidate struct {
		source    string
		dtBytes   []byte
		offBytes  []byte
	}
	cands := []dtCandidate{
		{"exif:DateTimeOriginal", exifIFD[0x9003], exifIFD[0x9011]},
		{"exif:DateTimeDigitized", exifIFD[0x9004], exifIFD[0x9012]},
		{"exif:DateTime", ifd0[0x0132], exifIFD[0x9010]},
	}
	for _, c := range cands {
		dtStr := cleanASCII(c.dtBytes)
		if dtStr == "" {
			continue
		}
		parsed, err := time.Parse("2006:01:02 15:04:05", dtStr)
		if err != nil {
			continue
		}
		loc := defaultLoc
		tzSource := "configured_default"
		if off := cleanASCII(c.offBytes); offsetTZRe.MatchString(off) {
			loc = ParseTimezone(off)
			tzSource = "exif_offset"
		}
		t := time.Date(parsed.Year(), parsed.Month(), parsed.Day(), parsed.Hour(), parsed.Minute(), parsed.Second(), 0, loc).UTC()
		res.CapturedAt = &t
		res.CapturedAtSource = c.source
		res.TimezoneSource = tzSource
		break
	}

	// GPS coordinates
	if len(gpsIFD) > 0 {
		lat, okLat := parseGPSCoord(gpsIFD[0x0002], cleanASCII(gpsIFD[0x0001]), "N", "S", 90, order)
		lon, okLon := parseGPSCoord(gpsIFD[0x0004], cleanASCII(gpsIFD[0x0003]), "E", "W", 180, order)
		if okLat && okLon {
			res.GPS = &GPSInfo{Latitude: lat, Longitude: lon}
		}
	}

	// UserComment for SD A1111 prompts stored in JPEG/WebP
	if ucRaw, ok := exifIFD[0x9286]; ok && len(ucRaw) > 8 && res.AIGeneration == nil {
		comment := decodeUserComment(ucRaw, order)
		if strings.Contains(comment, "Steps:") || strings.Contains(comment, "Negative prompt:") {
			res.AIGeneration = parseSDA1111(comment)
		}
	}
}

func readIFD(tiff []byte, order binary.ByteOrder, offset int) map[uint16][]byte {
	out := make(map[uint16][]byte)
	if offset < 0 || offset+2 > len(tiff) {
		return out
	}
	count := int(order.Uint16(tiff[offset : offset+2]))
	if count <= 0 || count > 256 {
		return out
	}
	pos := offset + 2
	for i := 0; i < count && pos+12 <= len(tiff); i++ {
		tag := order.Uint16(tiff[pos : pos+2])
		typ := order.Uint16(tiff[pos+2 : pos+4])
		num := int(order.Uint32(tiff[pos+4 : pos+8]))
		valField := tiff[pos+8 : pos+12]
		pos += 12

		unitSize := tiffTypeSize(typ)
		if unitSize == 0 || num <= 0 || num > 1<<20 {
			continue
		}
		totalBytes := unitSize * num
		if totalBytes <= 4 {
			out[tag] = valField[:totalBytes]
		} else {
			valOffset := int(order.Uint32(valField))
			if valOffset >= 0 && valOffset+totalBytes <= len(tiff) {
				out[tag] = tiff[valOffset : valOffset+totalBytes]
			}
		}
	}
	return out
}

func tiffTypeSize(typ uint16) int {
	switch typ {
	case 1, 2, 6, 7:
		return 1
	case 3, 8:
		return 2
	case 4, 9, 11:
		return 4
	case 5, 10, 12:
		return 8
	default:
		return 0
	}
}

func cleanASCII(b []byte) string {
	return strings.TrimSpace(strings.Trim(string(b), "\x00 "))
}

func parseGPSCoord(raw []byte, ref, posRef, negRef string, limit float64, order binary.ByteOrder) (float64, bool) {
	if len(raw) < 24 {
		return 0, false
	}
	ref = strings.ToUpper(strings.TrimSpace(ref))
	if ref != posRef && ref != negRef {
		return 0, false
	}
	readRat := func(off int) (float64, bool) {
		num := order.Uint32(raw[off : off+4])
		den := order.Uint32(raw[off+4 : off+8])
		if den == 0 {
			return 0, false
		}
		v := float64(num) / float64(den)
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	}
	d, ok1 := readRat(0)
	m, ok2 := readRat(8)
	s, ok3 := readRat(16)
	if !ok1 || !ok2 || !ok3 || d < 0 || d > limit || m < 0 || m >= 60 || s < 0 || s >= 60 {
		return 0, false
	}
	val := d + m/60.0 + s/3600.0
	if val > limit {
		return 0, false
	}
	if ref == negRef {
		val = -val
	}
	return val, true
}

func decodeUserComment(raw []byte, order binary.ByteOrder) string {
	if len(raw) <= 8 {
		return ""
	}
	prefix := string(raw[:8])
	body := raw[8:]
	switch {
	case strings.HasPrefix(prefix, "ASCII"):
		return cleanASCII(body)
	case strings.HasPrefix(prefix, "UNICODE"):
		if len(body) < 2 {
			return ""
		}
		// Check BOM or fall back to TIFF endianness
		bo := order
		if body[0] == 0xFE && body[1] == 0xFF {
			bo = binary.BigEndian
			body = body[2:]
		} else if body[0] == 0xFF && body[1] == 0xFE {
			bo = binary.LittleEndian
			body = body[2:]
		} else if len(body) >= 2 && body[0] == 0x00 && body[1] != 0x00 {
			bo = binary.BigEndian
		} else if len(body) >= 2 && body[0] != 0x00 && body[1] == 0x00 {
			bo = binary.LittleEndian
		}
		u16 := make([]uint16, 0, len(body)/2)
		for i := 0; i+1 < len(body); i += 2 {
			v := bo.Uint16(body[i : i+2])
			if v == 0 {
				break
			}
			u16 = append(u16, v)
		}
		return strings.TrimSpace(string(utf16.Decode(u16)))
	default:
		return cleanASCII(raw)
	}
}
