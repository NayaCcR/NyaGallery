package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/nayaccr/nyagallery/internal/gallery"
	"github.com/nayaccr/nyagallery/internal/security"
	"github.com/nayaccr/nyagallery/internal/tags"
)

const appCLIVersion = "2.0.0-go"

func printRootHelp() {
	fmt.Print(`NyaGallery Go Core CLI

Usage:
  nyagallery [command] [flags]

Server & Setup:
  serve                Start the NyaGallery HTTP server (runs OOBE first if uninitialized)
  setup                Run the interactive OOBE setup server
  migrate              Apply pending SQL migrations and exit
  bootstrap-uv         Download or detect portable uv and optional Python 3.12 runtime
  generate-secret-key  Generate a cryptographically random secret key

Accounts & Security:
  master <subcmd>      Manage master accounts (show|create|reset-password|rename|enable|disable|promote|demote)
  create-user          Create or update a user (-username, -password, -role)
  set-password         Reset any user's password and revoke active sessions
  issue-token          Issue a Bearer API token for a user
  security-config      Inspect or update runtime security policy (rate limits, guest view, blocks, etc.)

Archive & Maintenance:
  init-tags            Initialize or reset the default canonical tag catalog
  posts-seed           Write sample timeline posts into storage and database
  rebuild-db           Rebuild SQL index from portable metadata/post JSON buckets (-merge optional)
  verify               Verify original archive files and optional SHA-256 digests
  generate-cache       Generate AVIF previews/thumbnails and animated media caches
  migrate-metadata     Merge legacy per-asset / v1 metadata JSON files into v2 creator buckets
  convert              Convert metadata primary mode (file <-> database) with backup & verification

Plugins & Platform Sync:
  plugin <subcmd>      Manage, execute, and develop plugins (list|enable|disable|config|sync|run|init|check|test|dev)
  pixiv-sync-pid       Shortcut: sync Pixiv artwork(s) via pixiv-scraper plugin
  pixiv-sync-user      Shortcut: sync Pixiv user target via pixiv-scraper plugin
  misskey-sync-user    Shortcut: sync Misskey note/user target via misskey-scraper plugin
  x-sync-user          Shortcut: sync X user target via x-scraper plugin
  x-sync-posts         Shortcut: sync X post URL(s)/ID(s) via x-scraper plugin
  fanbox-sync-creator  Shortcut: sync FANBOX creator target via fanbox-scraper plugin
  fanbox-sync-posts    Shortcut: sync FANBOX post URL(s)/ID(s) via fanbox-scraper plugin

Misc:
  version              Print NyaGallery Go Core version
  help                 Show this help message (use 'nyagallery <command> -h' for command flags)
`)
}

func runGenerateSecretKeyCLI(args []string) error {
	fs := flag.NewFlagSet("generate-secret-key", flag.ContinueOnError)
	byteLen := fs.Int("bytes", 32, "number of random bytes (16-128)")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *byteLen < 16 || *byteLen > 128 {
		return errors.New("-bytes must be between 16 and 128")
	}
	key, err := config.GenerateSecret(*byteLen)
	if err != nil {
		return err
	}
	if *asJSON {
		return printCLIJSON(map[string]any{
			"secret_key": key,
			"bytes":      *byteLen,
			"env":        "NYAGALLERY_MASTER_KEY",
		})
	}
	fmt.Println(key)
	return nil
}

func runSetPasswordCLI(args []string) error {
	norm := normalizeFlagArgs(args, map[string]bool{
		"force-change": true,
		"json":         true,
	})
	fs := flag.NewFlagSet("set-password", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	username := fs.String("username", "", "target username (also accepted as positional arg)")
	password := fs.String("password", "", "new password (leave empty to auto-generate 16-char password)")
	forceChange := fs.Bool("force-change", false, "require password change on next login")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(norm); err != nil {
		return err
	}
	targetUser := strings.TrimSpace(*username)
	if targetUser == "" && fs.NArg() > 0 {
		targetUser = strings.TrimSpace(fs.Arg(0))
	}
	if targetUser == "" {
		return errors.New("usage: nyagallery set-password <username> [-password <pass>] [-force-change] [-config config.yaml]")
	}

	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	u, finalPW, err := env.Auth.SetUserPasswordByUsername(ctx, targetUser, *password, *forceChange)
	if err != nil {
		return err
	}
	if *asJSON {
		return printCLIJSON(map[string]any{
			"id":                   u.ID,
			"username":             u.Username,
			"role":                 u.Role,
			"password":             finalPW,
			"must_change_password": u.MustChangePassword,
			"sessions_revoked":     true,
		})
	}
	fmt.Printf("Password updated (existing sessions revoked):\n  Username:             %s\n  Role:                 %s\n  Password:             %s\n  Must change password: %v\n",
		u.Username, u.Role, finalPW, u.MustChangePassword)
	return nil
}

func runSecurityConfigCLI(args []string) error {
	fs := flag.NewFlagSet("security-config", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	asJSON := fs.Bool("json", false, "output JSON")

	rateLimit := fs.String("rate-limit", "", "enable/disable global rate limiting (on|off)")
	reqPerMin := fs.Int("requests-per-min", 0, "global requests per minute per IP")
	burst := fs.Int("burst", 0, "rate limit burst capacity")
	authReqPerMin := fs.Int("auth-req-per-min", 0, "auth endpoint requests per minute per IP")
	regMode := fs.String("registration-mode", "", "registration policy (closed|open|invite)")
	allowGuest := fs.String("allow-guest-view", "", "allow unauthenticated gallery viewing (on|off)")
	commentsEnabled := fs.String("comments-enabled", "", "enable asset comments module (on|off)")
	appName := fs.String("app-name", "", "site display name")
	icpBeian := fs.String("icp-beian", "", "ICP filing number (use -clear-icp to clear)")
	clearICP := fs.Bool("clear-icp", false, "clear ICP filing number")

	var blockedIPs stringSliceFlag
	fs.Var(&blockedIPs, "blocked-ip", "replace blocked IP/CIDR list (repeatable)")
	clearBlockedIPs := fs.Bool("clear-blocked-ips", false, "clear all blocked IPs")
	var blockedUAs stringSliceFlag
	fs.Var(&blockedUAs, "blocked-ua", "replace blocked User-Agent substrings (repeatable)")
	clearBlockedUAs := fs.Bool("clear-blocked-uas", false, "clear all blocked User-Agents")

	if err := fs.Parse(args); err != nil {
		return err
	}

	ctx := context.Background()
	env, err := openCLIEnv(ctx, *configPath)
	if err != nil {
		return err
	}
	defer env.Close()

	guard := security.NewGuard(ctx, env.DB, env.Config.Security.RegistrationMode, env.Config.Security.AllowGuestView)
	pol := guard.Policy()
	changed := false

	if *rateLimit != "" {
		v, err := parseOnOff(*rateLimit)
		if err != nil {
			return fmt.Errorf("-rate-limit: %w", err)
		}
		pol.RateLimitEnabled = v
		changed = true
	}
	if *reqPerMin > 0 {
		pol.RequestsPerMin = *reqPerMin
		changed = true
	}
	if *burst > 0 {
		pol.Burst = *burst
		changed = true
	}
	if *authReqPerMin > 0 {
		pol.AuthReqPerMin = *authReqPerMin
		changed = true
	}
	if strings.TrimSpace(*regMode) != "" {
		mode := strings.ToLower(strings.TrimSpace(*regMode))
		if mode != "closed" && mode != "open" && mode != "invite" {
			return fmt.Errorf("invalid -registration-mode %q (expected closed|open|invite)", *regMode)
		}
		pol.RegistrationMode = mode
		changed = true
	}
	if *allowGuest != "" {
		v, err := parseOnOff(*allowGuest)
		if err != nil {
			return fmt.Errorf("-allow-guest-view: %w", err)
		}
		pol.AllowGuestView = v
		changed = true
	}
	if *commentsEnabled != "" {
		v, err := parseOnOff(*commentsEnabled)
		if err != nil {
			return fmt.Errorf("-comments-enabled: %w", err)
		}
		pol.CommentsEnabled = v
		changed = true
	}
	if strings.TrimSpace(*appName) != "" {
		pol.AppName = strings.TrimSpace(*appName)
		changed = true
	}
	if *clearICP {
		pol.ICPBeian = ""
		changed = true
	} else if *icpBeian != "" {
		pol.ICPBeian = strings.TrimSpace(*icpBeian)
		changed = true
	}
	if *clearBlockedIPs {
		pol.BlockedIPs = []string{}
		changed = true
	} else if blockedIPs.set {
		pol.BlockedIPs = blockedIPs.values
		changed = true
	}
	if *clearBlockedUAs {
		pol.BlockedUAs = []string{}
		changed = true
	} else if blockedUAs.set {
		pol.BlockedUAs = blockedUAs.values
		changed = true
	}

	if changed {
		pol, err = guard.UpdatePolicy(ctx, pol)
		if err != nil {
			return err
		}
	}

	if *asJSON {
		return printCLIJSON(map[string]any{
			"updated": changed,
			"policy":  pol,
		})
	}
	if changed {
		fmt.Println("Security policy updated:")
	} else {
		fmt.Println("Current security policy:")
	}
	fmt.Printf("  app_name:           %s\n", pol.AppName)
	fmt.Printf("  icp_beian:          %s\n", pol.ICPBeian)
	fmt.Printf("  registration_mode:  %s\n", pol.RegistrationMode)
	fmt.Printf("  allow_guest_view:   %v\n", pol.AllowGuestView)
	fmt.Printf("  comments_enabled:   %v\n", pol.CommentsEnabled)
	fmt.Printf("  rate_limit_enabled: %v (rpm=%d burst=%d auth_rpm=%d)\n",
		pol.RateLimitEnabled, pol.RequestsPerMin, pol.Burst, pol.AuthReqPerMin)
	fmt.Printf("  blocked_ips:        %v\n", pol.BlockedIPs)
	fmt.Printf("  blocked_uas:        %v\n", pol.BlockedUAs)
	return nil
}

func runInitTagsCLI(args []string) error {
	fs := flag.NewFlagSet("init-tags", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	replace := fs.Bool("replace", false, "overwrite existing tag catalog with defaults")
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

	if err := env.Store.EnsureLayout(); err != nil {
		return err
	}
	tagsPath := env.Store.TagsPath()
	if _, statErr := os.Stat(tagsPath); statErr == nil && !*replace {
		return fmt.Errorf("tag catalog already exists: %s (pass -replace to overwrite with defaults)", tagsPath)
	}

	cat := tags.DefaultCatalog()
	if err := cat.Save(tagsPath); err != nil {
		return err
	}
	galSvc := &gallery.Service{DB: env.DB, Store: env.Store, Catalog: cat}
	if err := galSvc.SyncCatalogToDB(ctx); err != nil {
		return err
	}

	cats := cat.ListCategories()
	allTags := cat.ListTags("")
	if *asJSON {
		return printCLIJSON(map[string]any{
			"path":       filepath.ToSlash(tagsPath),
			"replaced":   *replace,
			"categories": len(cats),
			"tags":       len(allTags),
		})
	}
	fmt.Printf("Default tag catalog initialized: %s (%d categories, %d canonical tags)\n",
		filepath.ToSlash(tagsPath), len(cats), len(allTags))
	return nil
}

func sampleSeedPosts() []archive.GalleryPost {
	t1 := time.Date(2026, 3, 15, 10, 30, 0, 0, time.UTC)
	t2 := time.Date(2026, 3, 18, 14, 0, 0, 0, time.UTC)
	t3 := time.Date(2026, 3, 21, 9, 15, 0, 0, time.UTC)
	return []archive.GalleryPost{
		{
			Source:        "manual",
			SourceID:      "sample_welcome",
			AuthorID:      "nyagallery",
			AuthorName:    "NyaGallery",
			AuthorHandle:  "@nyagallery",
			Content:       "欢迎来到 NyaGallery Go Core！你可以在「帖子」页归档 X、Misskey、FANBOX 等平台的动态与附带插画，并支持按标签与来源快速检索。",
			PostedAt:      &t1,
			Language:      "zh-CN",
			Visibility:    "public",
			AgeRating:     "safe",
			Tags:          []string{"nyagallery", "guide"},
			CanonicalTags: []string{"source:manual"},
			Metrics:       map[string]int{"likes": 12, "reposts": 3},
			Extra:         map[string]any{"sample": true},
		},
		{
			Source:        "misskey",
			SourceID:      "sample_note_01",
			AuthorID:      "demo_artist",
			AuthorName:    "Hoshino Demo",
			AuthorHandle:  "@hoshino@misskey.io",
			Content:       "新作ラフを描いています。青空とセーラー服の組み合わせ、やっぱり好きだなあ。",
			PostedAt:      &t2,
			SourceURL:     "https://misskey.io/notes/sample_note_01",
			Language:      "ja",
			Visibility:    "public",
			AgeRating:     "safe",
			Tags:          []string{"オリジナル", "青空", "ラフ"},
			CanonicalTags: []string{"source:misskey"},
			Metrics:       map[string]int{"likes": 48, "renotes": 9},
			Extra:         map[string]any{"sample": true},
		},
		{
			Source:        "x",
			SourceID:      "sample_tweet_01",
			AuthorID:      "demo_illustrator",
			AuthorName:    "Aoi Sketch",
			AuthorHandle:  "@aoisketch",
			Content:       "Finished the spring illustration pack! High-res originals are archived in NyaGallery.",
			PostedAt:      &t3,
			SourceURL:     "https://x.com/aoisketch/status/sample_tweet_01",
			Language:      "en",
			Visibility:    "public",
			AgeRating:     "safe",
			Tags:          []string{"illustration", "original", "spring"},
			CanonicalTags: []string{"source:x"},
			Metrics:       map[string]int{"likes": 135, "reposts": 24, "replies": 7},
			Extra:         map[string]any{"sample": true},
		},
	}
}

func runPostsSeedCLI(args []string) error {
	fs := flag.NewFlagSet("posts-seed", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	force := fs.Bool("force", false, "write sample posts again even if already seeded")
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

	galSvc, err := gallery.NewService(env.DB, env.Store)
	if err != nil {
		return err
	}

	markerPath := filepath.Join(env.Store.Root, "posts", ".seeded")
	if _, statErr := os.Stat(markerPath); statErr == nil && !*force {
		if *asJSON {
			return printCLIJSON(map[string]any{
				"seeded":  false,
				"skipped": true,
				"reason":  "already seeded (pass -force to re-seed)",
			})
		}
		fmt.Println("Sample posts already seeded (pass -force to write again).")
		return nil
	}

	samples := sampleSeedPosts()
	keys := make([]string, 0, len(samples))
	for _, p := range samples {
		saved, err := galSvc.UpsertPost(ctx, p)
		if err != nil {
			return err
		}
		keys = append(keys, saved.PostKey)
	}
	_ = os.WriteFile(markerPath, []byte(time.Now().UTC().Format(time.RFC3339)+"\n"), 0o644)

	if *asJSON {
		return printCLIJSON(map[string]any{
			"seeded":    true,
			"count":     len(keys),
			"post_keys": keys,
		})
	}
	fmt.Printf("Seeded %d sample posts: %s\n", len(keys), strings.Join(keys, ", "))
	return nil
}
