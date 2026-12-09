package pluginbus

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/exif"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/tags"
)

type DependentsError struct {
	PluginID   string
	Dependents []string
}

func (e *DependentsError) Error() string {
	return fmt.Sprintf("cannot disable %s because enabled plugins require it: %s", e.PluginID, strings.Join(e.Dependents, ", "))
}

type PluginView struct {
	Manifest   Manifest       `json:"manifest"`
	Bundled    bool           `json:"bundled"`
	Enabled    bool           `json:"enabled"`
	LastStatus string         `json:"last_status"`
	LastError  string         `json:"last_error,omitempty"`
	Config     map[string]any `json:"config"`
	Dependents []string       `json:"dependents,omitempty"`
}

type SyncLogItem struct {
	ID            string     `json:"id"`
	PluginID      string     `json:"plugin_id"`
	UserID        string     `json:"user_id,omitempty"`
	TargetInput   string     `json:"target_input"`
	Status        string     `json:"status"`
	AssetsCreated int        `json:"assets_created"`
	PostsCreated  int        `json:"posts_created"`
	AssetKeys     []string   `json:"asset_keys"`
	ErrorMessage  string     `json:"error_message,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
	FinishedAt    *time.Time `json:"finished_at,omitempty"`
}

type ScrapeOptions struct {
	StorageStrategy string
	Visibility      string
	DuplicatePolicy string
}

type ScrapeOutcome struct {
	Log       SyncLogItem         `json:"log"`
	Assets    []gallery.AssetView `json:"assets"`
	Posts     []archive.GalleryPost `json:"posts"`
	PluginID  string              `json:"plugin_id"`
}

type Bus struct {
	DB          *database.DB
	Box         *appcrypto.Box
	Gallery     *gallery.Service
	Tokens      *TokenStore
	Wasm        *WasmRunner
	Native      *NativeRunner
	Python      *PythonRunner
	BundledDirs []string
	UserDir     string
	APIBase     string
	Logger      *slog.Logger

	mu      sync.RWMutex
	plugins map[string]*LoadedPlugin
}

func NewBus(
	ctx context.Context,
	db *database.DB,
	box *appcrypto.Box,
	gal *gallery.Service,
	userPluginsDir string,
	runtimesDir string,
	apiBase string,
	logger *slog.Logger,
) (*Bus, error) {
	if logger == nil {
		logger = slog.Default()
	}
	wasmRunner, err := NewWasmRunner(ctx)
	if err != nil {
		return nil, err
	}
	b := &Bus{
		DB:          db,
		Box:         box,
		Gallery:     gal,
		Tokens:      NewTokenStore(),
		Wasm:        wasmRunner,
		Native:      NewNativeRunner(),
		Python:      NewPythonRunner(runtimesDir, "./sdk/python"),
		BundledDirs: []string{"./plugins", "./examples/plugins"},
		UserDir:     userPluginsDir,
		APIBase:     strings.TrimRight(apiBase, "/"),
		Logger:      logger,
		plugins:     make(map[string]*LoadedPlugin),
	}
	if err := b.Scan(ctx); err != nil {
		logger.Warn("initial plugin scan warning", "error", err)
	}
	return b, nil
}

func (b *Bus) Close(ctx context.Context) error {
	if b.Wasm != nil {
		return b.Wasm.Close(ctx)
	}
	return nil
}

type dbPluginRow struct {
	enabled    bool
	config     map[string]any
	lastStatus string
	lastError  string
}

func (b *Bus) loadPersistedRows(ctx context.Context) map[string]dbPluginRow {
	out := make(map[string]dbPluginRow)
	rows, err := b.DB.Query(ctx, `SELECT id, enabled, config_ciphertext, config_nonce, last_status, last_error FROM plugins`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var id, status, lastErr string
		var en int
		var ct, nonce []byte
		if rows.Scan(&id, &en, &ct, &nonce, &status, &lastErr) != nil {
			continue
		}
		cfg := map[string]any{}
		if len(ct) > 0 && len(nonce) > 0 && b.Box != nil {
			if plain, err := b.Box.Decrypt(ct, nonce, []byte("plugin_config:"+id)); err == nil {
				_ = json.Unmarshal(plain, &cfg)
			}
		}
		out[id] = dbPluginRow{
			enabled:    en != 0,
			config:     cfg,
			lastStatus: status,
			lastError:  lastErr,
		}
	}
	return out
}

func (b *Bus) Scan(ctx context.Context) error {
	persisted := b.loadPersistedRows(ctx)
	discovered := make(map[string]*LoadedPlugin)

	scanDir := func(root string, bundled bool) {
		entries, err := os.ReadDir(root)
		if err != nil {
			return
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			dir := filepath.Join(root, e.Name())
			manifestPath := filepath.Join(dir, "plugin.json")
			if _, statErr := os.Stat(manifestPath); statErr != nil {
				continue
			}
			manifest, err := LoadManifestFile(manifestPath)
			if err != nil {
				b.Logger.Warn("skip invalid plugin manifest", "path", manifestPath, "error", err)
				continue
			}
			matchers := make([]*regexp.Regexp, 0, len(manifest.URLPatterns))
			for _, pat := range manifest.URLPatterns {
				if re, err := regexp.Compile(pat); err == nil {
					matchers = append(matchers, re)
				}
			}
			lp := &LoadedPlugin{
				Manifest:    manifest,
				Dir:         dir,
				Bundled:     bundled,
				LastStatus:  "stopped",
				Config:      map[string]any{},
				URLMatchers: matchers,
			}
			for _, f := range manifest.ConfigSchema {
				if f.Default != nil {
					lp.Config[f.Key] = f.Default
				}
			}
			if row, exists := persisted[manifest.ID]; exists {
				lp.Enabled = row.enabled
				lp.LastStatus = row.lastStatus
				lp.LastError = row.lastError
				for k, v := range row.config {
					lp.Config[k] = v
				}
			}
			discovered[manifest.ID] = lp
		}
	}

	for _, dir := range b.BundledDirs {
		scanDir(dir, true)
	}
	if strings.TrimSpace(b.UserDir) != "" {
		scanDir(b.UserDir, false)
	}

	b.mu.Lock()
	b.plugins = discovered
	b.mu.Unlock()
	return nil
}

func (b *Bus) List() []PluginView {
	b.mu.RLock()
	defer b.mu.RUnlock()
	topo := NewTopology(b.plugins)
	ids := make([]string, 0, len(b.plugins))
	for id := range b.plugins {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]PluginView, 0, len(ids))
	for _, id := range ids {
		p := b.plugins[id]
		out = append(out, PluginView{
			Manifest:   p.Manifest,
			Bundled:    p.Bundled,
			Enabled:    p.Enabled,
			LastStatus: p.LastStatus,
			LastError:  p.LastError,
			Config:     p.Manifest.MaskConfig(p.Config),
			Dependents: topo.DependentsOf(id),
		})
	}
	return out
}

func (b *Bus) Get(pluginID string) (*LoadedPlugin, bool) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	p, ok := b.plugins[pluginID]
	return p, ok
}

func (b *Bus) RuntimeStatus() RuntimeInfo {
	return b.Python.Status()
}

func (b *Bus) persistPluginLocked(ctx context.Context, p *LoadedPlugin) error {
	var ct, nonce []byte
	if b.Box != nil && len(p.Config) > 0 {
		raw, err := json.Marshal(p.Config)
		if err != nil {
			return err
		}
		ct, nonce, err = b.Box.Encrypt(raw, []byte("plugin_config:"+p.Manifest.ID))
		if err != nil {
			return err
		}
	}
	en := 0
	if p.Enabled {
		en = 1
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := b.DB.Exec(ctx,
		`INSERT INTO plugins(id, enabled, runtime, env_scope, install_path, config_ciphertext, config_nonce, last_status, last_error, installed_at, updated_at)
		 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
		 ON CONFLICT(id) DO UPDATE SET
			enabled=EXCLUDED.enabled,
			runtime=EXCLUDED.runtime,
			env_scope=EXCLUDED.env_scope,
			install_path=EXCLUDED.install_path,
			config_ciphertext=EXCLUDED.config_ciphertext,
			config_nonce=EXCLUDED.config_nonce,
			last_status=EXCLUDED.last_status,
			last_error=EXCLUDED.last_error,
			updated_at=EXCLUDED.updated_at`,
		p.Manifest.ID, en, p.Manifest.Runtime, p.Manifest.EffectiveEnvScope(), p.Dir,
		ct, nonce, p.LastStatus, p.LastError, now, now,
	)
	return err
}

func (b *Bus) Enable(ctx context.Context, pluginID string) (PluginView, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	p, ok := b.plugins[pluginID]
	if !ok {
		return PluginView{}, fmt.Errorf("plugin %q not found", pluginID)
	}
	topo := NewTopology(b.plugins)
	if _, err := topo.ValidateEnable(pluginID); err != nil {
		return PluginView{}, err
	}
	p.Enabled = true
	p.LastStatus = "ready"
	p.LastError = ""
	if err := b.persistPluginLocked(ctx, p); err != nil {
		return PluginView{}, err
	}
	return PluginView{
		Manifest:   p.Manifest,
		Bundled:    p.Bundled,
		Enabled:    p.Enabled,
		LastStatus: p.LastStatus,
		Config:     p.Manifest.MaskConfig(p.Config),
		Dependents: topo.DependentsOf(pluginID),
	}, nil
}

func (b *Bus) Disable(ctx context.Context, pluginID string, force bool) (PluginView, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	p, ok := b.plugins[pluginID]
	if !ok {
		return PluginView{}, fmt.Errorf("plugin %q not found", pluginID)
	}
	topo := NewTopology(b.plugins)
	deps := topo.DependentsOf(pluginID)
	if len(deps) > 0 && !force {
		return PluginView{}, &DependentsError{PluginID: pluginID, Dependents: deps}
	}
	p.Enabled = false
	p.LastStatus = "stopped"
	if err := b.persistPluginLocked(ctx, p); err != nil {
		return PluginView{}, err
	}
	return PluginView{
		Manifest:   p.Manifest,
		Bundled:    p.Bundled,
		Enabled:    p.Enabled,
		LastStatus: p.LastStatus,
		Config:     p.Manifest.MaskConfig(p.Config),
	}, nil
}

func (b *Bus) SaveConfig(ctx context.Context, pluginID string, nextCfg map[string]any) (PluginView, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	p, ok := b.plugins[pluginID]
	if !ok {
		return PluginView{}, fmt.Errorf("plugin %q not found", pluginID)
	}
	p.Config = p.Manifest.MergeConfigPreservingSecrets(nextCfg, p.Config)
	if err := b.persistPluginLocked(ctx, p); err != nil {
		return PluginView{}, err
	}
	return PluginView{
		Manifest:   p.Manifest,
		Bundled:    p.Bundled,
		Enabled:    p.Enabled,
		LastStatus: p.LastStatus,
		LastError:  p.LastError,
		Config:     p.Manifest.MaskConfig(p.Config),
	}, nil
}

func (b *Bus) DecryptedConfigForPlugin(pluginID string) (map[string]any, error) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	p, ok := b.plugins[pluginID]
	if !ok {
		return nil, fmt.Errorf("plugin %q not found", pluginID)
	}
	copyMap := make(map[string]any, len(p.Config))
	for k, v := range p.Config {
		copyMap[k] = v
	}
	return copyMap, nil
}

func (b *Bus) invokePlugin(ctx context.Context, p *LoadedPlugin, req InvokeRequest, timeout time.Duration) (InvokeResponse, error) {
	token, revoke, err := b.Tokens.Issue(p.Manifest.ID, p.Manifest.Permissions, 10*time.Minute)
	if err != nil {
		return InvokeResponse{}, err
	}
	defer revoke()

	req.PluginID = p.Manifest.ID
	req.APIBase = b.APIBase
	req.Token = token
	if p.Manifest.HasPermission("credentials") {
		cfgCopy := make(map[string]any, len(p.Config))
		for k, v := range p.Config {
			cfgCopy[k] = v
		}
		req.Config = cfgCopy
	}

	var resp InvokeResponse
	switch p.Manifest.RuntimeKind() {
	case "wasm-wasi":
		resp, err = b.Wasm.Invoke(ctx, p, req, timeout)
	case "native":
		resp, err = b.Native.Invoke(ctx, p, req, timeout)
	case "python":
		resp, err = b.Python.Invoke(ctx, p, req, timeout)
	default:
		return InvokeResponse{}, fmt.Errorf("unsupported runtime %q", p.Manifest.Runtime)
	}
	if err != nil {
		b.recordPluginStatus(ctx, p.Manifest.ID, "error", err.Error())
		return InvokeResponse{}, err
	}
	if !resp.OK && resp.Error != "" {
		b.recordPluginStatus(ctx, p.Manifest.ID, "error", resp.Error)
		return resp, errors.New(resp.Error)
	}
	b.recordPluginStatus(ctx, p.Manifest.ID, "ready", "")
	return resp, nil
}

func (b *Bus) recordPluginStatus(ctx context.Context, pluginID, status, lastErr string) {
	b.mu.Lock()
	if p, ok := b.plugins[pluginID]; ok {
		p.LastStatus = status
		p.LastError = lastErr
	}
	b.mu.Unlock()
	_, _ = b.DB.Exec(ctx, `UPDATE plugins SET last_status=$1, last_error=$2, updated_at=$3 WHERE id=$4`,
		status, lastErr, time.Now().UTC().Format(time.RFC3339Nano), pluginID)
}

// CallService routes a cross-language capability call transparently to the enabled provider plugin.
func (b *Bus) CallService(ctx context.Context, capability string, payload map[string]any) (any, string, error) {
	b.mu.RLock()
	topo := NewTopology(b.plugins)
	provider, found := topo.ResolveProvider(capability)
	b.mu.RUnlock()
	if !found {
		return nil, "", fmt.Errorf("no enabled plugin provides capability %q", capability)
	}
	resp, err := b.invokePlugin(ctx, provider, InvokeRequest{
		Action:     "service",
		Capability: capability,
		Payload:    payload,
	}, 30*time.Second)
	if err != nil {
		return nil, provider.Manifest.ID, err
	}
	return resp.Result, provider.Manifest.ID, nil
}

// EmitEvent dispatches a core event asynchronously to all enabled plugins subscribing to eventName.
func (b *Bus) EmitEvent(eventName string, payload map[string]any) {
	b.mu.RLock()
	targets := []*LoadedPlugin{}
	for _, p := range b.plugins {
		if !p.Enabled || !p.Manifest.HasPermission("events") {
			continue
		}
		for _, ev := range p.Manifest.Events {
			if ev == eventName || ev == "*" {
				targets = append(targets, p)
				break
			}
		}
	}
	b.mu.RUnlock()

	for _, plugin := range targets {
		go func(p *LoadedPlugin) {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if _, err := b.invokePlugin(ctx, p, InvokeRequest{
				Action:  "event",
				Event:   eventName,
				Payload: payload,
			}, 20*time.Second); err != nil {
				b.Logger.Warn("plugin event dispatch failed", "plugin", p.Manifest.ID, "event", eventName, "error", err)
			}
		}(plugin)
	}
}

func (b *Bus) resolveScraper(pluginID, target string) (*LoadedPlugin, []string, error) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if strings.TrimSpace(pluginID) != "" {
		p, ok := b.plugins[pluginID]
		if !ok {
			return nil, nil, fmt.Errorf("plugin %q not found", pluginID)
		}
		if !p.Enabled {
			return nil, nil, fmt.Errorf("plugin %q is disabled", pluginID)
		}
		return p, nil, nil
	}
	topo := NewTopology(b.plugins)
	if p, groups, ok := topo.MatchURL(strings.TrimSpace(target)); ok {
		return p, groups, nil
	}
	return nil, nil, fmt.Errorf("no enabled scraper plugin matches target %q", target)
}

// Preview invokes a scraper plugin in read-only mode without writing to disk or database.
func (b *Bus) Preview(ctx context.Context, pluginID, target string) (InvokeResponse, string, error) {
	p, groups, err := b.resolveScraper(pluginID, target)
	if err != nil {
		return InvokeResponse{}, "", err
	}
	resp, err := b.invokePlugin(ctx, p, InvokeRequest{
		Action: "preview",
		Payload: map[string]any{
			"target": target,
			"groups": groups,
		},
	}, 45*time.Second)
	return resp, p.Manifest.ID, err
}

// Scrape executes a scraper plugin and ingests all yielded artworks & posts via Go Core.
func (b *Bus) Scrape(ctx context.Context, actor *auth.User, pluginID, target string, opts ScrapeOptions) (ScrapeOutcome, error) {
	p, groups, err := b.resolveScraper(pluginID, target)
	if err != nil {
		return ScrapeOutcome{}, err
	}

	logID, _ := appcrypto.RandomToken(12)
	now := time.Now().UTC()
	var userID string
	var username string
	if actor != nil {
		userID = actor.ID
		username = actor.Username
	}
	_, _ = b.DB.Exec(ctx,
		`INSERT INTO plugin_sync_logs(id, plugin_id, user_id, target_input, status, created_at)
		 VALUES($1,$2,$3,$4,'running',$5)`,
		logID, p.Manifest.ID, nullableStr(userID), target, now.Format(time.RFC3339Nano),
	)

	finishLog := func(status string, assetsCreated, postsCreated int, keys []string, errMsg string) SyncLogItem {
		fin := time.Now().UTC()
		if keys == nil {
			keys = []string{}
		}
		keysJSON, _ := json.Marshal(keys)
		_, _ = b.DB.Exec(ctx,
			`UPDATE plugin_sync_logs SET status=$1, assets_created=$2, posts_created=$3, asset_keys_json=$4, error_message=$5, finished_at=$6 WHERE id=$7`,
			status, assetsCreated, postsCreated, string(keysJSON), errMsg, fin.Format(time.RFC3339Nano), logID,
		)
		return SyncLogItem{
			ID:            logID,
			PluginID:      p.Manifest.ID,
			UserID:        userID,
			TargetInput:   target,
			Status:        status,
			AssetsCreated: assetsCreated,
			PostsCreated:  postsCreated,
			AssetKeys:     keys,
			ErrorMessage:  errMsg,
			CreatedAt:     now,
			FinishedAt:    &fin,
		}
	}

	resp, err := b.invokePlugin(ctx, p, InvokeRequest{
		Action: "scrape",
		Payload: map[string]any{
			"target": target,
			"groups": groups,
		},
	}, 2*time.Minute)
	if err != nil {
		logItem := finishLog("failed", 0, 0, nil, err.Error())
		return ScrapeOutcome{Log: logItem, PluginID: p.Manifest.ID}, err
	}

	proxyURL, _ := p.Config["proxy_url"].(string)
	ingestedAssets := []gallery.AssetView{}
	ingestedKeys := []string{}
	ingestedPosts := []archive.GalleryPost{}

	for _, art := range resp.Artworks {
		views, err := b.IngestArtworkRecord(ctx, art, userID, username, proxyURL, opts)
		if err != nil {
			logItem := finishLog("failed", len(ingestedAssets), len(ingestedPosts), ingestedKeys, err.Error())
			return ScrapeOutcome{Log: logItem, Assets: ingestedAssets, Posts: ingestedPosts, PluginID: p.Manifest.ID}, err
		}
		for _, v := range views {
			ingestedAssets = append(ingestedAssets, v)
			ingestedKeys = append(ingestedKeys, v.AssetKey)
		}
	}

	for _, postRec := range resp.Posts {
		savedPost, err := b.IngestPostRecord(ctx, postRec, ingestedKeys)
		if err != nil {
			logItem := finishLog("failed", len(ingestedAssets), len(ingestedPosts), ingestedKeys, err.Error())
			return ScrapeOutcome{Log: logItem, Assets: ingestedAssets, Posts: ingestedPosts, PluginID: p.Manifest.ID}, err
		}
		ingestedPosts = append(ingestedPosts, savedPost)
	}

	logItem := finishLog("succeeded", len(ingestedAssets), len(ingestedPosts), ingestedKeys, "")
	return ScrapeOutcome{
		Log:      logItem,
		Assets:   ingestedAssets,
		Posts:    ingestedPosts,
		PluginID: p.Manifest.ID,
	}, nil
}

// IngestArtworkRecord downloads (or decodes inline) media from a declarative ArtworkRecord and archives it into Go Core.
func (b *Bus) IngestArtworkRecord(
	ctx context.Context,
	art ArtworkRecord,
	uploaderUserID, uploaderUsername, proxyURL string,
	opts ScrapeOptions,
) ([]gallery.AssetView, error) {
	if len(art.Media) == 0 {
		return nil, nil
	}
	source := strings.ToLower(strings.TrimSpace(art.Source))
	if source == "" {
		source = "plugin"
	}
	creator := archive.CreatorDirSegment(art.ArtistID, art.ArtistName, uploaderUsername)
	scrapedNow := time.Now().UTC()

	var pubTime, updTime *time.Time
	if t, err := parseFlexTime(art.PublishedAt); err == nil {
		pubTime = &t
	}
	if t, err := parseFlexTime(art.SourceUpdatedAt); err == nil {
		updTime = &t
	}
	artworkDate := archive.NormalizeDateValue(art.ArtworkDate)
	if artworkDate == "" && pubTime != nil {
		artworkDate = pubTime.UTC().Format("2006-01-02")
	}

	srcTagDetails := make([]tags.SourceTagDetail, 0, len(art.SourceTagDetails))
	for _, d := range art.SourceTagDetails {
		srcTagDetails = append(srcTagDetails, tags.SourceTagDetail{
			Name:           d.Name,
			TranslatedName: d.TranslatedName,
			Locale:         d.Locale,
		})
	}

	out := make([]gallery.AssetView, 0, len(art.Media))
	for idx, m := range art.Media {
		var content []byte
		var err error
		if m.InlineB64 != "" {
			content, err = base64.StdEncoding.DecodeString(m.InlineB64)
			if err != nil {
				return out, fmt.Errorf("decode inline_base64: %w", err)
			}
		} else if m.URL != "" {
			content, err = downloadMedia(ctx, m.URL, m.Headers, proxyURL, 128<<20)
			if err != nil {
				return out, fmt.Errorf("download media %s: %w", m.URL, err)
			}
		} else {
			continue
		}

		pageIdx := m.PageIndex
		if pageIdx == nil && len(art.Media) > 1 {
			p := idx
			pageIdx = &p
		}
		filename := strings.TrimSpace(m.Filename)
		if filename == "" && m.URL != "" {
			if u, uErr := url.Parse(m.URL); uErr == nil {
				filename = path.Base(u.Path)
			}
		}
		if filename == "" || filename == "/" || filename == "." {
			filename = fmt.Sprintf("%s_p%d.png", art.SourceID, idx)
		}

		stem := art.SourceID
		if pageIdx != nil {
			stem = fmt.Sprintf("%s_p%d", art.SourceID, *pageIdx)
		}
		stored, err := b.Gallery.Store.SaveOriginal(bytes.NewReader(content), source, creator, stem, filename)
		if err != nil {
			return out, err
		}

		localAbs, err := archive.SafeJoinUnder(b.Gallery.Store.Root, stored.RelPath)
		if err != nil {
			return out, err
		}
		tz := b.Gallery.MediaCfg.ExifTimezone
		if tz == "" {
			tz = "UTC"
		}
		exifRes := exif.ExtractFile(localAbs, tz)
		extra := map[string]any{}
		for k, v := range art.Extra {
			extra[k] = v
		}
		exifRes.MergeIntoExtra(extra)

		wPtr, hPtr := m.Width, m.Height
		if wPtr == nil && stored.Width > 0 {
			w := stored.Width
			wPtr = &w
		}
		if hPtr == nil && stored.Height > 0 {
			h := stored.Height
			hPtr = &h
		}
		mimeType := m.MimeType
		if mimeType == "" {
			mimeType = stored.MimeType
		}
		isAI := art.IsAIGenerated
		if isAI == nil && exifRes.AIGeneration != nil {
			t := true
			isAI = &t
		}
		isAnim := m.IsAnimated
		if isAnim == nil {
			isAnim = art.IsAnimated
		}

		strategyName := strings.TrimSpace(opts.StorageStrategy)
		if strategyName == "" && b.Gallery.Storage != nil {
			strategyName = b.Gallery.Storage.DefaultName()
		}
		if strategyName == "" {
			strategyName = "local"
		}
		if b.Gallery.Storage != nil && strategyName != "local" {
			if bk, bErr := b.Gallery.Storage.Backend(strategyName); bErr == nil && bk.IsRemote() {
				if pushErr := b.Gallery.Storage.PushLocalFile(ctx, strategyName, stored.RelPath, localAbs, mimeType); pushErr != nil {
					return out, pushErr
				}
				if !stored.Reused {
					_ = os.Remove(localAbs)
				}
			}
		}

		vis := strings.TrimSpace(opts.Visibility)
		if vis == "" {
			vis = "public"
		}
		meta := archive.AssetMetadata{
			Source:           source,
			SourceID:         art.SourceID,
			PageIndex:        pageIdx,
			Title:            art.Title,
			ArtistID:         art.ArtistID,
			ArtistName:       art.ArtistName,
			OriginalURL:      art.OriginalURL,
			OriginalFilename: filename,
			OriginalPath:     stored.RelPath,
			StorageStrategy:  strategyName,
			FileSHA256:       stored.SHA256,
			FileSize:         stored.Size,
			MimeType:         mimeType,
			Width:            wPtr,
			Height:           hPtr,
			SourceType:       art.SourceType,
			AgeRating:        art.AgeRating,
			IsAIGenerated:    isAI,
			IsAnimated:       isAnim,
			SourceTags:       art.SourceTags,
			SourceTagDetails: srcTagDetails,
			CanonicalTags:    art.CanonicalTags,
			ArtworkDate:      artworkDate,
			PublishedAt:      pubTime,
			SourceUpdatedAt:  updTime,
			CapturedAt:       exifRes.CapturedAt,
			ScrapedAt:        &scrapedNow,
			IngestedAt:       scrapedNow,
			UploaderUserID:   uploaderUserID,
			UploaderUsername: uploaderUsername,
			Visibility:       vis,
			Extra:            extra,
		}
		view, err := b.Gallery.UpsertAsset(ctx, meta, "")
		if err != nil {
			return out, err
		}
		if b.Gallery.Media != nil && b.Gallery.Media.Status().Available {
			_, _ = b.Gallery.Media.Enqueue(ctx, view.AssetKey, "auto")
		}
		out = append(out, view)
		b.EmitEvent("asset.created", map[string]any{"asset_key": view.AssetKey, "source": view.Source})
	}
	return out, nil
}

func (b *Bus) IngestPostRecord(ctx context.Context, rec PostRecord, linkedAssetKeys []string) (archive.GalleryPost, error) {
	var postedAt *time.Time
	if t, err := parseFlexTime(rec.PostedAt); err == nil {
		postedAt = &t
	}
	atts := make([]archive.PostAttachment, 0, len(rec.Attachments))
	for i, a := range rec.Attachments {
		ak := a.AssetKey
		if ak == "" && i < len(linkedAssetKeys) {
			ak = linkedAssetKeys[i]
		}
		atts = append(atts, archive.PostAttachment{
			AssetKey:     ak,
			RemoteURL:    a.RemoteURL,
			ThumbnailURL: a.ThumbnailURL,
			MimeType:     a.MimeType,
			Width:        a.Width,
			Height:       a.Height,
			Description:  a.Description,
			IsSensitive:  a.IsSensitive,
		})
	}
	if len(atts) == 0 && len(linkedAssetKeys) > 0 {
		for _, k := range linkedAssetKeys {
			atts = append(atts, archive.PostAttachment{AssetKey: k})
		}
	}
	post := archive.GalleryPost{
		Source:          rec.Source,
		SourceID:        rec.SourceID,
		AuthorID:        rec.AuthorID,
		AuthorName:      rec.AuthorName,
		AuthorHandle:    rec.AuthorHandle,
		AuthorAvatarURL: rec.AuthorAvatarURL,
		Content:         rec.Content,
		ContentWarning:  rec.ContentWarning,
		PostedAt:        postedAt,
		ScrapedAt:       time.Now().UTC(),
		SourceURL:       rec.SourceURL,
		Language:        rec.Language,
		Visibility:      rec.Visibility,
		AgeRating:       rec.AgeRating,
		Tags:            rec.Tags,
		CanonicalTags:   rec.CanonicalTags,
		Attachments:     atts,
		Metrics:         rec.Metrics,
		Extra:           rec.Extra,
	}
	saved, err := b.Gallery.UpsertPost(ctx, post)
	if err == nil {
		b.EmitEvent("post.created", map[string]any{"post_key": saved.PostKey, "source": saved.Source})
	}
	return saved, err
}

func (b *Bus) ListSyncLogs(ctx context.Context, pluginID string, limit int) ([]SyncLogItem, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	where := "1=1"
	args := []any{}
	if strings.TrimSpace(pluginID) != "" {
		where = "plugin_id=$1"
		args = append(args, strings.TrimSpace(pluginID))
	}
	args = append(args, limit)
	rows, err := b.DB.Query(ctx,
		fmt.Sprintf(`SELECT id, plugin_id, user_id, target_input, status, assets_created, posts_created, asset_keys_json, error_message, created_at, finished_at
		 FROM plugin_sync_logs WHERE %s ORDER BY created_at DESC LIMIT $%d`, where, len(args)),
		args...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SyncLogItem{}
	for rows.Next() {
		var item SyncLogItem
		var uid, finRaw sql.NullString
		var keysRaw, createdRaw string
		if err := rows.Scan(&item.ID, &item.PluginID, &uid, &item.TargetInput, &item.Status, &item.AssetsCreated, &item.PostsCreated, &keysRaw, &item.ErrorMessage, &createdRaw, &finRaw); err != nil {
			return nil, err
		}
		item.UserID = uid.String
		_ = json.Unmarshal([]byte(keysRaw), &item.AssetKeys)
		if item.AssetKeys == nil {
			item.AssetKeys = []string{}
		}
		if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
			item.CreatedAt = t
		}
		if finRaw.Valid && finRaw.String != "" {
			if t, err := time.Parse(time.RFC3339Nano, finRaw.String); err == nil {
				item.FinishedAt = &t
			}
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func downloadMedia(ctx context.Context, rawURL string, headers map[string]string, proxyURL string, maxBytes int64) ([]byte, error) {
	transport := &http.Transport{TLSHandshakeTimeout: 10 * time.Second}
	if strings.TrimSpace(proxyURL) != "" {
		if pu, err := url.Parse(strings.TrimSpace(proxyURL)); err == nil {
			transport.Proxy = http.ProxyURL(pu)
		}
	}
	client := &http.Client{Transport: transport, Timeout: 60 * time.Second}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 NyaGallery/2.0")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("downloaded media exceeds size limit")
	}
	return data, nil
}

func parseFlexTime(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, errors.New("empty")
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("cannot parse time %q", raw)
}

func nullableStr(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return strings.TrimSpace(s)
}
