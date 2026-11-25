package archive

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

type Store struct {
	Root string

	lockMu      sync.Mutex
	bucketLocks map[string]*sync.Mutex
}

func NewStore(root string) *Store {
	if strings.TrimSpace(root) == "" {
		root = "./storage"
	}
	return &Store{
		Root:        root,
		bucketLocks: make(map[string]*sync.Mutex),
	}
}

func (s *Store) EnsureLayout() error {
	for _, sub := range []string{"original", "preview", "thumbs", "metadata", "posts", "plugins", "runtimes"} {
		if err := os.MkdirAll(filepath.Join(s.Root, sub), 0o755); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) TagsPath() string {
	return filepath.Join(s.Root, "tags.json")
}

func (s *Store) MetadataBucketPath(bucketKey string) string {
	return filepath.Join(s.Root, "metadata", SafeKeyPart(bucketKey)+".json")
}

func (s *Store) PostBucketPath(authorKey string) string {
	return filepath.Join(s.Root, "posts", SafeKeyPart(authorKey)+".json")
}

func (s *Store) getBucketMutex(key string) *sync.Mutex {
	s.lockMu.Lock()
	defer s.lockMu.Unlock()
	m, ok := s.bucketLocks[key]
	if !ok {
		m = &sync.Mutex{}
		s.bucketLocks[key] = m
	}
	return m
}

// lockBuckets acquires per-bucket locks in strict lexicographical order to avoid deadlocks.
func (s *Store) lockBuckets(keys ...string) func() {
	seen := make(map[string]struct{}, len(keys))
	unique := make([]string, 0, len(keys))
	for _, k := range keys {
		if k == "" {
			continue
		}
		if _, dup := seen[k]; !dup {
			seen[k] = struct{}{}
			unique = append(unique, k)
		}
	}
	sort.Strings(unique)
	locks := make([]*sync.Mutex, 0, len(unique))
	for _, k := range unique {
		m := s.getBucketMutex(k)
		m.Lock()
		locks = append(locks, m)
	}
	return func() {
		for i := len(locks) - 1; i >= 0; i-- {
			locks[i].Unlock()
		}
	}
}

type bucketFile struct {
	Schema    string          `json:"schema"`
	BucketKey string          `json:"bucket_key"`
	UpdatedAt string          `json:"updated_at"`
	Assets    []AssetMetadata `json:"assets"`
}

type postBucketFile struct {
	Schema    string        `json:"schema"`
	AuthorKey string        `json:"author_key"`
	UpdatedAt string        `json:"updated_at"`
	Posts     []GalleryPost `json:"posts"`
}

func readBucketFile(path string) (map[string]AssetMetadata, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return make(map[string]AssetMetadata), nil
		}
		return nil, err
	}
	var bf bucketFile
	if err := json.Unmarshal(raw, &bf); err != nil {
		return nil, fmt.Errorf("parse metadata bucket %s: %w", path, err)
	}
	out := make(map[string]AssetMetadata, len(bf.Assets))
	for _, item := range bf.Assets {
		item.Normalize()
		if item.AssetKey != "" {
			out[item.AssetKey] = item
		}
	}
	return out, nil
}

func writeBucketFile(path, bucketKey string, items map[string]AssetMetadata) error {
	if len(items) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	list := make([]AssetMetadata, 0, len(items))
	for _, item := range items {
		item.Normalize()
		list = append(list, item)
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].AssetKey < list[j].AssetKey
	})
	payload := bucketFile{
		Schema:    MetadataSchemaV2,
		BucketKey: bucketKey,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		Assets:    list,
	}
	return atomicWriteJSON(path, payload)
}

func atomicWriteJSON(path string, value any) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(value); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", path, time.Now().UnixNano())
	if err := os.WriteFile(tmp, buf.Bytes(), 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// UpsertAsset writes or updates an asset's metadata entry in its deterministic creator/uploader bucket.
// If prevGroupKey differs from meta.MetadataGroupKey, it atomically migrates the record across buckets
// while holding both striped bucket locks in sorted order, removing empty old bucket files.
func (s *Store) UpsertAsset(meta AssetMetadata, prevGroupKey string) error {
	meta.Normalize()
	newKey := meta.MetadataGroupKey
	unlock := s.lockBuckets("meta:"+prevGroupKey, "meta:"+newKey)
	defer unlock()

	if prevGroupKey != "" && prevGroupKey != newKey {
		oldPath := s.MetadataBucketPath(prevGroupKey)
		oldItems, err := readBucketFile(oldPath)
		if err != nil {
			return err
		}
		if _, existed := oldItems[meta.AssetKey]; existed {
			delete(oldItems, meta.AssetKey)
			if err := writeBucketFile(oldPath, prevGroupKey, oldItems); err != nil {
				return err
			}
		}
	}

	newPath := s.MetadataBucketPath(newKey)
	items, err := readBucketFile(newPath)
	if err != nil {
		return err
	}
	items[meta.AssetKey] = meta
	return writeBucketFile(newPath, newKey, items)
}

// UpsertBatch aggregates multiple asset writes per bucket and flushes each bucket once atomically.
func (s *Store) UpsertBatch(records []AssetMetadata) error {
	grouped := make(map[string][]AssetMetadata)
	for _, rec := range records {
		rec.Normalize()
		grouped[rec.MetadataGroupKey] = append(grouped[rec.MetadataGroupKey], rec)
	}
	for bucketKey, batch := range grouped {
		unlock := s.lockBuckets("meta:" + bucketKey)
		p := s.MetadataBucketPath(bucketKey)
		items, err := readBucketFile(p)
		if err != nil {
			unlock()
			return err
		}
		for _, rec := range batch {
			items[rec.AssetKey] = rec
		}
		err = writeBucketFile(p, bucketKey, items)
		unlock()
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) DeleteAsset(assetKey, groupKey string) error {
	if groupKey == "" || assetKey == "" {
		return nil
	}
	unlock := s.lockBuckets("meta:" + groupKey)
	defer unlock()
	p := s.MetadataBucketPath(groupKey)
	items, err := readBucketFile(p)
	if err != nil {
		return err
	}
	if _, ok := items[assetKey]; !ok {
		return nil
	}
	delete(items, assetKey)
	return writeBucketFile(p, groupKey, items)
}

func (s *Store) UpsertPost(post GalleryPost, prevAuthorKey string) error {
	post.Normalize()
	newKey := post.AuthorKey
	unlock := s.lockBuckets("post:"+prevAuthorKey, "post:"+newKey)
	defer unlock()

	if prevAuthorKey != "" && prevAuthorKey != newKey {
		oldPath := s.PostBucketPath(prevAuthorKey)
		oldItems, err := readPostBucketFile(oldPath)
		if err != nil {
			return err
		}
		if _, ok := oldItems[post.PostKey]; ok {
			delete(oldItems, post.PostKey)
			if err := writePostBucketFile(oldPath, prevAuthorKey, oldItems); err != nil {
				return err
			}
		}
	}
	newPath := s.PostBucketPath(newKey)
	items, err := readPostBucketFile(newPath)
	if err != nil {
		return err
	}
	items[post.PostKey] = post
	return writePostBucketFile(newPath, newKey, items)
}

func readPostBucketFile(path string) (map[string]GalleryPost, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return make(map[string]GalleryPost), nil
		}
		return nil, err
	}
	var bf postBucketFile
	if err := json.Unmarshal(raw, &bf); err != nil {
		return nil, fmt.Errorf("parse post bucket %s: %w", path, err)
	}
	out := make(map[string]GalleryPost, len(bf.Posts))
	for _, item := range bf.Posts {
		item.Normalize()
		if item.PostKey != "" {
			out[item.PostKey] = item
		}
	}
	return out, nil
}

func writePostBucketFile(path, authorKey string, items map[string]GalleryPost) error {
	if len(items) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	list := make([]GalleryPost, 0, len(items))
	for _, item := range items {
		item.Normalize()
		list = append(list, item)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].PostKey < list[j].PostKey })
	return atomicWriteJSON(path, postBucketFile{
		Schema:    PostSchemaV2,
		AuthorKey: authorKey,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		Posts:     list,
	})
}

type StoredOriginal struct {
	RelPath  string
	SHA256   string
	Size     int64
	Width    int
	Height   int
	MimeType string
	Reused   bool
}

// SaveOriginal streams data into a temporary file while computing SHA-256 and inspecting
// header dimensions, then places it at original/<source>/<creator>/<stem>_<sha8>.<ext>.
// If an 8-hex collision occurs with different full content, it expands to 12 hex chars.
func (s *Store) SaveOriginal(r io.Reader, source, creator, readableStem, originalFilename string) (StoredOriginal, error) {
	if err := s.EnsureLayout(); err != nil {
		return StoredOriginal{}, err
	}
	tmpDir := filepath.Join(s.Root, "original", ".tmp")
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return StoredOriginal{}, err
	}
	tmpFile, err := os.CreateTemp(tmpDir, "ingest-*")
	if err != nil {
		return StoredOriginal{}, err
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		_ = tmpFile.Close()
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	var headerBuf bytes.Buffer
	buf := make([]byte, 32*1024)
	var total int64
	for {
		n, readErr := r.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if headerBuf.Len() < 64*1024 {
				need := 64*1024 - headerBuf.Len()
				if need > len(chunk) {
					need = len(chunk)
				}
				headerBuf.Write(chunk[:need])
			}
			_, _ = hasher.Write(chunk)
			if _, wErr := tmpFile.Write(chunk); wErr != nil {
				return StoredOriginal{}, wErr
			}
			total += int64(n)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return StoredOriginal{}, readErr
		}
	}
	if err := tmpFile.Close(); err != nil {
		return StoredOriginal{}, err
	}

	shaHex := hex.EncodeToString(hasher.Sum(nil))
	probe := ProbeImageHeader(headerBuf.Bytes(), originalFilename)
	ext := CleanExtension(originalFilename, probe.MimeType)

	// Try 8-hex short hash first; expand to 12 or 16 on collision with different content.
	var finalRel, finalAbs string
	reused := false
	for _, hashLen := range []int{8, 12, 16, 64} {
		candRel := BuildOriginalRelPath(source, creator, readableStem, shaHex, ext, hashLen)
		candAbs, err := SafeJoinUnder(s.Root, candRel)
		if err != nil {
			return StoredOriginal{}, err
		}
		if _, statErr := os.Stat(candAbs); errors.Is(statErr, os.ErrNotExist) {
			finalRel, finalAbs = candRel, candAbs
			break
		} else if statErr == nil {
			existingHash, hErr := FileSHA256(candAbs)
			if hErr == nil && existingHash == shaHex {
				finalRel, finalAbs = candRel, candAbs
				reused = true
				break
			}
		}
	}
	if finalRel == "" {
		return StoredOriginal{}, errors.New("could not allocate unique original path")
	}

	if !reused {
		if err := os.MkdirAll(filepath.Dir(finalAbs), 0o755); err != nil {
			return StoredOriginal{}, err
		}
		if err := os.Rename(tmpPath, finalAbs); err != nil {
			return StoredOriginal{}, err
		}
		cleanupTmp = false
	}

	return StoredOriginal{
		RelPath:  finalRel,
		SHA256:   shaHex,
		Size:     total,
		Width:    probe.Width,
		Height:   probe.Height,
		MimeType: probe.MimeType,
		Reused:   reused,
	}, nil
}

func FileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// ScanAllMetadata concurrently scans all metadata bucket JSON files under storage/metadata/.
func (s *Store) ScanAllMetadata(ctx context.Context, workers int) ([]AssetMetadata, []string, error) {
	metaRoot := filepath.Join(s.Root, "metadata")
	var files []string
	err := filepath.WalkDir(metaRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if !d.IsDir() && strings.HasSuffix(strings.ToLower(d.Name()), ".json") {
			files = append(files, p)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	if len(files) == 0 {
		return nil, nil, nil
	}
	if workers <= 0 {
		workers = runtime.NumCPU()
		if workers < 2 {
			workers = 2
		}
		if workers > 8 {
			workers = 8
		}
	}

	jobs := make(chan string, len(files))
	for _, f := range files {
		jobs <- f
	}
	close(jobs)

	var mu sync.Mutex
	var assets []AssetMetadata
	var warnings []string
	var wg sync.WaitGroup

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for f := range jobs {
				if ctx.Err() != nil {
					return
				}
				items, err := readBucketFile(f)
				mu.Lock()
				if err != nil {
					warnings = append(warnings, fmt.Sprintf("%s: %v", f, err))
				} else {
					for _, item := range items {
						assets = append(assets, item)
					}
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		return nil, warnings, ctx.Err()
	}
	sort.Slice(assets, func(i, j int) bool { return assets[i].AssetKey < assets[j].AssetKey })
	return assets, warnings, nil
}

// ScanAllPosts concurrently scans all post JSON buckets under storage/posts/.
func (s *Store) ScanAllPosts(ctx context.Context, workers int) ([]GalleryPost, []string, error) {
	postRoot := filepath.Join(s.Root, "posts")
	var files []string
	err := filepath.WalkDir(postRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if !d.IsDir() && strings.HasSuffix(strings.ToLower(d.Name()), ".json") {
			files = append(files, p)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	if len(files) == 0 {
		return nil, nil, nil
	}
	if workers <= 0 {
		workers = 4
	}
	jobs := make(chan string, len(files))
	for _, f := range files {
		jobs <- f
	}
	close(jobs)

	var mu sync.Mutex
	var posts []GalleryPost
	var warnings []string
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for f := range jobs {
				if ctx.Err() != nil {
					return
				}
				items, err := readPostBucketFile(f)
				mu.Lock()
				if err != nil {
					warnings = append(warnings, fmt.Sprintf("%s: %v", f, err))
				} else {
					for _, item := range items {
						posts = append(posts, item)
					}
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		return nil, warnings, ctx.Err()
	}
	sort.Slice(posts, func(i, j int) bool { return posts[i].PostKey < posts[j].PostKey })
	return posts, warnings, nil
}

type VerifyIssue struct {
	AssetKey string `json:"asset_key"`
	Path     string `json:"path"`
	Reason   string `json:"reason"`
}

type VerifyReport struct {
	Checked int           `json:"checked"`
	OK      int           `json:"ok"`
	Issues  []VerifyIssue `json:"issues"`
}

func (s *Store) VerifyOriginals(ctx context.Context, checkHash bool) (VerifyReport, error) {
	assets, _, err := s.ScanAllMetadata(ctx, 4)
	if err != nil {
		return VerifyReport{}, err
	}
	report := VerifyReport{Issues: []VerifyIssue{}}
	for _, a := range assets {
		if ctx.Err() != nil {
			return report, ctx.Err()
		}
		report.Checked++
		if a.StorageStrategy != "" && a.StorageStrategy != "local" {
			report.OK++
			continue
		}
		absPath, pathErr := SafeJoinUnder(s.Root, a.OriginalPath)
		if pathErr != nil {
			report.Issues = append(report.Issues, VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: pathErr.Error()})
			continue
		}
		if _, statErr := os.Stat(absPath); statErr != nil {
			report.Issues = append(report.Issues, VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: "missing original file"})
			continue
		}
		if checkHash && a.FileSHA256 != "" {
			actual, hErr := FileSHA256(absPath)
			if hErr != nil {
				report.Issues = append(report.Issues, VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: hErr.Error()})
				continue
			}
			if !strings.EqualFold(actual, a.FileSHA256) {
				report.Issues = append(report.Issues, VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: fmt.Sprintf("sha256 mismatch: expected %s got %s", a.FileSHA256, actual)})
				continue
			}
		}
		report.OK++
	}
	return report, nil
}

type MigrateMetadataReport struct {
	ScannedFiles   int      `json:"scanned_files"`
	AlreadyGrouped int      `json:"already_grouped"`
	LegacyFiles    int      `json:"legacy_files"`
	AssetsMigrated int      `json:"assets_migrated"`
	BucketsWritten int      `json:"buckets_written"`
	RemovedFiles   int      `json:"removed_files"`
	KeptLegacy     bool     `json:"kept_legacy"`
	DryRun         bool     `json:"dry_run"`
	Warnings       []string `json:"warnings"`
}

// MigrateLegacyMetadata converts per-asset JSON files and legacy v1 grouped metadata files
// under storage/metadata/ into canonical nyagallery.bucket_metadata.v2 creator-grouped buckets.
func (s *Store) MigrateLegacyMetadata(ctx context.Context, keepLegacy, dryRun bool) (MigrateMetadataReport, error) {
	report := MigrateMetadataReport{
		KeptLegacy: keepLegacy,
		DryRun:     dryRun,
		Warnings:   []string{},
	}
	metaRoot := filepath.Join(s.Root, "metadata")
	var files []string
	err := filepath.WalkDir(metaRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if !d.IsDir() && strings.HasSuffix(strings.ToLower(d.Name()), ".json") {
			files = append(files, p)
		}
		return nil
	})
	if err != nil {
		return report, err
	}

	var toUpsert []AssetMetadata
	var legacyPaths []string
	targetBuckets := make(map[string]struct{})

	for _, f := range files {
		if ctx.Err() != nil {
			return report, ctx.Err()
		}
		report.ScannedFiles++
		raw, rErr := os.ReadFile(f)
		if rErr != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("%s: %v", f, rErr))
			continue
		}
		var probe map[string]json.RawMessage
		if err := json.Unmarshal(raw, &probe); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("%s: invalid json: %v", f, err))
			continue
		}
		var schema string
		if sRaw, ok := probe["schema"]; ok {
			_ = json.Unmarshal(sRaw, &schema)
		}
		if schema == MetadataSchemaV2 {
			var bk string
			if bRaw, ok := probe["bucket_key"]; ok {
				_ = json.Unmarshal(bRaw, &bk)
			}
			expectedPath := s.MetadataBucketPath(bk)
			if bk != "" && filepath.Clean(f) == filepath.Clean(expectedPath) {
				report.AlreadyGrouped++
				continue
			}
		}

		var extracted []AssetMetadata
		if assetsRaw, hasAssets := probe["assets"]; hasAssets {
			// Grouped file (v1 array or v1 map[key]AssetMetadata, or misplaced v2)
			var list []AssetMetadata
			if err := json.Unmarshal(assetsRaw, &list); err == nil {
				extracted = list
			} else {
				var mapped map[string]AssetMetadata
				if err2 := json.Unmarshal(assetsRaw, &mapped); err2 == nil {
					for k, item := range mapped {
						if item.AssetKey == "" {
							item.AssetKey = k
						}
						extracted = append(extracted, item)
					}
				} else {
					report.Warnings = append(report.Warnings, fmt.Sprintf("%s: unrecognized assets container", f))
					continue
				}
			}
		} else {
			// Single legacy per-asset JSON file
			var single AssetMetadata
			if err := json.Unmarshal(raw, &single); err != nil {
				report.Warnings = append(report.Warnings, fmt.Sprintf("%s: %v", f, err))
				continue
			}
			if single.AssetKey == "" && single.SourceID == "" && single.OriginalPath == "" {
				report.Warnings = append(report.Warnings, fmt.Sprintf("%s: skipped non-asset json", f))
				continue
			}
			extracted = []AssetMetadata{single}
		}

		report.LegacyFiles++
		legacyPaths = append(legacyPaths, f)
		for _, item := range extracted {
			item.Normalize()
			if item.AssetKey == "" {
				continue
			}
			toUpsert = append(toUpsert, item)
			targetBuckets[filepath.Clean(s.MetadataBucketPath(item.MetadataGroupKey))] = struct{}{}
		}
	}

	report.AssetsMigrated = len(toUpsert)
	report.BucketsWritten = len(targetBuckets)
	if dryRun || len(toUpsert) == 0 {
		return report, nil
	}

	if err := s.UpsertBatch(toUpsert); err != nil {
		return report, err
	}
	if !keepLegacy {
		for _, lp := range legacyPaths {
			cleanLP := filepath.Clean(lp)
			if _, isTarget := targetBuckets[cleanLP]; isTarget {
				continue
			}
			if err := os.Remove(cleanLP); err == nil {
				report.RemovedFiles++
			}
		}
	}
	return report, nil
}
