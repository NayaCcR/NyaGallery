package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/config"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/redisclient"
	"github.com/nayaccr/nyagallery/migrations"
)

type cliEnv struct {
	Config     config.Config
	ConfigPath string
	DB         *database.DB
	Box        *appcrypto.Box
	Auth       *auth.Service
	Store      *archive.Store
	Redis      *redisclient.Client
}

func (e *cliEnv) Close() {
	if e.Redis != nil {
		_ = e.Redis.Close()
	}
	if e.DB != nil {
		_ = e.DB.Close()
	}
}

func openCLIEnv(ctx context.Context, configPath string) (*cliEnv, error) {
	cfg, err := config.Load(configPath)
	if err != nil {
		return nil, err
	}
	if !cfg.Initialized() {
		return nil, fmt.Errorf("configuration %q is not initialized yet; run OOBE setup first", configPath)
	}
	box, err := appcrypto.NewBox(cfg.Security.MasterKey)
	if err != nil {
		return nil, fmt.Errorf("initialize crypto box: %w", err)
	}
	db, err := database.Open(ctx, cfg.Database.Driver, cfg.Database.URL, cfg.Database.MaxConns)
	if err != nil {
		return nil, err
	}
	if err := database.MigrateFS(ctx, db, migrations.FS, "."); err != nil {
		_ = db.Close()
		return nil, err
	}
	var rdb *redisclient.Client
	var cache auth.Cache
	if cfg.Redis.Enabled {
		if rc, rErr := redisclient.Open(ctx, cfg.Redis); rErr == nil && rc != nil {
			rdb = rc
			cache = rc
		}
	}
	return &cliEnv{
		Config:     cfg,
		ConfigPath: configPath,
		DB:         db,
		Box:        box,
		Auth:       &auth.Service{DB: db, Box: box, Cache: cache},
		Store:      archive.NewStore(cfg.Storage.Root),
		Redis:      rdb,
	}, nil
}

func printCLIJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

// stringSliceFlag implements flag.Value for repeatable string flags (also splits comma-separated items when desired).
type stringSliceFlag struct {
	values []string
	set    bool
}

func (s *stringSliceFlag) String() string {
	return strings.Join(s.values, ",")
}

func (s *stringSliceFlag) Set(val string) error {
	s.set = true
	if trimmed := strings.TrimSpace(val); trimmed != "" {
		s.values = append(s.values, trimmed)
	}
	return nil
}

// normalizeFlagArgs moves flag arguments before positional arguments so Go's stdlib flag.FlagSet
// accepts flags after positional arguments (e.g. `nyagallery set-password alice -password xxx`).
// boolFlags lists flag names (without leading dashes) that do not consume the following argument.
func normalizeFlagArgs(args []string, boolFlags map[string]bool) []string {
	var flagsPart []string
	var posPart []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			posPart = append(posPart, args[i+1:]...)
			break
		}
		if strings.HasPrefix(arg, "-") && len(arg) > 1 {
			flagsPart = append(flagsPart, arg)
			if strings.Contains(arg, "=") {
				continue
			}
			name := strings.TrimLeft(arg, "-")
			if boolFlags[name] {
				continue
			}
			if i+1 < len(args) {
				i++
				flagsPart = append(flagsPart, args[i])
			}
			continue
		}
		posPart = append(posPart, arg)
	}
	return append(flagsPart, posPart...)
}

func parseOnOff(raw string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "on", "true", "1", "yes":
		return true, nil
	case "off", "false", "0", "no":
		return false, nil
	default:
		return false, fmt.Errorf("invalid boolean value %q (expected on|off)", raw)
	}
}
