package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/nayaccr/nyagallery/internal/api"
	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/config"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/media"
	"github.com/nayaccr/nyagallery/internal/pluginbus"
	"github.com/nayaccr/nyagallery/internal/redisclient"
	"github.com/nayaccr/nyagallery/internal/security"
	"github.com/nayaccr/nyagallery/internal/setup"
	"github.com/nayaccr/nyagallery/internal/storage"
	"github.com/nayaccr/nyagallery/internal/watch"
	"github.com/nayaccr/nyagallery/migrations"
	webassets "github.com/nayaccr/nyagallery/web"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		slog.Error("NyaGallery stopped", "error", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) > 0 {
		switch args[0] {
		case "-h", "--help", "help":
			printRootHelp()
			return nil
		case "-v", "--version", "version":
			fmt.Println("nyagallery", appCLIVersion)
			return nil
		}
	}

	command := "serve"
	if len(args) > 0 && args[0] != "" && args[0][0] != '-' {
		command = args[0]
		args = args[1:]
	}

	switch command {
	case "master":
		return runMasterCLI(args)
	case "generate-secret-key":
		return runGenerateSecretKeyCLI(args)
	case "set-password":
		return runSetPasswordCLI(args)
	case "security-config":
		return runSecurityConfigCLI(args)
	case "init-tags":
		return runInitTagsCLI(args)
	case "posts-seed":
		return runPostsSeedCLI(args)
	case "migrate-metadata":
		return runMigrateMetadataCLI(args)
	case "convert":
		return runConvertCLI(args)
	case "plugin":
		return runPluginCLI(args)
	case "pixiv-sync-pid", "pixiv-sync-user", "misskey-sync-user",
		"x-sync-user", "x-sync-posts", "fanbox-sync-creator", "fanbox-sync-posts":
		return runPlatformSyncShortcut(command, args)
	}

	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	configPath := flags.String("config", "config.yaml", "configuration file path")
	username := flags.String("username", "", "username for create-user / issue-token")
	password := flags.String("password", "", "password for create-user")
	role := flags.String("role", "master", "role for create-user (viewer|editor|admin|master)")
	tokenName := flags.String("name", "cli-token", "name for issue-token")
	scopes := flags.String("scopes", "", "comma-separated permission scopes for issue-token")
	checkHash := flags.Bool("check-hash", true, "verify full SHA-256 content hashes during verify")
	merge := flags.Bool("merge", false, "preserve existing rows when running rebuild-db")
	genCacheAfter := flags.Bool("generate-cache", false, "generate preview/thumbnail caches after rebuild-db")
	workers := flags.Int("workers", 2, "worker concurrency for generate-cache")
	force := flags.Bool("force", false, "regenerate existing previews/thumbnails during generate-cache")
	uvMirror := flags.String("mirror", "", "optional release mirror URL prefix for bootstrap-uv")
	prepareEnv := flags.Bool("prepare-env", false, "also create the shared Python 3.12 venv during bootstrap-uv")
	if err := flags.Parse(args); err != nil {
		return err
	}

	cfg, err := config.Load(*configPath)
	if err != nil {
		return err
	}

	if command == "bootstrap-uv" {
		runner := pluginbus.NewPythonRunner(cfg.Plugins.RuntimesDir, "./sdk/python")
		runner.ConfiguredUVPath = cfg.Plugins.UVPath
		runner.ConfiguredPythonPath = cfg.Plugins.PythonPath
		res, err := runner.BootstrapUV(context.Background(), *uvMirror, *prepareEnv, *force)
		if err != nil {
			return err
		}
		out, _ := json.MarshalIndent(res, "", "  ")
		fmt.Println(string(out))
		return nil
	}

	if (command == "serve" && !cfg.Initialized()) || command == "setup" {
		if err := serveSetup(cfg, *configPath); err != nil {
			return err
		}
		if command == "setup" {
			return nil
		}
		// Reload saved config and proceed seamlessly into serving mode.
		cfg, err = config.Load(*configPath)
		if err != nil {
			return err
		}
		if !cfg.Initialized() {
			return nil
		}
	}

	box, err := appcrypto.NewBox(cfg.Security.MasterKey)
	if err != nil {
		return fmt.Errorf("initialize crypto box: %w", err)
	}
	ctx := context.Background()
	db, err := database.Open(ctx, cfg.Database.Driver, cfg.Database.URL, cfg.Database.MaxConns)
	if err != nil {
		return err
	}
	defer db.Close()

	if err := database.MigrateFS(ctx, db, migrations.FS, "."); err != nil {
		return err
	}

	authSvc := &auth.Service{DB: db, Box: box}
	store := archive.NewStore(cfg.Storage.Root)

	switch command {
	case "migrate":
		slog.Info("migrations applied", "dialect", db.Dialect)
		return nil

	case "create-user":
		if *username == "" || *password == "" {
			return errors.New("create-user requires --username and --password")
		}
		u, err := authSvc.UpsertAdminUser(ctx, *username, *password, *role)
		if err != nil {
			return err
		}
		slog.Info("user saved", "username", u.Username, "role", u.Role, "id", u.ID)
		return nil

	case "issue-token":
		if *username == "" {
			return errors.New("issue-token requires --username")
		}
		var userID string
		if err := db.QueryRow(ctx, `SELECT id FROM users WHERE username=$1`, *username).Scan(&userID); err != nil {
			return fmt.Errorf("user %q not found: %w", *username, err)
		}
		var scopeList []string
		for _, s := range strings.Split(*scopes, ",") {
			if t := strings.TrimSpace(s); t != "" {
				scopeList = append(scopeList, t)
			}
		}
		raw, meta, err := authSvc.IssueAPIToken(ctx, userID, *tokenName, scopeList, nil)
		if err != nil {
			return err
		}
		out, _ := json.MarshalIndent(map[string]any{"token": raw, "meta": meta}, "", "  ")
		fmt.Println(string(out))
		return nil

	case "rebuild-db":
		galSvc, err := gallery.NewService(db, store)
		if err != nil {
			return err
		}
		report, err := galSvc.RebuildDBWithOptions(ctx, *merge)
		if err != nil {
			return err
		}
		out, _ := json.MarshalIndent(report, "", "  ")
		fmt.Println(string(out))
		if *genCacheAfter {
			storageMgr, err := storage.NewManager(ctx, db, box, cfg.Storage.Root)
			if err != nil {
				return err
			}
			galSvc.Storage = storageMgr
			galSvc.MediaCfg = cfg.Media
			return runGenerateCache(ctx, cfg, db, store, galSvc, *workers, *force)
		}
		return nil

	case "verify":
		report, err := store.VerifyOriginals(ctx, *checkHash)
		if err != nil {
			return err
		}
		out, _ := json.MarshalIndent(report, "", "  ")
		fmt.Println(string(out))
		if len(report.Issues) > 0 {
			return fmt.Errorf("archive verification found %d issue(s)", len(report.Issues))
		}
		return nil

	case "generate-cache":
		galSvc, err := gallery.NewService(db, store)
		if err != nil {
			return err
		}
		storageMgr, err := storage.NewManager(ctx, db, box, cfg.Storage.Root)
		if err != nil {
			return err
		}
		galSvc.Storage = storageMgr
		galSvc.MediaCfg = cfg.Media
		return runGenerateCache(ctx, cfg, db, store, galSvc, *workers, *force)

	case "serve":
		galSvc, err := gallery.NewService(db, store)
		if err != nil {
			return err
		}
		return serve(cfg, *configPath, db, box, authSvc, galSvc)

	default:
		printRootHelp()
		return fmt.Errorf("unknown command %q (run 'nyagallery help' to see all supported commands)", command)
	}
}

func resolveWebRoot() string {
	if v, ok := os.LookupEnv("NYAGALLERY_WEB_ROOT"); ok {
		return v
	}
	return "web/out"
}

func serveSetup(cfg config.Config, configPath string) error {
	setupServer := &setup.Server{
		ConfigPath: configPath,
		WebRoot:    resolveWebRoot(),
		EmbedWeb:   webassets.EmbeddedFS(),
		Config:     cfg,
		Done:       make(chan struct{}),
	}
	httpServer := &http.Server{
		Addr:         cfg.HTTP.Address,
		Handler:      setupServer.Handler(),
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 5 * time.Minute,
	}
	setupURL := "http://" + cfg.HTTP.Address + "/setup"
	if strings.HasPrefix(cfg.HTTP.Address, ":") {
		setupURL = "http://127.0.0.1" + cfg.HTTP.Address + "/setup"
	}
	slog.Info("NyaGallery setup required", "address", cfg.HTTP.Address, "url", setupURL)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() { errCh <- httpServer.ListenAndServe() }()
	select {
	case <-setupServer.Done:
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
		return nil
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return httpServer.Shutdown(shutdownCtx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func serve(cfg config.Config, configPath string, db *database.DB, box *appcrypto.Box, authSvc *auth.Service, galSvc *gallery.Service) error {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	var rdb *redisclient.Client
	if cfg.Redis.Enabled {
		var rErr error
		rdb, rErr = redisclient.Open(ctx, cfg.Redis)
		if rErr != nil {
			slog.Warn("Redis enabled but initial ping failed; falling back gracefully until reachable", "error", rErr)
		} else if rdb != nil {
			slog.Info("Redis connected", "addr", cfg.Redis.Host, "db", cfg.Redis.DB)
		}
		if rdb != nil {
			defer rdb.Close()
			authSvc.Cache = rdb
		}
	}

	storageMgr, err := storage.NewManager(ctx, db, box, cfg.Storage.Root)
	if err != nil {
		return fmt.Errorf("init storage manager: %w", err)
	}
	galSvc.Storage = storageMgr
	galSvc.MediaCfg = cfg.Media

	mediaQueue := media.NewQueue(db, cfg.Media, cfg.Storage.Root, func(rctx context.Context, assetKey string) (media.AssetSourceInfo, string, error) {
		asset, err := galSvc.GetAsset(rctx, assetKey)
		if err != nil {
			return media.AssetSourceInfo{}, "", err
		}
		localAbs, _, err := galSvc.ResolveLocalFilePath(rctx, assetKey, "original")
		if err != nil {
			return media.AssetSourceInfo{}, "", err
		}
		isAnim := asset.IsAnimated != nil && *asset.IsAnimated
		return media.AssetSourceInfo{
			AssetKey:        asset.AssetKey,
			OriginalPath:    asset.OriginalPath,
			StorageStrategy: asset.StorageStrategy,
			MimeType:        asset.MimeType,
			SourceType:      asset.SourceType,
			IsAnimated:      isAnim,
			UgoiraFrames:    media.ExtractUgoiraFramesFromExtra(asset.Extra),
		}, localAbs, nil
	}, slog.Default())
	galSvc.Media = mediaQueue
	mediaQueue.Start(ctx)

	watchMgr := watch.NewManager(db, galSvc, slog.Default())
	watchMgr.Start(ctx)

	var bus *pluginbus.Bus
	if cfg.Plugins.Enabled {
		localBase := cfg.HTTP.PublicBaseURL
		if strings.HasPrefix(cfg.HTTP.Address, ":") {
			localBase = "http://127.0.0.1" + cfg.HTTP.Address
		}
		bus, err = pluginbus.NewBus(ctx, db, box, galSvc, cfg.Plugins.Directory, cfg.Plugins.RuntimesDir, localBase, slog.Default())
		if err != nil {
			return fmt.Errorf("init plugin bus: %w", err)
		}
		bus.Python.ConfiguredPythonPath = cfg.Plugins.PythonPath
		bus.Python.ConfiguredUVPath = cfg.Plugins.UVPath
		bus.Python.AutoBootstrapUV = cfg.Plugins.AutoBootstrapUV
		defer bus.Close(context.Background())
	}

	guard := security.NewGuard(ctx, db, cfg.Security.RegistrationMode, cfg.Security.AllowGuestView)
	if rdb != nil {
		guard.Redis = rdb
	}
	auditStore := security.NewAuditStore(db)

	apiServer := &api.Server{
		Config:     cfg,
		ConfigPath: configPath,
		DB:         db,
		Redis:      rdb,
		Auth:       authSvc,
		Gallery:  galSvc,
		Import:   gallery.NewImportManager(galSvc),
		Storage:  storageMgr,
		Media:    mediaQueue,
		Watch:    watchMgr,
		Plugins:  bus,
		Guard:    guard,
		Audit:    auditStore,
		WebRoot:  resolveWebRoot(),
		EmbedWeb: webassets.EmbeddedFS(),
		Logger:   slog.Default(),
	}
	readHeaderTimeout := cfg.HTTP.ReadTimeout
	if readHeaderTimeout <= 0 {
		readHeaderTimeout = 30 * time.Second
	}
	writeTimeout := cfg.HTTP.WriteTimeout
	if writeTimeout < 5*time.Minute {
		writeTimeout = 5 * time.Minute
	}
	httpServer := &http.Server{
		Addr:              cfg.HTTP.Address,
		Handler:           apiServer.Handler(),
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       15 * time.Minute,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		slog.Info("NyaGallery Go Core listening", "address", cfg.HTTP.Address, "dialect", db.Dialect, "storage", cfg.Storage.Root)
		errCh <- httpServer.ListenAndServe()
	}()
	select {
	case <-ctx.Done():
		shutdownCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		return httpServer.Shutdown(shutdownCtx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func runGenerateCache(ctx context.Context, cfg config.Config, db *database.DB, store *archive.Store, galSvc *gallery.Service, workers int, force bool) error {
	if workers <= 0 {
		workers = 2
	}
	if workers > 8 {
		workers = 8
	}
	queue := media.NewQueue(db, cfg.Media, store.Root, nil, slog.Default())
	if !queue.Status().Available {
		return errors.New("ffmpeg binary not found (install ffmpeg in PATH or storage/tools/ffmpeg)")
	}

	rows, err := db.Query(ctx, `SELECT asset_key FROM assets WHERE deletion_status IS NULL OR deletion_status='' ORDER BY ingested_at DESC`)
	if err != nil {
		return err
	}
	keys := []string{}
	for rows.Next() {
		var k string
		if rows.Scan(&k) == nil && k != "" {
			keys = append(keys, k)
		}
	}
	rows.Close()

	var processed, skipped, failed atomic.Int64
	started := time.Now()
	jobs := make(chan string, len(keys))
	for _, k := range keys {
		jobs <- k
	}
	close(jobs)

	hasCachedPreview := func(rel string) bool {
		if !strings.HasPrefix(rel, "original/") {
			return false
		}
		base := strings.TrimPrefix(rel, "original/")
		noExt := strings.TrimSuffix(base, filepath.Ext(base))
		if strings.HasSuffix(strings.ToLower(base), ".ugoira.zip") {
			noExt = base[:len(base)-len(".ugoira.zip")]
		}
		for _, ext := range []string{".avif", ".webp", ".jpg"} {
			p, pErr := archive.SafeJoinUnder(store.Root, "preview/"+noExt+ext)
			if pErr == nil {
				if info, sErr := os.Stat(p); sErr == nil && info.Size() > 0 {
					return true
				}
			}
		}
		return false
	}

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for key := range jobs {
				if ctx.Err() != nil {
					return
				}
				asset, err := galSvc.GetAsset(ctx, key)
				if err != nil {
					failed.Add(1)
					continue
				}
				if !force && hasCachedPreview(asset.OriginalPath) {
					skipped.Add(1)
					continue
				}
				localAbs, _, err := galSvc.ResolveLocalFilePath(ctx, key, "original")
				if err != nil {
					failed.Add(1)
					continue
				}
				isAnim := asset.IsAnimated != nil && *asset.IsAnimated
				_, err = queue.ProcessAsset(ctx, media.AssetSourceInfo{
					AssetKey:        asset.AssetKey,
					OriginalPath:    asset.OriginalPath,
					StorageStrategy: asset.StorageStrategy,
					MimeType:        asset.MimeType,
					SourceType:      asset.SourceType,
					IsAnimated:      isAnim,
					UgoiraFrames:    media.ExtractUgoiraFramesFromExtra(asset.Extra),
				}, localAbs, "auto")
				if err != nil {
					slog.Warn("generate-cache failed", "asset_key", key, "error", err)
					failed.Add(1)
					continue
				}
				processed.Add(1)
			}
		}()
	}
	wg.Wait()

	out, _ := json.MarshalIndent(map[string]any{
		"total":       len(keys),
		"generated":   processed.Load(),
		"skipped":     skipped.Load(),
		"failed":      failed.Load(),
		"duration_ms": time.Since(started).Milliseconds(),
	}, "", "  ")
	fmt.Println(string(out))
	return nil
}
