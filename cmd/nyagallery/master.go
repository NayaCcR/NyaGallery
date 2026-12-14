package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/config"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/redisclient"
	"github.com/nayaccr/nyagallery/migrations"
)

const masterUsage = `NyaGallery master account management CLI

Usage:
  nyagallery master <subcommand> [flags]

Subcommands:
  show | list        Show current master account(s)
  create             Create a master account (auto-generates strong password if -password is empty)
  reset-password     Reset master password and revoke active sessions (auto-generates if -password is empty)
  rename             Rename a master account (-to <new-username>)
  enable             Activate a disabled master account
  disable            Disable a master account (cannot disable the last active master)
  promote            Promote an existing user to master (-username <user>)
  demote             Demote a master account to another role (-role admin|editor|viewer)

Common flags:
  -config <path>     Configuration file path (default "config.yaml")
  -username <name>   Target username (auto-detected when only one master exists)
  -password <pass>   Explicit password (leave empty to auto-generate 16-char password)
  -force-change      Require password change on next login (default true for create/reset-password)
  -to <new-name>     New username for rename
  -role <role>       Target role for demote (default "admin")
  -json              Output machine-readable JSON
`

func runMasterCLI(args []string) error {
	defaultConfig := "config.yaml"
	// Allow optional leading -config / --config before subcommand.
	for len(args) > 0 && strings.HasPrefix(args[0], "-") {
		arg := args[0]
		if arg == "-h" || arg == "--help" || arg == "-help" {
			fmt.Print(masterUsage)
			return nil
		}
		if arg == "-config" || arg == "--config" {
			if len(args) < 2 {
				return errors.New("-config requires a value")
			}
			defaultConfig = args[1]
			args = args[2:]
			continue
		}
		if strings.HasPrefix(arg, "-config=") {
			defaultConfig = strings.TrimPrefix(arg, "-config=")
			args = args[1:]
			continue
		}
		if strings.HasPrefix(arg, "--config=") {
			defaultConfig = strings.TrimPrefix(arg, "--config=")
			args = args[1:]
			continue
		}
		break
	}

	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Print(masterUsage)
		return nil
	}

	sub := strings.ToLower(strings.TrimSpace(args[0]))
	subArgs := args[1:]

	fs := flag.NewFlagSet("master "+sub, flag.ContinueOnError)
	configPath := fs.String("config", defaultConfig, "configuration file path")
	username := fs.String("username", "", "target username")
	password := fs.String("password", "", "explicit password (empty to auto-generate)")
	toUsername := fs.String("to", "", "new username for rename")
	targetRole := fs.String("role", "admin", "target role for demote (admin|editor|viewer)")
	forceChange := fs.Bool("force-change", true, "require password change on next login")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := fs.Parse(subArgs); err != nil {
		return err
	}

	cfg, err := config.Load(*configPath)
	if err != nil {
		return err
	}
	if !cfg.Initialized() {
		return fmt.Errorf("configuration %q is not initialized yet; run OOBE setup first", *configPath)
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

	var cache auth.Cache
	if cfg.Redis.Enabled {
		if rc, rErr := redisclient.Open(ctx, cfg.Redis); rErr == nil && rc != nil {
			defer rc.Close()
			cache = rc
		}
	}
	authSvc := &auth.Service{DB: db, Box: box, Cache: cache}

	printJSON := func(v any) error {
		b, _ := json.MarshalIndent(v, "", "  ")
		fmt.Println(string(b))
		return nil
	}

	switch sub {
	case "show", "list", "info":
		masters, err := authSvc.ListMasterUsers(ctx)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"items": masters, "total": len(masters)})
		}
		if len(masters) == 0 {
			fmt.Println("No master accounts found. Use 'nyagallery master create' to create one.")
			return nil
		}
		fmt.Printf("Master accounts (%d):\n", len(masters))
		for _, m := range masters {
			fmt.Printf("  - username=%s  status=%s  must_change_password=%v  id=%s\n",
				m.Username, m.Status, m.MustChangePassword, m.ID)
		}
		return nil

	case "create":
		u, pw, err := authSvc.CreateMasterUser(ctx, *username, *password, *forceChange)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{
				"user":                 u,
				"password":             pw,
				"must_change_password": u.MustChangePassword,
			})
		}
		fmt.Fprintf(os.Stdout, "Master account created:\n  Username:             %s\n  Password:             %s\n  Must change password: %v\n",
			u.Username, pw, u.MustChangePassword)
		return nil

	case "reset-password", "reset":
		u, pw, err := authSvc.ResetMasterPassword(ctx, *username, *password, *forceChange)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{
				"user":                 u,
				"password":             pw,
				"must_change_password": u.MustChangePassword,
				"sessions_revoked":     true,
			})
		}
		fmt.Fprintf(os.Stdout, "Master password reset (existing sessions revoked):\n  Username:             %s\n  New Password:         %s\n  Must change password: %v\n",
			u.Username, pw, u.MustChangePassword)
		return nil

	case "rename":
		if strings.TrimSpace(*toUsername) == "" {
			return errors.New("rename requires -to <new-username>")
		}
		u, err := authSvc.RenameMasterUser(ctx, *username, *toUsername)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"user": u})
		}
		fmt.Fprintf(os.Stdout, "Master account renamed:\n  Username: %s\n  ID:       %s\n", u.Username, u.ID)
		return nil

	case "enable", "unlock":
		u, err := authSvc.SetMasterStatus(ctx, *username, "active")
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"user": u})
		}
		fmt.Fprintf(os.Stdout, "Master account enabled: %s (status=%s)\n", u.Username, u.Status)
		return nil

	case "disable", "lock":
		u, err := authSvc.SetMasterStatus(ctx, *username, "disabled")
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"user": u})
		}
		fmt.Fprintf(os.Stdout, "Master account disabled: %s (status=%s)\n", u.Username, u.Status)
		return nil

	case "promote":
		if strings.TrimSpace(*username) == "" {
			return errors.New("promote requires -username <user>")
		}
		u, err := authSvc.PromoteToMaster(ctx, *username)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"user": u})
		}
		fmt.Fprintf(os.Stdout, "User promoted to master: %s (role=%s)\n", u.Username, u.Role)
		return nil

	case "demote":
		u, err := authSvc.DemoteMaster(ctx, *username, *targetRole)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"user": u})
		}
		fmt.Fprintf(os.Stdout, "Master account demoted: %s (role=%s)\n", u.Username, u.Role)
		return nil

	default:
		fmt.Print(masterUsage)
		return fmt.Errorf("unknown master subcommand %q", sub)
	}
}
