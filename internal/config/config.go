package config

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	"gopkg.in/yaml.v3"
)

func GenerateSecret(bytes int) (string, error) {
	raw := make([]byte, bytes)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

type Config struct {
	HTTP     HTTP     `yaml:"http"`
	Database Database `yaml:"database"`
	Security Security `yaml:"security"`
	Redis    Redis    `yaml:"redis"`
	Storage  Storage  `yaml:"storage"`
	Media    Media    `yaml:"media"`
	Plugins  Plugins  `yaml:"plugins"`
}

type HTTP struct {
	Address       string        `yaml:"address"`
	PublicBaseURL string        `yaml:"public_base_url"`
	ReadTimeout   time.Duration `yaml:"-"`
	WriteTimeout  time.Duration `yaml:"-"`
}

type Database struct {
	Driver   string `yaml:"driver"`
	Host     string `yaml:"host,omitempty"`
	Port     int    `yaml:"port,omitempty"`
	Name     string `yaml:"name,omitempty"`
	User     string `yaml:"user,omitempty"`
	Password string `yaml:"password,omitempty"`
	SSLMode  string `yaml:"ssl_mode,omitempty"`
	Charset  string `yaml:"charset,omitempty"`
	Timezone string `yaml:"timezone,omitempty"`
	Path     string `yaml:"path,omitempty"`
	Params   string `yaml:"params,omitempty"`
	URL      string `yaml:"url,omitempty"`
	MaxConns int32  `yaml:"max_connections"`
}

type Security struct {
	MasterKey        string `yaml:"master_key"`
	CookieKey        string `yaml:"cookie_key"`
	SecureCookies    bool   `yaml:"secure_cookies"`
	HSTSEnabled      bool   `yaml:"hsts_enabled"`
	RegistrationMode string `yaml:"registration_mode"`
	AllowGuestView   bool   `yaml:"allow_guest_view"`
}

type Redis struct {
	Enabled  bool   `yaml:"enabled"`
	Host     string `yaml:"host,omitempty"`
	Port     int    `yaml:"port,omitempty"`
	Username string `yaml:"username,omitempty"`
	Password string `yaml:"password,omitempty"`
	DB       int    `yaml:"db"`
	URL      string `yaml:"url,omitempty"`
}

type Storage struct {
	Root            string `yaml:"root"`
	DefaultStrategy string `yaml:"default_strategy"`
	MetadataBackend string `yaml:"metadata_backend"`
	MaxUploadMB     int    `yaml:"max_upload_mb"`
}

type Media struct {
	FFmpegPath       string `yaml:"ffmpeg_path"`
	PreviewMaxEdge   int    `yaml:"preview_max_edge"`
	ThumbMaxEdge     int    `yaml:"thumb_max_edge"`
	ExifTimezone     string `yaml:"exif_timezone"`
	KeepUgoiraZip    bool   `yaml:"keep_ugoira_zip"`
	TranscodeWorkers int    `yaml:"transcode_workers"`
}

type Plugins struct {
	Enabled         bool   `yaml:"enabled"`
	Directory       string `yaml:"directory"`
	RuntimesDir     string `yaml:"runtimes_dir"`
	PythonPath      string `yaml:"python_path,omitempty"`
	UVPath          string `yaml:"uv_path,omitempty"`
	AutoBootstrapUV bool   `yaml:"auto_bootstrap_uv,omitempty"`
}

type diskConfig struct {
	HTTP struct {
		Address       string `yaml:"address"`
		PublicBaseURL string `yaml:"public_base_url"`
		ReadTimeout   string `yaml:"read_timeout"`
		WriteTimeout  string `yaml:"write_timeout"`
	} `yaml:"http"`
	Database Database `yaml:"database"`
	Security struct {
		MasterKey        string `yaml:"master_key"`
		CookieKey        string `yaml:"cookie_key"`
		SecureCookies    *bool  `yaml:"secure_cookies"`
		HSTSEnabled      *bool  `yaml:"hsts_enabled"`
		RegistrationMode string `yaml:"registration_mode"`
		AllowGuestView   *bool  `yaml:"allow_guest_view"`
	} `yaml:"security"`
	Redis   Redis   `yaml:"redis"`
	Storage Storage `yaml:"storage"`
	Media   struct {
		FFmpegPath       string `yaml:"ffmpeg_path"`
		PreviewMaxEdge   int    `yaml:"preview_max_edge"`
		ThumbMaxEdge     int    `yaml:"thumb_max_edge"`
		ExifTimezone     string `yaml:"exif_timezone"`
		KeepUgoiraZip    *bool  `yaml:"keep_ugoira_zip"`
		TranscodeWorkers int    `yaml:"transcode_workers"`
	} `yaml:"media"`
	Plugins struct {
		Enabled         *bool  `yaml:"enabled"`
		Directory       string `yaml:"directory"`
		RuntimesDir     string `yaml:"runtimes_dir"`
		PythonPath      string `yaml:"python_path"`
		UVPath          string `yaml:"uv_path"`
		AutoBootstrapUV *bool  `yaml:"auto_bootstrap_uv"`
	} `yaml:"plugins"`
}

func Default() Config {
	return Config{
		HTTP: HTTP{
			Address:       ":8080",
			PublicBaseURL: "http://127.0.0.1:8080",
			ReadTimeout:   30 * time.Second,
			WriteTimeout:  120 * time.Second,
		},
		Database: Database{
			Driver:   "sqlite",
			MaxConns: 10,
		},
		Security: Security{
			RegistrationMode: "closed",
			AllowGuestView:   true,
		},
		Storage: Storage{
			Root:            "./storage",
			DefaultStrategy: "local",
			MetadataBackend: "file",
			MaxUploadMB:     512,
		},
		Media: Media{
			PreviewMaxEdge:   1800,
			ThumbMaxEdge:     420,
			ExifTimezone:     "UTC",
			KeepUgoiraZip:    true,
			TranscodeWorkers: 2,
		},
		Plugins: Plugins{
			Enabled:     true,
			Directory:   "./storage/plugins",
			RuntimesDir: "./storage/runtimes",
		},
	}
}

func normalizeDriverName(driver string) string {
	d := strings.ToLower(strings.TrimSpace(driver))
	switch d {
	case "", "sqlite", "sqlite3":
		return "sqlite"
	case "postgres", "postgresql", "pgx":
		return "postgres"
	case "mysql":
		return "mysql"
	default:
		return d
	}
}

func (d Database) HasStructuredTarget() bool {
	switch normalizeDriverName(d.Driver) {
	case "sqlite":
		return strings.TrimSpace(d.Path) != ""
	case "postgres", "mysql":
		return strings.TrimSpace(d.Name) != "" ||
			strings.TrimSpace(d.Host) != "" ||
			strings.TrimSpace(d.User) != ""
	default:
		return false
	}
}

func (d Database) BuildURL() string {
	switch normalizeDriverName(d.Driver) {
	case "sqlite":
		p := strings.TrimSpace(d.Path)
		p = strings.TrimPrefix(p, "sqlite://")
		if p == "" {
			return strings.TrimSpace(d.URL)
		}
		params := strings.TrimPrefix(strings.TrimSpace(d.Params), "?")
		if p == ":memory:" || strings.HasPrefix(p, "file:") {
			if params != "" && !strings.Contains(p, "?") {
				return p + "?" + params
			}
			return p
		}
		built := "sqlite://" + p
		if params != "" && !strings.Contains(p, "?") {
			built += "?" + params
		}
		return built

	case "postgres":
		name := strings.TrimPrefix(strings.TrimSpace(d.Name), "/")
		if name == "" {
			return strings.TrimSpace(d.URL)
		}
		host := strings.TrimSpace(d.Host)
		if host == "" {
			host = "127.0.0.1"
		}
		port := d.Port
		if port <= 0 {
			port = 5432
		}
		sslMode := strings.TrimSpace(d.SSLMode)
		if sslMode == "" {
			sslMode = "disable"
		}
		q := url.Values{}
		if rawParams := strings.TrimPrefix(strings.TrimSpace(d.Params), "?"); rawParams != "" {
			if extra, err := url.ParseQuery(rawParams); err == nil {
				for k, vals := range extra {
					for _, v := range vals {
						q.Add(k, v)
					}
				}
			}
		}
		if q.Get("sslmode") == "" {
			q.Set("sslmode", sslMode)
		}
		u := &url.URL{
			Scheme:   "postgres",
			Host:     net.JoinHostPort(host, strconv.Itoa(port)),
			Path:     "/" + name,
			RawQuery: q.Encode(),
		}
		user := strings.TrimSpace(d.User)
		if d.Password != "" {
			u.User = url.UserPassword(user, d.Password)
		} else if user != "" {
			u.User = url.User(user)
		}
		return u.String()

	case "mysql":
		name := strings.TrimPrefix(strings.TrimSpace(d.Name), "/")
		if name == "" {
			return strings.TrimSpace(d.URL)
		}
		host := strings.TrimSpace(d.Host)
		if host == "" {
			host = "127.0.0.1"
		}
		port := d.Port
		if port <= 0 {
			port = 3306
		}
		mc := mysql.NewConfig()
		mc.User = strings.TrimSpace(d.User)
		mc.Passwd = d.Password
		mc.Net = "tcp"
		mc.Addr = net.JoinHostPort(host, strconv.Itoa(port))
		mc.DBName = name
		mc.ParseTime = true
		charset := strings.TrimSpace(d.Charset)
		if charset == "" {
			charset = "utf8mb4"
		}
		mc.Params = map[string]string{"charset": charset}
		tz := strings.TrimSpace(d.Timezone)
		if tz == "" || strings.EqualFold(tz, "UTC") {
			mc.Loc = time.UTC
		} else if strings.EqualFold(tz, "Local") {
			mc.Loc = time.Local
		} else if loc, err := time.LoadLocation(tz); err == nil {
			mc.Loc = loc
		} else {
			mc.Loc = time.UTC
		}
		if rawParams := strings.TrimPrefix(strings.TrimSpace(d.Params), "?"); rawParams != "" {
			if extra, err := url.ParseQuery(rawParams); err == nil {
				for k, vals := range extra {
					if strings.EqualFold(k, "parseTime") || strings.EqualFold(k, "loc") {
						continue
					}
					if len(vals) > 0 {
						mc.Params[k] = vals[len(vals)-1]
					}
				}
			}
		}
		return mc.FormatDSN()

	default:
		return strings.TrimSpace(d.URL)
	}
}

func (d *Database) SyncURL() {
	if built := d.BuildURL(); built != "" {
		d.URL = built
	}
}

func (d *Database) HydrateFieldsFromURL() {
	rawURL := strings.TrimSpace(d.URL)
	if rawURL == "" || d.HasStructuredTarget() {
		return
	}
	switch normalizeDriverName(d.Driver) {
	case "sqlite":
		raw := strings.TrimPrefix(rawURL, "sqlite://")
		if idx := strings.Index(raw, "?"); idx >= 0 {
			d.Params = raw[idx+1:]
			raw = raw[:idx]
		}
		d.Path = raw

	case "postgres":
		u, err := url.Parse(rawURL)
		if err != nil || u.Host == "" {
			return
		}
		if h, p, splitErr := net.SplitHostPort(u.Host); splitErr == nil {
			d.Host = h
			if n, convErr := strconv.Atoi(p); convErr == nil {
				d.Port = n
			}
		} else {
			d.Host = u.Host
			d.Port = 5432
		}
		d.Name = strings.TrimPrefix(u.Path, "/")
		if u.User != nil {
			d.User = u.User.Username()
			if pw, ok := u.User.Password(); ok {
				d.Password = pw
			}
		}
		q := u.Query()
		if sm := q.Get("sslmode"); sm != "" {
			d.SSLMode = sm
			q.Del("sslmode")
		}
		if rem := q.Encode(); rem != "" {
			d.Params = rem
		}

	case "mysql":
		trimmed := strings.TrimPrefix(rawURL, "mysql://")
		mc, err := mysql.ParseDSN(trimmed)
		if err != nil {
			return
		}
		d.User = mc.User
		d.Password = mc.Passwd
		d.Name = mc.DBName
		if mc.Addr != "" {
			if h, p, splitErr := net.SplitHostPort(mc.Addr); splitErr == nil {
				d.Host = h
				if n, convErr := strconv.Atoi(p); convErr == nil {
					d.Port = n
				}
			} else {
				d.Host = mc.Addr
				d.Port = 3306
			}
		}
		if cs, ok := mc.Params["charset"]; ok && cs != "" {
			d.Charset = cs
		}
		if mc.Loc != nil {
			d.Timezone = mc.Loc.String()
		}
	}
}

func (r Redis) HasStructuredTarget() bool {
	return strings.TrimSpace(r.Host) != "" ||
		r.Port > 0 ||
		strings.TrimSpace(r.Username) != "" ||
		r.Password != "" ||
		r.DB > 0
}

func (r Redis) BuildURL() string {
	if !r.HasStructuredTarget() {
		return strings.TrimSpace(r.URL)
	}
	host := strings.TrimSpace(r.Host)
	if host == "" {
		host = "127.0.0.1"
	}
	port := r.Port
	if port <= 0 {
		port = 6379
	}
	db := r.DB
	if db < 0 {
		db = 0
	}
	u := &url.URL{
		Scheme: "redis",
		Host:   net.JoinHostPort(host, strconv.Itoa(port)),
		Path:   "/" + strconv.Itoa(db),
	}
	user := strings.TrimSpace(r.Username)
	if r.Password != "" || user != "" {
		u.User = url.UserPassword(user, r.Password)
	}
	return u.String()
}

func (r *Redis) SyncURL() {
	if built := r.BuildURL(); built != "" {
		r.URL = built
	}
}

func (r *Redis) HydrateFieldsFromURL() {
	rawURL := strings.TrimSpace(r.URL)
	if rawURL == "" || strings.TrimSpace(r.Host) != "" {
		return
	}
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		return
	}
	if h, p, splitErr := net.SplitHostPort(u.Host); splitErr == nil {
		r.Host = h
		if n, convErr := strconv.Atoi(p); convErr == nil {
			r.Port = n
		}
	} else {
		r.Host = u.Host
		r.Port = 6379
	}
	if u.User != nil {
		r.Username = u.User.Username()
		if pw, ok := u.User.Password(); ok {
			r.Password = pw
		}
	}
	if dbStr := strings.Trim(u.Path, "/"); dbStr != "" {
		if n, convErr := strconv.Atoi(dbStr); convErr == nil && n >= 0 {
			r.DB = n
		}
	}
}

func Load(path string) (Config, error) {
	cfg := Default()

	if path != "" {
		data, err := os.ReadFile(path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return cfg, fmt.Errorf("read config: %w", err)
		}
		if len(data) > 0 {
			var disk diskConfig
			if err := yaml.Unmarshal(data, &disk); err != nil {
				return cfg, fmt.Errorf("parse config: %w", err)
			}
			applyDisk(&cfg, disk)
		}
	}

	cfg.Database.HydrateFieldsFromURL()
	cfg.Redis.HydrateFieldsFromURL()
	cfg.Database.SyncURL()
	cfg.Redis.SyncURL()

	applyEnv(&cfg)
	return cfg, nil
}

func (c Config) Initialized() bool {
	dbURL := strings.TrimSpace(c.Database.BuildURL())
	if dbURL == "" {
		dbURL = strings.TrimSpace(c.Database.URL)
	}
	return dbURL != "" && c.Security.MasterKey != "" && c.Security.CookieKey != ""
}

func Save(path string, cfg Config) error {
	type diskHTTP struct {
		Address       string `yaml:"address"`
		PublicBaseURL string `yaml:"public_base_url"`
		ReadTimeout   string `yaml:"read_timeout"`
		WriteTimeout  string `yaml:"write_timeout"`
	}
	type disk struct {
		HTTP     diskHTTP `yaml:"http"`
		Database Database `yaml:"database"`
		Security Security `yaml:"security"`
		Redis    Redis    `yaml:"redis"`
		Storage  Storage  `yaml:"storage"`
		Media    Media    `yaml:"media"`
		Plugins  Plugins  `yaml:"plugins"`
	}

	dbOut := cfg.Database
	dbOut.HydrateFieldsFromURL()
	switch normalizeDriverName(dbOut.Driver) {
	case "sqlite":
		dbOut.Driver = "sqlite"
		dbOut.Host = ""
		dbOut.Port = 0
		dbOut.Name = ""
		dbOut.User = ""
		dbOut.Password = ""
		dbOut.SSLMode = ""
		dbOut.Charset = ""
		dbOut.Timezone = ""
		if dbOut.Path != "" {
			dbOut.URL = ""
		}
	case "postgres":
		dbOut.Driver = "postgres"
		dbOut.Path = ""
		dbOut.Charset = ""
		dbOut.Timezone = ""
		if dbOut.Name != "" {
			if dbOut.Host == "" {
				dbOut.Host = "127.0.0.1"
			}
			if dbOut.Port <= 0 {
				dbOut.Port = 5432
			}
			if dbOut.SSLMode == "" {
				dbOut.SSLMode = "disable"
			}
			dbOut.URL = ""
		}
	case "mysql":
		dbOut.Driver = "mysql"
		dbOut.Path = ""
		dbOut.SSLMode = ""
		if dbOut.Name != "" {
			if dbOut.Host == "" {
				dbOut.Host = "127.0.0.1"
			}
			if dbOut.Port <= 0 {
				dbOut.Port = 3306
			}
			if dbOut.Charset == "" {
				dbOut.Charset = "utf8mb4"
			}
			if dbOut.Timezone == "" {
				dbOut.Timezone = "UTC"
			}
			dbOut.URL = ""
		}
	}

	redisOut := cfg.Redis
	redisOut.HydrateFieldsFromURL()
	if redisOut.Host == "" && redisOut.URL == "" {
		redisOut.Host = "127.0.0.1"
		redisOut.Port = 6379
	}
	if redisOut.Host != "" {
		if redisOut.Port <= 0 {
			redisOut.Port = 6379
		}
		redisOut.URL = ""
	}

	readTO := "30s"
	if cfg.HTTP.ReadTimeout > 0 {
		readTO = cfg.HTTP.ReadTimeout.String()
	}
	writeTO := "120s"
	if cfg.HTTP.WriteTimeout > 0 {
		writeTO = cfg.HTTP.WriteTimeout.String()
	}

	d := disk{
		HTTP: diskHTTP{
			Address:       cfg.HTTP.Address,
			PublicBaseURL: cfg.HTTP.PublicBaseURL,
			ReadTimeout:   readTO,
			WriteTimeout:  writeTO,
		},
		Database: dbOut,
		Security: cfg.Security,
		Redis:    redisOut,
		Storage:  cfg.Storage,
		Media:    cfg.Media,
		Plugins:  cfg.Plugins,
	}

	data, err := yaml.Marshal(d)
	if err != nil {
		return err
	}
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func applyDisk(cfg *Config, disk diskConfig) {
	if disk.HTTP.Address != "" {
		cfg.HTTP.Address = disk.HTTP.Address
	}
	if disk.HTTP.PublicBaseURL != "" {
		cfg.HTTP.PublicBaseURL = disk.HTTP.PublicBaseURL
	}
	if d, err := time.ParseDuration(disk.HTTP.ReadTimeout); err == nil && d > 0 {
		cfg.HTTP.ReadTimeout = d
	}
	if d, err := time.ParseDuration(disk.HTTP.WriteTimeout); err == nil && d > 0 {
		cfg.HTTP.WriteTimeout = d
	}
	if disk.Database.Driver != "" {
		cfg.Database.Driver = disk.Database.Driver
	}
	if disk.Database.Host != "" {
		cfg.Database.Host = disk.Database.Host
	}
	if disk.Database.Port > 0 {
		cfg.Database.Port = disk.Database.Port
	}
	if disk.Database.Name != "" {
		cfg.Database.Name = disk.Database.Name
	}
	if disk.Database.User != "" {
		cfg.Database.User = disk.Database.User
	}
	if disk.Database.Password != "" {
		cfg.Database.Password = disk.Database.Password
	}
	if disk.Database.SSLMode != "" {
		cfg.Database.SSLMode = disk.Database.SSLMode
	}
	if disk.Database.Charset != "" {
		cfg.Database.Charset = disk.Database.Charset
	}
	if disk.Database.Timezone != "" {
		cfg.Database.Timezone = disk.Database.Timezone
	}
	if disk.Database.Path != "" {
		cfg.Database.Path = disk.Database.Path
	}
	if disk.Database.Params != "" {
		cfg.Database.Params = disk.Database.Params
	}
	if disk.Database.URL != "" {
		cfg.Database.URL = disk.Database.URL
	}
	if disk.Database.MaxConns > 0 {
		cfg.Database.MaxConns = disk.Database.MaxConns
	}
	if disk.Security.MasterKey != "" {
		cfg.Security.MasterKey = disk.Security.MasterKey
	}
	if disk.Security.CookieKey != "" {
		cfg.Security.CookieKey = disk.Security.CookieKey
	}
	if disk.Security.SecureCookies != nil {
		cfg.Security.SecureCookies = *disk.Security.SecureCookies
	}
	if disk.Security.HSTSEnabled != nil {
		cfg.Security.HSTSEnabled = *disk.Security.HSTSEnabled
	}
	if disk.Security.RegistrationMode != "" {
		cfg.Security.RegistrationMode = strings.ToLower(strings.TrimSpace(disk.Security.RegistrationMode))
	}
	if disk.Security.AllowGuestView != nil {
		cfg.Security.AllowGuestView = *disk.Security.AllowGuestView
	}
	cfg.Redis = disk.Redis
	if disk.Storage.Root != "" {
		cfg.Storage.Root = disk.Storage.Root
	}
	if disk.Storage.DefaultStrategy != "" {
		cfg.Storage.DefaultStrategy = disk.Storage.DefaultStrategy
	}
	if disk.Storage.MetadataBackend != "" {
		cfg.Storage.MetadataBackend = disk.Storage.MetadataBackend
	}
	if disk.Storage.MaxUploadMB > 0 {
		cfg.Storage.MaxUploadMB = disk.Storage.MaxUploadMB
	}
	if disk.Media.FFmpegPath != "" {
		cfg.Media.FFmpegPath = disk.Media.FFmpegPath
	}
	if disk.Media.PreviewMaxEdge > 0 {
		cfg.Media.PreviewMaxEdge = disk.Media.PreviewMaxEdge
	}
	if disk.Media.ThumbMaxEdge > 0 {
		cfg.Media.ThumbMaxEdge = disk.Media.ThumbMaxEdge
	}
	if disk.Media.ExifTimezone != "" {
		cfg.Media.ExifTimezone = disk.Media.ExifTimezone
	}
	if disk.Media.KeepUgoiraZip != nil {
		cfg.Media.KeepUgoiraZip = *disk.Media.KeepUgoiraZip
	}
	if disk.Media.TranscodeWorkers > 0 {
		cfg.Media.TranscodeWorkers = disk.Media.TranscodeWorkers
	}
	if disk.Plugins.Enabled != nil {
		cfg.Plugins.Enabled = *disk.Plugins.Enabled
	}
	if disk.Plugins.Directory != "" {
		cfg.Plugins.Directory = disk.Plugins.Directory
	}
	if disk.Plugins.RuntimesDir != "" {
		cfg.Plugins.RuntimesDir = disk.Plugins.RuntimesDir
	}
	if disk.Plugins.PythonPath != "" {
		cfg.Plugins.PythonPath = disk.Plugins.PythonPath
	}
	if disk.Plugins.UVPath != "" {
		cfg.Plugins.UVPath = disk.Plugins.UVPath
	}
	if disk.Plugins.AutoBootstrapUV != nil {
		cfg.Plugins.AutoBootstrapUV = *disk.Plugins.AutoBootstrapUV
	}
}

func applyEnv(cfg *Config) {
	setString("NYAGALLERY_HTTP_ADDRESS", &cfg.HTTP.Address)
	setString("NYAGALLERY_PUBLIC_BASE_URL", &cfg.HTTP.PublicBaseURL)
	setString("NYAGALLERY_DATABASE_DRIVER", &cfg.Database.Driver)

	dbFieldsEnvChanged := false
	for _, pair := range []struct {
		env    string
		target *string
	}{
		{"NYAGALLERY_DATABASE_HOST", &cfg.Database.Host},
		{"NYAGALLERY_DATABASE_NAME", &cfg.Database.Name},
		{"NYAGALLERY_DATABASE_USER", &cfg.Database.User},
		{"NYAGALLERY_DATABASE_PASSWORD", &cfg.Database.Password},
		{"NYAGALLERY_DATABASE_SSL_MODE", &cfg.Database.SSLMode},
		{"NYAGALLERY_DATABASE_CHARSET", &cfg.Database.Charset},
		{"NYAGALLERY_DATABASE_TIMEZONE", &cfg.Database.Timezone},
		{"NYAGALLERY_DATABASE_PATH", &cfg.Database.Path},
		{"NYAGALLERY_DATABASE_PARAMS", &cfg.Database.Params},
	} {
		if v, ok := os.LookupEnv(pair.env); ok && v != "" {
			*pair.target = v
			dbFieldsEnvChanged = true
		}
	}
	if v, ok := os.LookupEnv("NYAGALLERY_DATABASE_PORT"); ok && v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Database.Port = n
			dbFieldsEnvChanged = true
		}
	}
	if dbFieldsEnvChanged || cfg.Database.HasStructuredTarget() {
		cfg.Database.SyncURL()
	}
	if v, ok := os.LookupEnv("NYAGALLERY_DATABASE_URL"); ok && v != "" {
		cfg.Database.URL = v
		cfg.Database.HydrateFieldsFromURL()
	}
	if v, ok := os.LookupEnv("NYAGALLERY_MAX_CONNECTIONS"); ok {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Database.MaxConns = int32(n)
		}
	}

	setString("NYAGALLERY_MASTER_KEY", &cfg.Security.MasterKey)
	setString("NYAGALLERY_COOKIE_KEY", &cfg.Security.CookieKey)
	setString("NYAGALLERY_REGISTRATION_MODE", &cfg.Security.RegistrationMode)
	setBool("NYAGALLERY_SECURE_COOKIES", &cfg.Security.SecureCookies)
	setBool("NYAGALLERY_HSTS_ENABLED", &cfg.Security.HSTSEnabled)
	setBool("NYAGALLERY_ALLOW_GUEST_VIEW", &cfg.Security.AllowGuestView)

	redisFieldsEnvChanged := false
	for _, pair := range []struct {
		env    string
		target *string
	}{
		{"NYAGALLERY_REDIS_HOST", &cfg.Redis.Host},
		{"NYAGALLERY_REDIS_USERNAME", &cfg.Redis.Username},
		{"NYAGALLERY_REDIS_PASSWORD", &cfg.Redis.Password},
	} {
		if v, ok := os.LookupEnv(pair.env); ok && v != "" {
			*pair.target = v
			redisFieldsEnvChanged = true
		}
	}
	if v, ok := os.LookupEnv("NYAGALLERY_REDIS_PORT"); ok && v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Redis.Port = n
			redisFieldsEnvChanged = true
		}
	}
	if v, ok := os.LookupEnv("NYAGALLERY_REDIS_DB"); ok && v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			cfg.Redis.DB = n
			redisFieldsEnvChanged = true
		}
	}
	if v, ok := os.LookupEnv("NYAGALLERY_REDIS_ENABLED"); ok && v != "" {
		cfg.Redis.Enabled, _ = strconv.ParseBool(v)
	} else if redisFieldsEnvChanged && strings.TrimSpace(cfg.Redis.Host) != "" {
		cfg.Redis.Enabled = true
	}
	if redisFieldsEnvChanged || cfg.Redis.HasStructuredTarget() {
		cfg.Redis.SyncURL()
	}
	if value, ok := os.LookupEnv("NYAGALLERY_REDIS_URL"); ok {
		cfg.Redis.URL = value
		cfg.Redis.Enabled = value != ""
		if value != "" {
			cfg.Redis.Host = ""
			cfg.Redis.HydrateFieldsFromURL()
		}
	}

	setString("NYAGALLERY_STORAGE_ROOT", &cfg.Storage.Root)
	setString("NYAGALLERY_STORAGE_STRATEGY", &cfg.Storage.DefaultStrategy)
	setString("NYAGALLERY_METADATA_BACKEND", &cfg.Storage.MetadataBackend)
	if v, ok := os.LookupEnv("NYAGALLERY_MAX_UPLOAD_MB"); ok {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Storage.MaxUploadMB = n
		}
	}

	setString("NYAGALLERY_MEDIA_FFMPEG_PATH", &cfg.Media.FFmpegPath)
	setString("NYAGALLERY_MEDIA_EXIF_TIMEZONE", &cfg.Media.ExifTimezone)
	setBool("NYAGALLERY_MEDIA_KEEP_UGOIRA_ZIP", &cfg.Media.KeepUgoiraZip)
	if v, ok := os.LookupEnv("NYAGALLERY_MEDIA_PREVIEW_MAX_EDGE"); ok {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Media.PreviewMaxEdge = n
		}
	}
	if v, ok := os.LookupEnv("NYAGALLERY_MEDIA_THUMB_MAX_EDGE"); ok {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Media.ThumbMaxEdge = n
		}
	}
	if v, ok := os.LookupEnv("NYAGALLERY_MEDIA_TRANSCODE_WORKERS"); ok {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Media.TranscodeWorkers = n
		}
	}

	setBool("NYAGALLERY_PLUGINS_ENABLED", &cfg.Plugins.Enabled)
	setString("NYAGALLERY_PLUGINS_DIR", &cfg.Plugins.Directory)
	setString("NYAGALLERY_PLUGINS_RUNTIMES_DIR", &cfg.Plugins.RuntimesDir)
	setString("NYAGALLERY_PLUGINS_PYTHON_PATH", &cfg.Plugins.PythonPath)
	setString("NYAGALLERY_PLUGINS_UV_PATH", &cfg.Plugins.UVPath)
	setBool("NYAGALLERY_PLUGINS_AUTO_BOOTSTRAP_UV", &cfg.Plugins.AutoBootstrapUV)
}

func setString(name string, target *string) {
	if value, ok := os.LookupEnv(name); ok && value != "" {
		*target = value
	}
}

func setBool(name string, target *bool) {
	if value, ok := os.LookupEnv(name); ok && value != "" {
		if b, err := strconv.ParseBool(value); err == nil {
			*target = b
		}
	}
}
