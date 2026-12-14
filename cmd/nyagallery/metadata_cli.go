package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/nayaccr/nyagallery/internal/gallery"
)

func runMigrateMetadataCLI(args []string) error {
	fs := flag.NewFlagSet("migrate-metadata", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	keepLegacy := fs.Bool("keep-legacy", false, "keep legacy per-asset / v1 JSON files in place")
	dryRun := fs.Bool("dry-run", false, "inspect and print migration plan without writing")
	rebuildDB := fs.Bool("rebuild-db", false, "also rebuild the SQL index after migrating")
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

	report, err := env.Store.MigrateLegacyMetadata(ctx, *keepLegacy, *dryRun)
	if err != nil {
		return err
	}

	var rebuildReport *gallery.RebuildReport
	if *rebuildDB && !*dryRun {
		galSvc, err := gallery.NewService(env.DB, env.Store)
		if err != nil {
			return err
		}
		rep, err := galSvc.RebuildDB(ctx)
		if err != nil {
			return err
		}
		rebuildReport = &rep
	}

	if *asJSON {
		return printCLIJSON(map[string]any{
			"migration": report,
			"rebuild":   rebuildReport,
		})
	}
	mode := "APPLIED"
	if *dryRun {
		mode = "DRY-RUN"
	}
	fmt.Printf("Metadata migration [%s]:\n  scanned_files:   %d\n  already_grouped: %d\n  legacy_files:    %d\n  assets_migrated: %d\n  buckets_written: %d\n  removed_files:   %d\n",
		mode, report.ScannedFiles, report.AlreadyGrouped, report.LegacyFiles,
		report.AssetsMigrated, report.BucketsWritten, report.RemovedFiles)
	if len(report.Warnings) > 0 {
		fmt.Printf("  warnings (%d):\n", len(report.Warnings))
		for _, w := range report.Warnings {
			fmt.Printf("    - %s\n", w)
		}
	}
	if rebuildReport != nil {
		fmt.Printf("SQL index rebuilt: %d assets, %d posts (%dms)\n",
			rebuildReport.AssetsIndexed, rebuildReport.PostsIndexed, rebuildReport.DurationMS)
	}
	return nil
}

func runConvertCLI(args []string) error {
	fs := flag.NewFlagSet("convert", flag.ContinueOnError)
	configPath := fs.String("config", "config.yaml", "configuration file path")
	fromMode := fs.String("from", "", "source primary metadata mode (file|database)")
	toMode := fs.String("to", "", "target primary metadata mode (file|database)")
	outputDir := fs.String("output", "", "destination storage root for file mode (defaults to configured storage.root)")
	backupDir := fs.String("backup", "", "backup directory (defaults beside storage root)")
	confirm := fs.Bool("confirm", false, "perform the conversion; without -confirm prints a dry-run plan")
	skipVerify := fs.Bool("skip-verify", false, "skip SHA-256 verification of original files")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}

	from := strings.ToLower(strings.TrimSpace(*fromMode))
	to := strings.ToLower(strings.TrimSpace(*toMode))
	if (from != "file" && from != "database") || (to != "file" && to != "database") {
		return errors.New("convert requires -from <file|database> and -to <file|database>")
	}
	if from == to {
		return fmt.Errorf("source and target metadata mode are both %q", from)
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

	targetRoot := env.Store.Root
	if strings.TrimSpace(*outputDir) != "" {
		targetRoot = strings.TrimSpace(*outputDir)
	}
	targetStore := archive.NewStore(targetRoot)

	ts := time.Now().UTC().Format("20060102-150405")
	backupPath := strings.TrimSpace(*backupDir)
	if backupPath == "" {
		backupPath = filepath.Join(filepath.Dir(filepath.Clean(targetRoot)), "nyagallery-convert-backup-"+ts)
	}

	var srcAssets []archive.AssetMetadata
	var srcPosts []archive.GalleryPost
	var scanWarnings []string
	if from == "file" {
		srcAssets, scanWarnings, err = env.Store.ScanAllMetadata(ctx, 4)
		if err != nil {
			return err
		}
		var pWarn []string
		srcPosts, pWarn, err = env.Store.ScanAllPosts(ctx, 4)
		if err != nil {
			return err
		}
		scanWarnings = append(scanWarnings, pWarn...)
	} else {
		srcAssets, err = galSvc.ExportAllAssets(ctx)
		if err != nil {
			return err
		}
		srcPosts, err = galSvc.ExportAllPosts(ctx)
		if err != nil {
			return err
		}
	}

	var verifyReport *archive.VerifyReport
	if !*skipVerify {
		var rep archive.VerifyReport
		if from == "file" {
			rep, err = env.Store.VerifyOriginals(ctx, true)
		} else {
			rep = verifyAssetsSHA256(env.Store.Root, srcAssets)
		}
		if err != nil {
			return err
		}
		verifyReport = &rep
	}

	if !*confirm {
		plan := map[string]any{
			"dry_run":        true,
			"from":           from,
			"to":             to,
			"assets_count":   len(srcAssets),
			"posts_count":    len(srcPosts),
			"storage_root":   filepath.ToSlash(targetRoot),
			"backup_dir":     filepath.ToSlash(backupPath),
			"config_path":    filepath.ToSlash(*configPath),
			"warnings":       scanWarnings,
			"verify":         verifyReport,
			"next_step_hint": fmt.Sprintf("re-run with -confirm to write %s -> %s", from, to),
		}
		if *asJSON {
			return printCLIJSON(plan)
		}
		fmt.Printf("Conversion dry-run plan (%s -> %s):\n  assets:       %d\n  posts:        %d\n  storage_root: %s\n  backup_dir:   %s\n",
			from, to, len(srcAssets), len(srcPosts), filepath.ToSlash(targetRoot), filepath.ToSlash(backupPath))
		if verifyReport != nil {
			fmt.Printf("  sha256_check: checked=%d ok=%d issues=%d\n", verifyReport.Checked, verifyReport.OK, len(verifyReport.Issues))
		}
		fmt.Println("No changes made. Pass -confirm to apply.")
		return nil
	}

	if verifyReport != nil && len(verifyReport.Issues) > 0 {
		return fmt.Errorf("SHA-256 verification failed with %d issue(s); fix archive integrity or pass -skip-verify", len(verifyReport.Issues))
	}

	// 1. Create backup before mutating files or database.
	if err := os.MkdirAll(backupPath, 0o755); err != nil {
		return fmt.Errorf("create backup dir: %w", err)
	}
	if err := copyDirIfExists(filepath.Join(env.Store.Root, "metadata"), filepath.Join(backupPath, "metadata")); err != nil {
		return fmt.Errorf("backup metadata: %w", err)
	}
	if err := copyDirIfExists(filepath.Join(env.Store.Root, "posts"), filepath.Join(backupPath, "posts")); err != nil {
		return fmt.Errorf("backup posts: %w", err)
	}
	if env.Config.Database.Driver == "sqlite" && strings.TrimSpace(env.Config.Database.URL) != "" {
		dbFile := strings.TrimPrefix(env.Config.Database.URL, "sqlite://")
		if info, statErr := os.Stat(dbFile); statErr == nil && !info.IsDir() {
			if err := copyFileSimple(dbFile, filepath.Join(backupPath, filepath.Base(dbFile))); err != nil {
				return fmt.Errorf("backup sqlite db: %w", err)
			}
		}
	}

	// 2. Execute conversion.
	var rebuildRep *gallery.RebuildReport
	if to == "database" {
		rep, err := galSvc.RebuildDB(ctx)
		if err != nil {
			return err
		}
		rebuildRep = &rep
	} else {
		if err := targetStore.EnsureLayout(); err != nil {
			return err
		}
		if err := targetStore.UpsertBatch(srcAssets); err != nil {
			return err
		}
		for _, post := range srcPosts {
			if err := targetStore.UpsertPost(post, ""); err != nil {
				return err
			}
		}
		if err := galSvc.Catalog.Save(targetStore.TagsPath()); err != nil {
			return err
		}
	}

	// 3. Persist updated metadata_backend in config.yaml.
	updatedCfg := env.Config
	updatedCfg.Storage.MetadataBackend = to
	if strings.TrimSpace(*outputDir) != "" && to == "file" {
		updatedCfg.Storage.Root = filepath.ToSlash(targetRoot)
	}
	if err := config.Save(*configPath, updatedCfg); err != nil {
		return fmt.Errorf("save updated config.yaml: %w", err)
	}

	result := map[string]any{
		"dry_run":          false,
		"from":             from,
		"to":               to,
		"assets_converted": len(srcAssets),
		"posts_converted":  len(srcPosts),
		"backup_dir":       filepath.ToSlash(backupPath),
		"config_updated":   filepath.ToSlash(*configPath),
		"metadata_backend": to,
		"verify":           verifyReport,
		"rebuild":          rebuildRep,
	}
	if *asJSON {
		return printCLIJSON(result)
	}
	fmt.Printf("Converted metadata backend %s -> %s:\n  assets:     %d\n  posts:      %d\n  backup_dir: %s\n  config:     %s (storage.metadata_backend=%s)\n",
		from, to, len(srcAssets), len(srcPosts), filepath.ToSlash(backupPath), filepath.ToSlash(*configPath), to)
	return nil
}

func verifyAssetsSHA256(storageRoot string, assets []archive.AssetMetadata) archive.VerifyReport {
	rep := archive.VerifyReport{Issues: []archive.VerifyIssue{}}
	for _, a := range assets {
		rep.Checked++
		if a.StorageStrategy != "" && a.StorageStrategy != "local" {
			rep.OK++
			continue
		}
		absPath, err := archive.SafeJoinUnder(storageRoot, a.OriginalPath)
		if err != nil {
			rep.Issues = append(rep.Issues, archive.VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: err.Error()})
			continue
		}
		if _, err := os.Stat(absPath); err != nil {
			rep.Issues = append(rep.Issues, archive.VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: "missing original file"})
			continue
		}
		if a.FileSHA256 != "" {
			actual, err := archive.FileSHA256(absPath)
			if err != nil {
				rep.Issues = append(rep.Issues, archive.VerifyIssue{AssetKey: a.AssetKey, Path: a.OriginalPath, Reason: err.Error()})
				continue
			}
			if !strings.EqualFold(actual, a.FileSHA256) {
				rep.Issues = append(rep.Issues, archive.VerifyIssue{
					AssetKey: a.AssetKey,
					Path:     a.OriginalPath,
					Reason:   fmt.Sprintf("sha256 mismatch: expected %s got %s", a.FileSHA256, actual),
				})
				continue
			}
		}
		rep.OK++
	}
	return rep
}

func copyDirIfExists(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if !info.IsDir() {
		return nil
	}
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		return copyFileSimple(p, target)
	})
}

func copyFileSimple(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Close()
}
