package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/pluginbus"
	"github.com/nayaccr/nyagallery/internal/storage"
)

func printPluginHelp() {
	fmt.Print(`NyaGallery plugin management & developer toolchain

Usage:
  nyagallery plugin <subcommand> [flags]

Management & Execution (uses config.yaml):
  list               List discovered bundled and user plugins
  enable <id>        Enable a plugin (validates dependency DAG)
  disable <id>       Disable a plugin (-force to override dependents)
  config <id>        Show or update plugin configuration (-set key=value)
  sync <target...>   Run a scraper plugin and ingest artworks/posts (-dry-run for preview)
  run                Invoke an explicit plugin RPC action (health|preview|scrape|service|event)

Developer Toolchain (works without config.yaml):
  init <name>        Create a v2 plugin scaffold (-runtime python|wasm|native)
  check <path>       Validate plugin.json, entrypoint, permissions, and SDK usage
  test <path>        Run sandboxed RPC contract tests (health / events / services)
  dev <path>         Watch a plugin directory and re-run contract tests on every edit

Common flags:
  -config <path>     Configuration file path (default "config.yaml")
  -json              Output machine-readable JSON
`)
}

func openPluginBusForCLI(ctx context.Context, env *cliEnv) (*pluginbus.Bus, *gallery.Service, error) {
	galSvc, err := gallery.NewService(env.DB, env.Store)
	if err != nil {
		return nil, nil, err
	}
	storageMgr, err := storage.NewManager(ctx, env.DB, env.Box, env.Config.Storage.Root)
	if err != nil {
		return nil, nil, err
	}
	galSvc.Storage = storageMgr
	galSvc.MediaCfg = env.Config.Media

	bus, err := pluginbus.NewBus(
		ctx,
		env.DB,
		env.Box,
		galSvc,
		env.Config.Plugins.Directory,
		env.Config.Plugins.RuntimesDir,
		env.Config.HTTP.PublicBaseURL,
		slog.Default(),
	)
	if err != nil {
		return nil, nil, err
	}
	bus.Python.ConfiguredPythonPath = env.Config.Plugins.PythonPath
	bus.Python.ConfiguredUVPath = env.Config.Plugins.UVPath
	bus.Python.AutoBootstrapUV = env.Config.Plugins.AutoBootstrapUV
	return bus, galSvc, nil
}

func runPluginCLI(args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		printPluginHelp()
		return nil
	}
	sub := strings.ToLower(strings.TrimSpace(args[0]))
	subArgs := args[1:]

	switch sub {
	case "init":
		return runPluginInitCLI(subArgs)
	case "check":
		return runPluginCheckCLI(subArgs)
	case "test":
		return runPluginTestCLI(subArgs)
	case "dev":
		return runPluginDevCLI(subArgs)
	case "list", "ls":
		return runPluginListCLI(subArgs)
	case "enable":
		return runPluginToggleCLI(subArgs, true)
	case "disable":
		return runPluginToggleCLI(subArgs, false)
	case "config":
		return runPluginConfigCLI(subArgs)
	case "sync":
		return runPluginSyncCLI(subArgs, "")
	case "run":
		return runPluginInvokeCLI(subArgs)
	default:
		printPluginHelp()
		return fmt.Errorf("unknown plugin subcommand %q", sub)
	}
}

func runPluginInitCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{"json": true})
	fs := flag.NewFlagSet("plugin init", flag.ContinueOnError)
	runtimeKind := fs.String("runtime", "python", "plugin runtime (python|wasm|native)")
	targetDir := fs.String("dir", ".", "parent directory for new plugin folder")
	title := fs.String("title", "", "human-readable plugin title")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: nyagallery plugin init <plugin-id> [-runtime python|wasm|native] [-dir .] [-title ...]")
	}
	created, err := pluginbus.InitPluginScaffold(fs.Arg(0), *runtimeKind, *targetDir, *title)
	if err != nil {
		return err
	}
	if *asJSON {
		return printCLIJSON(map[string]any{"ok": true, "path": created, "runtime": *runtimeKind})
	}
	fmt.Printf("Created plugin scaffold at %s (runtime=%s)\n", created, *runtimeKind)
	return nil
}

func runPluginCheckCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{"json": true})
	fs := flag.NewFlagSet("plugin check", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: nyagallery plugin check <plugin-dir> [-json]")
	}
	res := pluginbus.CheckPluginDir(fs.Arg(0))
	if *asJSON {
		_ = printCLIJSON(res)
	} else {
		status := "PASS"
		if !res.OK {
			status = "FAIL"
		}
		fmt.Printf("[%s] plugin check %s\n", status, res.Path)
		if res.Manifest != nil {
			fmt.Printf("  id=%s version=%s runtime=%s api=%s\n",
				res.Manifest.ID, res.Manifest.Version, res.Manifest.Runtime, res.Manifest.APIVersion)
		}
		for _, w := range res.Warnings {
			fmt.Printf("  WARN: %s\n", w)
		}
		for _, e := range res.Errors {
			fmt.Printf("  ERR:  %s\n", e)
		}
	}
	if !res.OK {
		return fmt.Errorf("plugin check failed (%d error(s))", len(res.Errors))
	}
	return nil
}

func resolveRuntimeHintsFromOptionalConfig(configPath string) (runtimesDir, pyPath, uvPath string) {
	runtimesDir = "./storage/runtimes"
	if cfg, err := config.Load(configPath); err == nil {
		if cfg.Plugins.RuntimesDir != "" {
			runtimesDir = cfg.Plugins.RuntimesDir
		}
		pyPath = cfg.Plugins.PythonPath
		uvPath = cfg.Plugins.UVPath
	}
	return
}

func runPluginTestCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{"json": true})
	fs := flag.NewFlagSet("plugin test", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "optional config.yaml for python/uv runtime paths")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: nyagallery plugin test <plugin-dir> [-config config.yaml] [-json]")
	}
	runtimesDir, pyPath, uvPath := resolveRuntimeHintsFromOptionalConfig(*configPath)
	res := pluginbus.TestPluginContract(context.Background(), fs.Arg(0), runtimesDir, "./sdk/python", pyPath, uvPath)
	if *asJSON {
		_ = printCLIJSON(res)
	} else {
		status := "PASS"
		if !res.OK {
			status = "FAIL"
		}
		fmt.Printf("[%s] plugin contract test %s (id=%s runtime=%s)\n", status, res.Path, res.PluginID, res.Runtime)
		for _, c := range res.Checks {
			mark := "OK"
			if !c.OK {
				mark = "FAIL"
			}
			line := fmt.Sprintf("  [%s] %s (%dms)", mark, c.Name, c.DurationMS)
			if c.Error != "" {
				line += " - " + c.Error
			} else if c.Detail != "" {
				line += " - " + c.Detail
			}
			fmt.Println(line)
		}
	}
	if !res.OK {
		return fmt.Errorf("plugin contract test failed (%d error(s))", len(res.Errors))
	}
	return nil
}

func pluginDirSignature(dir string) string {
	var b strings.Builder
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if name == "__pycache__" || name == ".git" || name == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		if info, iErr := d.Info(); iErr == nil {
			fmt.Fprintf(&b, "%s:%d:%d;", p, info.Size(), info.ModTime().UnixNano())
		}
		return nil
	})
	return b.String()
}

func runPluginDevCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{"once": true})
	fs := flag.NewFlagSet("plugin dev", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "optional config.yaml for python/uv runtime paths")
	interval := fs.Duration("interval", time.Second, "poll interval for file changes")
	once := fs.Bool("once", false, "run contract tests once and exit")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: nyagallery plugin dev <plugin-dir> [-interval 1s] [-once]")
	}
	targetDir := fs.Arg(0)
	runtimesDir, pyPath, uvPath := resolveRuntimeHintsFromOptionalConfig(*configPath)

	runOnce := func() bool {
		res := pluginbus.TestPluginContract(context.Background(), targetDir, runtimesDir, "./sdk/python", pyPath, uvPath)
		ts := time.Now().Format("15:04:05")
		if res.OK {
			fmt.Printf("[%s] PASS %s (%d checks)\n", ts, res.PluginID, len(res.Checks))
		} else {
			fmt.Printf("[%s] FAIL %s: %s\n", ts, targetDir, strings.Join(res.Errors, "; "))
		}
		return res.OK
	}

	ok := runOnce()
	if *once {
		if !ok {
			return errors.New("plugin dev contract check failed")
		}
		return nil
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	lastSig := pluginDirSignature(targetDir)
	ticker := time.NewTicker(*interval)
	defer ticker.Stop()
	fmt.Printf("Watching %s for changes (Ctrl+C to stop)...\n", targetDir)
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			sig := pluginDirSignature(targetDir)
			if sig != lastSig {
				lastSig = sig
				runOnce()
			}
		}
	}
}

func runPluginListCLI(args []string) error {
	fs := flag.NewFlagSet("plugin list", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	bus, _, err := openPluginBusForCLI(ctx, env)
	if err != nil {
		return err
	}
	defer bus.Close(ctx)

	items := bus.List()
	if *asJSON {
		return printCLIJSON(map[string]any{"items": items, "total": len(items)})
	}
	if len(items) == 0 {
		fmt.Println("No plugins discovered.")
		return nil
	}
	fmt.Printf("Discovered plugins (%d):\n", len(items))
	for _, item := range items {
		state := "disabled"
		if item.Enabled {
			state = "enabled"
		}
		origin := "user"
		if item.Bundled {
			origin = "bundled"
		}
		provides := "-"
		if len(item.Manifest.Provides) > 0 {
			provides = strings.Join(item.Manifest.Provides, ",")
		}
		fmt.Printf("  - %-22s %-8s %-12s v%-7s %-7s provides=%s\n",
			item.Manifest.ID, state, item.Manifest.Runtime, item.Manifest.Version, origin, provides)
	}
	return nil
}

func runPluginToggleCLI(args []string, enable bool) error {
	name := "plugin enable"
	if !enable {
		name = "plugin disable"
	}
	norm := normalizeFlagArgs(args, map[string]bool{"force": true, "json": true})
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	force := fs.Bool("force", false, "force disable even if other enabled plugins depend on it")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return fmt.Errorf("usage: nyagallery %s <plugin-id> [-config config.yaml]", name)
	}
	pluginID := strings.TrimSpace(fs.Arg(0))

	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	bus, _, err := openPluginBusForCLI(ctx, env)
	if err != nil {
		return err
	}
	defer bus.Close(ctx)

	var view pluginbus.PluginView
	if enable {
		view, err = bus.Enable(ctx, pluginID)
	} else {
		view, err = bus.Disable(ctx, pluginID, *force)
	}
	if err != nil {
		return err
	}
	if *asJSON {
		return printCLIJSON(view)
	}
	action := "enabled"
	if !enable {
		action = "disabled"
	}
	fmt.Printf("Plugin %s %s (status=%s)\n", view.Manifest.ID, action, view.LastStatus)
	return nil
}

func parseTypedKV(raw string) (string, any, error) {
	idx := strings.Index(raw, "=")
	if idx <= 0 {
		return "", nil, fmt.Errorf("expected key=value, got %q", raw)
	}
	k := strings.TrimSpace(raw[:idx])
	v := strings.TrimSpace(raw[idx+1:])
	if v == "true" {
		return k, true, nil
	}
	if v == "false" {
		return k, false, nil
	}
	if n, err := strconv.ParseInt(v, 10, 64); err == nil {
		return k, n, nil
	}
	return k, v, nil
}

func runPluginConfigCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{"json": true})
	fs := flag.NewFlagSet("plugin config", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	var setPairs stringSliceFlag
	fs.Var(&setPairs, "set", "set config field as key=value (repeatable)")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: nyagallery plugin config <plugin-id> [-set key=value ...] [-config config.yaml]")
	}
	pluginID := strings.TrimSpace(fs.Arg(0))

	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	bus, _, err := openPluginBusForCLI(ctx, env)
	if err != nil {
		return err
	}
	defer bus.Close(ctx)

	if setPairs.set {
		cur, err := bus.DecryptedConfigForPlugin(pluginID)
		if err != nil {
			return err
		}
		for _, pair := range setPairs.values {
			k, v, err := parseTypedKV(pair)
			if err != nil {
				return err
			}
			cur[k] = v
		}
		view, err := bus.SaveConfig(ctx, pluginID, cur)
		if err != nil {
			return err
		}
		if *asJSON {
			return printCLIJSON(view)
		}
		fmt.Printf("Updated config for plugin %s:\n", pluginID)
		return printCLIJSON(view.Config)
	}

	lp, ok := bus.Get(pluginID)
	if !ok {
		return fmt.Errorf("plugin %q not found", pluginID)
	}
	masked := lp.Manifest.MaskConfig(lp.Config)
	if *asJSON {
		return printCLIJSON(map[string]any{"id": pluginID, "config": masked})
	}
	fmt.Printf("Config for plugin %s (secrets masked):\n", pluginID)
	return printCLIJSON(masked)
}

func runPluginSyncCLI(args []string, forcedPlugin string) error {
	norm := normalizeFlagArgs(args, map[string]bool{
		"dry-run":        true,
		"generate-cache": true,
		"json":           true,
	})
	fs := flag.NewFlagSet("plugin sync", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	pluginID := fs.String("plugin", forcedPlugin, "plugin ID (auto-detected from URL when empty)")
	targetFlag := fs.String("target", "", "target URL or identifier (also accepted as positional args)")
	dryRun := fs.Bool("dry-run", false, "preview only without downloading or writing to storage/database")
	storageStrategy := fs.String("storage-strategy", "", "original storage strategy name")
	visibility := fs.String("visibility", "public", "ingested asset visibility (public|private)")
	dupPolicy := fs.String("duplicate-policy", "skip", "duplicate policy (skip|overwrite|keep_both)")
	genCache := fs.Bool("generate-cache", false, "generate preview/thumbnail caches after syncing")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}

	targets := []string{}
	if strings.TrimSpace(*targetFlag) != "" {
		targets = append(targets, strings.TrimSpace(*targetFlag))
	}
	for _, a := range fs.Args() {
		if t := strings.TrimSpace(a); t != "" {
			targets = append(targets, t)
		}
	}
	if len(targets) == 0 {
		return errors.New("usage: nyagallery plugin sync <target...> [-plugin <id>] [-dry-run] [-config config.yaml]")
	}

	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	bus, galSvc, err := openPluginBusForCLI(ctx, env)
	if err != nil {
		return err
	}
	defer bus.Close(ctx)

	results := make([]any, 0, len(targets))
	for _, target := range targets {
		if *dryRun {
			resp, resolvedID, err := bus.Preview(ctx, *pluginID, target)
			if err != nil {
				return fmt.Errorf("preview %q: %w", target, err)
			}
			results = append(results, map[string]any{
				"dry_run":   true,
				"plugin_id": resolvedID,
				"target":    target,
				"artworks":  resp.Artworks,
				"posts":     resp.Posts,
				"logs":      resp.Logs,
			})
			if !*asJSON {
				fmt.Printf("[DRY-RUN] %s -> %s: %d artwork(s), %d post(s)\n",
					resolvedID, target, len(resp.Artworks), len(resp.Posts))
			}
			continue
		}

		outcome, err := bus.Scrape(ctx, nil, *pluginID, target, pluginbus.ScrapeOptions{
			StorageStrategy: *storageStrategy,
			Visibility:      *visibility,
			DuplicatePolicy: *dupPolicy,
		})
		if err != nil {
			return fmt.Errorf("sync %q: %w", target, err)
		}
		results = append(results, outcome)
		if !*asJSON {
			fmt.Printf("[SYNCED] %s -> %s: %d asset(s), %d post(s)\n",
				outcome.PluginID, target, len(outcome.Assets), len(outcome.Posts))
		}
	}

	if *genCache && !*dryRun {
		if err := runGenerateCache(ctx, env.Config, env.DB, env.Store, galSvc, 2, false); err != nil {
			return err
		}
	}

	if *asJSON {
		if len(results) == 1 {
			return printCLIJSON(results[0])
		}
		return printCLIJSON(map[string]any{"items": results, "total": len(results)})
	}
	return nil
}

func runPluginInvokeCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{"json": true})
	fs := flag.NewFlagSet("plugin run", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	pluginID := fs.String("plugin", "", "plugin ID (required unless -action service with -capability)")
	action := fs.String("action", "health", "RPC action (health|preview|scrape|service|event)")
	capability := fs.String("capability", "", "service capability name when -action service")
	eventName := fs.String("event", "", "event name when -action event")
	target := fs.String("target", "", "target URL/ID convenience field added into payload")
	inputJSON := fs.String("input", "", "raw JSON object for RPC payload")
	var params stringSliceFlag
	fs.Var(&params, "param", "add payload key=value (repeatable)")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	pid := strings.TrimSpace(*pluginID)
	if pid == "" && fs.NArg() > 0 {
		pid = strings.TrimSpace(fs.Arg(0))
	}

	payload := map[string]any{}
	if strings.TrimSpace(*inputJSON) != "" {
		if err := json.Unmarshal([]byte(*inputJSON), &payload); err != nil {
			return fmt.Errorf("invalid -input JSON: %w", err)
		}
	}
	if strings.TrimSpace(*target) != "" {
		payload["target"] = strings.TrimSpace(*target)
	}
	for _, p := range params.values {
		k, v, err := parseTypedKV(p)
		if err != nil {
			return err
		}
		payload[k] = v
	}

	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	bus, _, err := openPluginBusForCLI(ctx, env)
	if err != nil {
		return err
	}
	defer bus.Close(ctx)

	act := strings.ToLower(strings.TrimSpace(*action))
	if act == "service" && pid == "" && strings.TrimSpace(*capability) != "" {
		res, providerID, err := bus.CallService(ctx, strings.TrimSpace(*capability), payload)
		if err != nil {
			return err
		}
		if *asJSON {
			return printCLIJSON(map[string]any{"ok": true, "provider": providerID, "result": res})
		}
		fmt.Printf("Service %s handled by %s:\n", *capability, providerID)
		return printCLIJSON(res)
	}

	if pid == "" {
		return errors.New("usage: nyagallery plugin run -plugin <id> [-action health|preview|scrape|service|event] [-input '{...}']")
	}
	resp, err := bus.InvokePlugin(ctx, pid, pluginbus.InvokeRequest{
		Action:     act,
		Capability: strings.TrimSpace(*capability),
		Event:      strings.TrimSpace(*eventName),
		Payload:    payload,
	}, 90*time.Second)
	if err != nil {
		return err
	}
	return printCLIJSON(resp)
}

// runPlatformSyncShortcut maps legacy platform sync commands to the unified v2 plugin bus.
func runPlatformSyncShortcut(cmd string, args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{
		"dry-run":        true,
		"generate-cache": true,
		"json":           true,
	})
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	dryRun := fs.Bool("dry-run", false, "preview only without writing")
	storageStrategy := fs.String("storage-strategy", "", "original storage strategy name")
	genCache := fs.Bool("generate-cache", false, "generate previews/thumbs after syncing")
	host := fs.String("host", "misskey.io", "Misskey host for misskey-sync-user")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return fmt.Errorf("usage: nyagallery %s <target...> [-dry-run] [-config config.yaml]", cmd)
	}

	var pluginID string
	var targets []string
	for _, raw := range fs.Args() {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		switch cmd {
		case "pixiv-sync-pid":
			pluginID = "pixiv-scraper"
			if !strings.Contains(t, "://") && !strings.HasPrefix(strings.ToLower(t), "pixiv:") {
				t = "pixiv:" + t
			}
		case "pixiv-sync-user":
			pluginID = "pixiv-scraper"
			if !strings.Contains(t, "://") {
				t = "https://www.pixiv.net/users/" + t
			}
		case "misskey-sync-user":
			pluginID = "misskey-scraper"
			if !strings.Contains(t, "://") {
				u := strings.TrimPrefix(t, "@")
				h := strings.TrimSpace(*host)
				if parts := strings.SplitN(u, "@", 2); len(parts) == 2 {
					u, h = parts[0], parts[1]
				}
				t = fmt.Sprintf("https://%s/@%s", h, u)
			}
		case "x-sync-user":
			pluginID = "x-scraper"
			if !strings.Contains(t, "://") {
				t = "https://x.com/" + strings.TrimPrefix(t, "@")
			}
		case "x-sync-posts":
			pluginID = "x-scraper"
			if !strings.Contains(t, "://") {
				t = "https://x.com/i/status/" + t
			}
		case "fanbox-sync-creator":
			pluginID = "fanbox-scraper"
			if !strings.Contains(t, "://") {
				t = fmt.Sprintf("https://%s.fanbox.cc", strings.TrimPrefix(t, "@"))
			}
		case "fanbox-sync-posts":
			pluginID = "fanbox-scraper"
		}
		targets = append(targets, t)
	}

	forward := []string{"-config", *configPath}
	if *dryRun {
		forward = append(forward, "-dry-run")
	}
	if *storageStrategy != "" {
		forward = append(forward, "-storage-strategy", *storageStrategy)
	}
	if *genCache {
		forward = append(forward, "-generate-cache")
	}
	if *asJSON {
		forward = append(forward, "-json")
	}
	forward = append(forward, targets...)
	return runPluginSyncCLI(forward, pluginID)
}
