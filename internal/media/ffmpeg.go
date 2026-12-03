package media

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	MaxZipFrames            = 600
	MaxZipSingleFrameBytes  = 64 << 20
	MaxZipUncompressedBytes = 512 << 20
	DefaultJobTimeout       = 5 * time.Minute
)

type FFmpegStatus struct {
	Available bool   `json:"available"`
	Path      string `json:"path,omitempty"`
	Version   string `json:"version,omitempty"`
}

func DiscoverFFmpeg(configuredPath, storageRoot string) FFmpegStatus {
	candidates := []string{}
	if p := strings.TrimSpace(configuredPath); p != "" {
		candidates = append(candidates, p)
	}
	exeName := "ffmpeg"
	if runtime.GOOS == "windows" {
		exeName = "ffmpeg.exe"
	}
	if storageRoot != "" {
		candidates = append(candidates, filepath.Join(storageRoot, "tools", exeName))
	}
	if found, err := exec.LookPath("ffmpeg"); err == nil {
		candidates = append(candidates, found)
	}

	for _, cand := range candidates {
		if cand == "" {
			continue
		}
		if info, err := os.Stat(cand); err != nil || info.IsDir() {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		out, err := exec.CommandContext(ctx, cand, "-version").Output()
		cancel()
		if err != nil {
			continue
		}
		firstLine := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
		return FFmpegStatus{
			Available: true,
			Path:      cand,
			Version:   firstLine,
		}
	}
	return FFmpegStatus{Available: false}
}

type UgoiraFrame struct {
	File  string `json:"file"`
	Delay int    `json:"delay"` // milliseconds
}

type TranscodeOptions struct {
	FFmpegPath     string
	StorageRoot    string
	PreviewMaxEdge int
	ThumbMaxEdge   int
	TargetFormat   string // "auto" | "avif" | "webp"
	KeepUgoiraZip  bool
	Timeout        time.Duration
}

type TranscodeResult struct {
	PreviewRelPath string
	ThumbRelPath   string
}

func (o TranscodeOptions) timeout() time.Duration {
	if o.Timeout > 0 {
		return o.Timeout
	}
	return DefaultJobTimeout
}

func atomicFFmpegOutput(dstAbs string, encode func(tmpAbs string) error) error {
	dir := filepath.Dir(dstAbs)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmpAbs := filepath.Join(dir, fmt.Sprintf(".tmp_%d_%s", time.Now().UnixNano(), filepath.Base(dstAbs)))
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpAbs)
		}
	}()
	if err := encode(tmpAbs); err != nil {
		return err
	}
	info, err := os.Stat(tmpAbs)
	if err != nil {
		return fmt.Errorf("transcode output missing: %w", err)
	}
	if info.Size() == 0 {
		return errors.New("transcode produced empty output file")
	}
	if err := os.Rename(tmpAbs, dstAbs); err != nil {
		_ = os.Remove(dstAbs)
		if err2 := os.Rename(tmpAbs, dstAbs); err2 != nil {
			return err2
		}
	}
	cleanup = false
	return nil
}

func IsVideoFile(filenameOrPath, mimeType string) bool {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(mimeType)), "video/") {
		return true
	}
	ext := strings.ToLower(path.Ext(strings.TrimSpace(filepath.ToSlash(filenameOrPath))))
	switch ext {
	case ".mp4", ".m4v", ".webm", ".mov", ".mkv", ".avi", ".ogv":
		return true
	}
	return false
}

type VideoInfo struct {
	Width       int
	Height      int
	DurationSec float64
	Codec       string
}

func discoverFFprobe(ffmpegPath string) string {
	exeName := "ffprobe"
	if runtime.GOOS == "windows" {
		exeName = "ffprobe.exe"
	}
	if ffmpegPath != "" {
		sibling := filepath.Join(filepath.Dir(ffmpegPath), exeName)
		if info, err := os.Stat(sibling); err == nil && !info.IsDir() {
			return sibling
		}
	}
	if found, err := exec.LookPath("ffprobe"); err == nil {
		return found
	}
	return ""
}

// ProbeVideoInfo inspects video stream dimensions and duration via ffprobe.
func ProbeVideoInfo(ctx context.Context, ffmpegPath, srcAbsPath string) (VideoInfo, error) {
	probeBin := discoverFFprobe(ffmpegPath)
	if probeBin == "" {
		return VideoInfo{}, errors.New("ffprobe not available")
	}
	tctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(tctx, probeBin,
		"-v", "error",
		"-select_streams", "v:0",
		"-show_entries", "stream=width,height,codec_name,duration,tags:stream_side_data=rotation:format=duration",
		"-of", "json",
		srcAbsPath,
	).Output()
	if err != nil {
		return VideoInfo{}, err
	}
	var parsed struct {
		Streams []struct {
			Width        int               `json:"width"`
			Height       int               `json:"height"`
			CodecName    string            `json:"codec_name"`
			Duration     string            `json:"duration"`
			Tags         map[string]string `json:"tags"`
			SideDataList []struct {
				Rotation int `json:"rotation"`
			} `json:"side_data_list"`
		} `json:"streams"`
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil || len(parsed.Streams) == 0 {
		return VideoInfo{}, errors.New("no video stream found")
	}
	st := parsed.Streams[0]
	w, h := st.Width, st.Height
	rotate := 0
	if rawRot := strings.TrimSpace(st.Tags["rotate"]); rawRot != "" {
		rotate, _ = strconv.Atoi(rawRot)
	}
	for _, sd := range st.SideDataList {
		if sd.Rotation != 0 {
			rotate = sd.Rotation
		}
	}
	if rotate < 0 {
		rotate = -rotate
	}
	if rotate%180 == 90 {
		w, h = h, w
	}
	var dur float64
	if st.Duration != "" {
		dur, _ = strconv.ParseFloat(st.Duration, 64)
	}
	if dur <= 0 && parsed.Format.Duration != "" {
		dur, _ = strconv.ParseFloat(parsed.Format.Duration, 64)
	}
	return VideoInfo{
		Width:       w,
		Height:      h,
		DurationSec: dur,
		Codec:       st.CodecName,
	}, nil
}

func runFFmpeg(ctx context.Context, ffmpegPath string, timeout time.Duration, args ...string) error {
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(tctx, ffmpegPath, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if len(msg) > 500 {
			msg = msg[len(msg)-500:]
		}
		return fmt.Errorf("ffmpeg failed: %w (%s)", err, msg)
	}
	return nil
}

func cacheRelBase(originalRelPath string) string {
	cleaned := strings.TrimPrefix(path.Clean("/"+strings.TrimPrefix(filepath.ToSlash(originalRelPath), "/")), "/")
	cleaned = strings.TrimPrefix(cleaned, "original/")
	if strings.HasSuffix(strings.ToLower(cleaned), ".ugoira.zip") {
		return cleaned[:len(cleaned)-len(".ugoira.zip")]
	}
	ext := path.Ext(cleaned)
	if ext != "" {
		return strings.TrimSuffix(cleaned, ext)
	}
	return cleaned
}

func TranscodeStaticImage(ctx context.Context, srcAbsPath, originalRelPath string, opts TranscodeOptions) (TranscodeResult, error) {
	if opts.FFmpegPath == "" {
		return TranscodeResult{}, errors.New("ffmpeg is not available")
	}
	if opts.PreviewMaxEdge <= 0 {
		opts.PreviewMaxEdge = 1800
	}
	if opts.ThumbMaxEdge <= 0 {
		opts.ThumbMaxEdge = 420
	}
	format := strings.ToLower(strings.TrimSpace(opts.TargetFormat))
	if format == "" || format == "auto" {
		format = "avif"
	}
	if format != "avif" && format != "webp" {
		return TranscodeResult{}, fmt.Errorf("unsupported target format %q", format)
	}

	base := cacheRelBase(originalRelPath)
	previewRel := path.Join("preview", base+"."+format)
	thumbRel := path.Join("thumbs", base+"."+format)
	previewAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(previewRel))
	thumbAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(thumbRel))

	if err := os.MkdirAll(filepath.Dir(previewAbs), 0o755); err != nil {
		return TranscodeResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(thumbAbs), 0o755); err != nil {
		return TranscodeResult{}, err
	}

	encodeOne := func(dst string, maxEdge int, codecFmt string) error {
		vf := fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", maxEdge, maxEdge)
		return atomicFFmpegOutput(dst, func(tmpAbs string) error {
			args := []string{"-hide_banner", "-loglevel", "error", "-y", "-i", srcAbsPath, "-frames:v", "1", "-vf", vf}
			if codecFmt == "avif" {
				args = append(args, "-c:v", "libaom-av1", "-still-picture", "1", "-crf", "30", "-b:v", "0", "-cpu-used", "6", tmpAbs)
			} else {
				args = append(args, "-c:v", "libwebp", "-quality", "80", tmpAbs)
			}
			return runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(), args...)
		})
	}

	// If AVIF encoder isn't compiled into the system ffmpeg and target was "auto", gracefully fall back to WebP.
	if err := encodeOne(previewAbs, opts.PreviewMaxEdge, format); err != nil {
		if opts.TargetFormat == "auto" && format == "avif" {
			format = "webp"
			previewRel = path.Join("preview", base+".webp")
			thumbRel = path.Join("thumbs", base+".webp")
			previewAbs = filepath.Join(opts.StorageRoot, filepath.FromSlash(previewRel))
			thumbAbs = filepath.Join(opts.StorageRoot, filepath.FromSlash(thumbRel))
			if err2 := encodeOne(previewAbs, opts.PreviewMaxEdge, "webp"); err2 != nil {
				return TranscodeResult{}, err2
			}
		} else {
			return TranscodeResult{}, err
		}
	}
	if err := encodeOne(thumbAbs, opts.ThumbMaxEdge, format); err != nil {
		return TranscodeResult{}, err
	}
	return TranscodeResult{PreviewRelPath: previewRel, ThumbRelPath: thumbRel}, nil
}

func TranscodeAnimated(ctx context.Context, srcAbsPath, originalRelPath string, opts TranscodeOptions) (TranscodeResult, error) {
	if opts.FFmpegPath == "" {
		return TranscodeResult{}, errors.New("ffmpeg is not available")
	}
	if strings.EqualFold(opts.TargetFormat, "avif") {
		return TranscodeResult{}, errors.New("animated assets do not support static AVIF target; use auto or webp")
	}
	if opts.PreviewMaxEdge <= 0 {
		opts.PreviewMaxEdge = 1800
	}
	if opts.ThumbMaxEdge <= 0 {
		opts.ThumbMaxEdge = 420
	}

	base := cacheRelBase(originalRelPath)
	previewRel := path.Join("preview", base+".webp")
	thumbRel := path.Join("thumbs", base+".webp")
	previewAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(previewRel))
	thumbAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(thumbRel))
	if err := os.MkdirAll(filepath.Dir(previewAbs), 0o755); err != nil {
		return TranscodeResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(thumbAbs), 0o755); err != nil {
		return TranscodeResult{}, err
	}

	// Generate static thumbnail first so gallery tiles appear immediately.
	vfThumb := fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", opts.ThumbMaxEdge, opts.ThumbMaxEdge)
	if err := atomicFFmpegOutput(thumbAbs, func(tmpAbs string) error {
		return runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
			"-hide_banner", "-loglevel", "error", "-y", "-i", srcAbsPath,
			"-frames:v", "1", "-vf", vfThumb, "-c:v", "libwebp", "-quality", "78", tmpAbs,
		)
	}); err != nil {
		return TranscodeResult{}, err
	}

	vfPrev := fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", opts.PreviewMaxEdge, opts.PreviewMaxEdge)
	if err := atomicFFmpegOutput(previewAbs, func(tmpAbs string) error {
		err := runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
			"-hide_banner", "-loglevel", "error", "-y", "-i", srcAbsPath,
			"-vf", vfPrev, "-an", "-loop", "0", "-c:v", "libwebp_anim", "-lossless", "0", "-compression_level", "4", "-q:v", "75", tmpAbs,
		)
		if err != nil {
			return runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
				"-hide_banner", "-loglevel", "error", "-y", "-i", srcAbsPath,
				"-vf", vfPrev, "-an", "-loop", "0", "-c:v", "libwebp", "-quality", "75", tmpAbs,
			)
		}
		return nil
	}); err != nil {
		return TranscodeResult{}, err
	}

	// If original is already browser-native animated (GIF/WebP) and transcoded preview grew larger,
	// drop the bloated preview so detail views serve the smaller original directly.
	lowerSrc := strings.ToLower(srcAbsPath)
	if strings.HasSuffix(lowerSrc, ".gif") || strings.HasSuffix(lowerSrc, ".webp") {
		srcInfo, sErr := os.Stat(srcAbsPath)
		prevInfo, pErr := os.Stat(previewAbs)
		if sErr == nil && pErr == nil && prevInfo.Size() > srcInfo.Size() {
			_ = os.Remove(previewAbs)
			previewRel = ""
		}
	}
	return TranscodeResult{PreviewRelPath: previewRel, ThumbRelPath: thumbRel}, nil
}

// TranscodeVideoPoster extracts a crisp static cover frame for video assets (MP4/WebM/MOV)
// into preview/ and thumbs/ so gallery tiles load instantly while detail views stream the original video.
func TranscodeVideoPoster(ctx context.Context, srcAbsPath, originalRelPath string, opts TranscodeOptions) (TranscodeResult, error) {
	if opts.FFmpegPath == "" {
		return TranscodeResult{}, errors.New("ffmpeg is not available")
	}
	if opts.PreviewMaxEdge <= 0 {
		opts.PreviewMaxEdge = 1800
	}
	if opts.ThumbMaxEdge <= 0 {
		opts.ThumbMaxEdge = 420
	}

	base := cacheRelBase(originalRelPath)
	previewRel := path.Join("preview", base+".webp")
	thumbRel := path.Join("thumbs", base+".webp")
	previewAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(previewRel))
	thumbAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(thumbRel))

	extractFrame := func(dstAbs string, maxEdge int, quality string) error {
		vf := fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", maxEdge, maxEdge)
		return atomicFFmpegOutput(dstAbs, func(tmpAbs string) error {
			// Try 0.5s first to avoid black fade-in frames; fall back to frame 0 for very short clips.
			err := runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
				"-hide_banner", "-loglevel", "error", "-y", "-ss", "0.5", "-i", srcAbsPath,
				"-frames:v", "1", "-vf", vf, "-c:v", "libwebp", "-quality", quality, tmpAbs,
			)
			if err == nil {
				if info, sErr := os.Stat(tmpAbs); sErr == nil && info.Size() > 0 {
					return nil
				}
			}
			return runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
				"-hide_banner", "-loglevel", "error", "-y", "-i", srcAbsPath,
				"-frames:v", "1", "-vf", vf, "-c:v", "libwebp", "-quality", quality, tmpAbs,
			)
		})
	}

	if err := extractFrame(thumbAbs, opts.ThumbMaxEdge, "80"); err != nil {
		return TranscodeResult{}, err
	}
	if err := extractFrame(previewAbs, opts.PreviewMaxEdge, "82"); err != nil {
		return TranscodeResult{}, err
	}
	return TranscodeResult{PreviewRelPath: previewRel, ThumbRelPath: thumbRel}, nil
}

// TranscodeUgoiraZip safely inspects a Pixiv .ugoira.zip against zip bombs, writes an ffconcat
// playlist with exact per-frame millisecond delays, and encodes an animated WebP preview + thumbnail.
func TranscodeUgoiraZip(ctx context.Context, zipAbsPath, originalRelPath string, extraFrames []UgoiraFrame, opts TranscodeOptions) (TranscodeResult, error) {
	if opts.FFmpegPath == "" {
		return TranscodeResult{}, errors.New("ffmpeg is not available")
	}
	if strings.EqualFold(opts.TargetFormat, "avif") {
		return TranscodeResult{}, errors.New("ugoira assets do not support static AVIF target; use auto or webp")
	}

	zr, err := zip.OpenReader(zipAbsPath)
	if err != nil {
		return TranscodeResult{}, fmt.Errorf("open ugoira zip: %w", err)
	}
	defer zr.Close()

	if len(zr.File) == 0 {
		return TranscodeResult{}, errors.New("ugoira zip is empty")
	}
	if len(zr.File) > MaxZipFrames+5 {
		return TranscodeResult{}, fmt.Errorf("ugoira zip exceeds maximum entry count (%d)", MaxZipFrames)
	}

	var totalUncompressed uint64
	for _, f := range zr.File {
		if f.UncompressedSize64 > MaxZipSingleFrameBytes {
			return TranscodeResult{}, fmt.Errorf("ugoira frame %s exceeds max single frame size", f.Name)
		}
		totalUncompressed += f.UncompressedSize64
		if totalUncompressed > MaxZipUncompressedBytes {
			return TranscodeResult{}, errors.New("ugoira zip exceeds maximum uncompressed byte limit")
		}
	}

	tmpDir, err := os.MkdirTemp("", "nyagallery-ugoira-*")
	if err != nil {
		return TranscodeResult{}, err
	}
	defer os.RemoveAll(tmpDir)

	var embeddedFrames []UgoiraFrame
	extractedImages := []string{}
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		cleanName := filepath.Base(strings.ReplaceAll(f.Name, `\`, "/"))
		if cleanName == "" || cleanName == "." || cleanName == ".." {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return TranscodeResult{}, err
		}
		data, err := io.ReadAll(io.LimitReader(rc, MaxZipSingleFrameBytes+1))
		_ = rc.Close()
		if err != nil {
			return TranscodeResult{}, err
		}
		if int64(len(data)) > MaxZipSingleFrameBytes {
			return TranscodeResult{}, fmt.Errorf("ugoira entry %s exceeds byte limit", cleanName)
		}
		lower := strings.ToLower(cleanName)
		if lower == "animation.json" || lower == "frames.json" || lower == "meta.json" {
			var wrap struct {
				Frames []UgoiraFrame `json:"frames"`
			}
			if json.Unmarshal(data, &wrap) == nil && len(wrap.Frames) > 0 {
				embeddedFrames = wrap.Frames
			} else {
				var direct []UgoiraFrame
				if json.Unmarshal(data, &direct) == nil && len(direct) > 0 {
					embeddedFrames = direct
				}
			}
			continue
		}
		if err := os.WriteFile(filepath.Join(tmpDir, cleanName), data, 0o600); err != nil {
			return TranscodeResult{}, err
		}
		extractedImages = append(extractedImages, cleanName)
	}

	frames := extraFrames
	if len(frames) == 0 {
		frames = embeddedFrames
	}
	if len(frames) == 0 {
		sort.Strings(extractedImages)
		for _, imgName := range extractedImages {
			frames = append(frames, UgoiraFrame{File: imgName, Delay: 100})
		}
	}
	if len(frames) == 0 {
		return TranscodeResult{}, errors.New("no image frames found in ugoira zip")
	}

	var concat strings.Builder
	concat.WriteString("ffconcat version 1.0\n")
	var lastFramePath string
	for _, fr := range frames {
		name := filepath.Base(strings.ReplaceAll(fr.File, `\`, "/"))
		framePath := filepath.Join(tmpDir, name)
		if _, err := os.Stat(framePath); err != nil {
			continue
		}
		delayMS := fr.Delay
		if delayMS <= 0 {
			delayMS = 100
		}
		escaped := strings.ReplaceAll(filepath.ToSlash(framePath), "'", "'\\''")
		concat.WriteString(fmt.Sprintf("file '%s'\n", escaped))
		concat.WriteString(fmt.Sprintf("duration %.4f\n", float64(delayMS)/1000.0))
		lastFramePath = escaped
	}
	if lastFramePath == "" {
		return TranscodeResult{}, errors.New("none of the declared ugoira frames exist in zip")
	}
	// ffconcat requires repeating the final file entry so its duration is respected.
	concat.WriteString(fmt.Sprintf("file '%s'\n", lastFramePath))

	concatFile := filepath.Join(tmpDir, "frames.ffconcat")
	if err := os.WriteFile(concatFile, []byte(concat.String()), 0o600); err != nil {
		return TranscodeResult{}, err
	}

	if opts.PreviewMaxEdge <= 0 {
		opts.PreviewMaxEdge = 1800
	}
	if opts.ThumbMaxEdge <= 0 {
		opts.ThumbMaxEdge = 420
	}
	base := cacheRelBase(originalRelPath)
	previewRel := path.Join("preview", base+".webp")
	thumbRel := path.Join("thumbs", base+".webp")
	previewAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(previewRel))
	thumbAbs := filepath.Join(opts.StorageRoot, filepath.FromSlash(thumbRel))
	if err := os.MkdirAll(filepath.Dir(previewAbs), 0o755); err != nil {
		return TranscodeResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(thumbAbs), 0o755); err != nil {
		return TranscodeResult{}, err
	}

	firstFrameAbs := filepath.Join(tmpDir, filepath.Base(strings.ReplaceAll(frames[0].File, `\`, "/")))
	vfThumb := fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", opts.ThumbMaxEdge, opts.ThumbMaxEdge)
	if err := atomicFFmpegOutput(thumbAbs, func(tmpAbs string) error {
		return runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
			"-hide_banner", "-loglevel", "error", "-y", "-i", firstFrameAbs,
			"-frames:v", "1", "-vf", vfThumb, "-c:v", "libwebp", "-quality", "78", tmpAbs,
		)
	}); err != nil {
		return TranscodeResult{}, err
	}

	vfPrev := fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", opts.PreviewMaxEdge, opts.PreviewMaxEdge)
	if err := atomicFFmpegOutput(previewAbs, func(tmpAbs string) error {
		return runFFmpeg(ctx, opts.FFmpegPath, opts.timeout(),
			"-hide_banner", "-loglevel", "error", "-y",
			"-f", "concat", "-safe", "0", "-i", concatFile,
			"-vf", vfPrev, "-vsync", "vfr", "-loop", "0", "-c:v", "libwebp", "-quality", "78", tmpAbs,
		)
	}); err != nil {
		return TranscodeResult{}, err
	}

	return TranscodeResult{PreviewRelPath: previewRel, ThumbRelPath: thumbRel}, nil
}

func ConvertMP4(ctx context.Context, ffmpegPath, srcAbs, dstAbs, format string, fps, maxEdge int, timeout time.Duration) error {
	if ffmpegPath == "" {
		return errors.New("ffmpeg is not available")
	}
	if format != "webp" && format != "gif" {
		return errors.New("output format must be webp or gif")
	}
	if fps <= 0 || fps > 60 {
		fps = 12
	}
	if maxEdge <= 0 || maxEdge > 4096 {
		maxEdge = 1280
	}
	if timeout <= 0 {
		timeout = DefaultJobTimeout
	}
	if err := os.MkdirAll(filepath.Dir(dstAbs), 0o755); err != nil {
		return err
	}
	vf := fmt.Sprintf("fps=%d,scale='min(%d,iw)':-2:flags=lanczos", fps, maxEdge)
	args := []string{"-hide_banner", "-loglevel", "error", "-y", "-i", srcAbs, "-vf", vf, "-an"}
	if format == "webp" {
		args = append(args, "-loop", "0", "-c:v", "libwebp", "-quality", "75", dstAbs)
	} else {
		args = append(args, "-f", "gif", dstAbs)
	}
	return runFFmpeg(ctx, ffmpegPath, timeout, args...)
}
