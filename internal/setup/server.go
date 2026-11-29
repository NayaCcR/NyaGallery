package setup

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/config"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
	"github.com/nayaccr/nyagallery/internal/pluginbus"
	"github.com/nayaccr/nyagallery/internal/redisclient"
	"github.com/nayaccr/nyagallery/migrations"
)

type Server struct {
	ConfigPath string
	WebRoot    string
	EmbedWeb   fs.FS
	Config     config.Config
	Done       chan struct{}
	once       sync.Once
	completed  bool
	mu         sync.RWMutex
}

type setupRequest struct {
	Driver           string `json:"driver"`
	URL              string `json:"url"`
	DBHost           string `json:"db_host"`
	DBPort           int    `json:"db_port"`
	DBName           string `json:"db_name"`
	DBUser           string `json:"db_user"`
	DBPassword       string `json:"db_password"`
	DBSSLMode        string `json:"db_ssl_mode"`
	DBPath           string `json:"db_path"`
	StorageRoot      string `json:"storage_root"`
	PublicBaseURL    string `json:"public_base_url"`
	AllowGuestView   *bool  `json:"allow_guest_view"`
	RegistrationMode string `json:"registration_mode"`
	Username         string `json:"username"`
	Password         string `json:"password"`

	// Optional Redis configuration
	RedisEnabled  bool   `json:"redis_enabled"`
	RedisHost     string `json:"redis_host"`
	RedisPort     int    `json:"redis_port"`
	RedisUsername string `json:"redis_username"`
	RedisPassword string `json:"redis_password"`
	RedisDB       int    `json:"redis_db"`
	RedisURL      string `json:"redis_url"`

	// Optional Python / uv runtime configuration
	PythonMode      string `json:"python_mode"` // skip | auto_uv | custom_python
	PythonPath      string `json:"python_path"`
	UVPath          string `json:"uv_path"`
	UVMirrorURL     string `json:"uv_mirror_url"`
	AutoBootstrapUV bool   `json:"auto_bootstrap_uv"`
	PrepareShared   bool   `json:"prepare_shared_env"`
}

func (in setupRequest) toRedisConfig() config.Redis {
	r := config.Redis{
		Enabled:  in.RedisEnabled,
		Host:     strings.TrimSpace(in.RedisHost),
		Port:     in.RedisPort,
		Username: strings.TrimSpace(in.RedisUsername),
		Password: in.RedisPassword,
		DB:       in.RedisDB,
		URL:      strings.TrimSpace(in.RedisURL),
	}
	if r.Host == "" && r.URL == "" {
		r.Host = "127.0.0.1"
	}
	if r.Port <= 0 && r.Host != "" {
		r.Port = 6379
	}
	r.HydrateFieldsFromURL()
	r.SyncURL()
	return r
}

func (in setupRequest) toDatabaseConfig(maxConns int32) config.Database {
	dbCfg := config.Database{
		Driver:   strings.ToLower(strings.TrimSpace(in.Driver)),
		Host:     strings.TrimSpace(in.DBHost),
		Port:     in.DBPort,
		Name:     strings.TrimSpace(in.DBName),
		User:     strings.TrimSpace(in.DBUser),
		Password: in.DBPassword,
		SSLMode:  strings.TrimSpace(in.DBSSLMode),
		Path:     strings.TrimSpace(in.DBPath),
		URL:      strings.TrimSpace(in.URL),
		MaxConns: maxConns,
	}
	if dbCfg.Driver == "" {
		dbCfg.Driver = "sqlite"
	}
	if strings.EqualFold(dbCfg.Driver, "sqlite") && dbCfg.Path == "" && dbCfg.URL == "" {
		storageRoot := strings.TrimSpace(in.StorageRoot)
		if storageRoot == "" {
			storageRoot = "./storage"
		}
		dbCfg.Path = filepath.ToSlash(filepath.Join(storageRoot, "nyagallery-v2.db"))
	}
	dbCfg.HydrateFieldsFromURL()
	dbCfg.SyncURL()
	return dbCfg
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "setup_required"})
	})
	mux.HandleFunc("GET /api/v1/setup/status", s.status)
	mux.HandleFunc("POST /api/v1/setup/test", s.test)
	mux.HandleFunc("POST /api/v1/setup/test-redis", s.testRedis)
	mux.HandleFunc("POST /api/v1/setup/test-python", s.testPython)
	mux.HandleFunc("POST /api/v1/setup/bootstrap-uv", s.bootstrapUV)
	mux.HandleFunc("POST /api/v1/setup/apply", s.apply)
	mux.HandleFunc("GET /", s.page)
	return mux
}

func (s *Server) isCompleted() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.completed
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	if s.isCompleted() {
		writeJSON(w, http.StatusOK, map[string]any{"initialized": true})
		return
	}
	runtimesDir := s.Config.Plugins.RuntimesDir
	if strings.TrimSpace(runtimesDir) == "" {
		runtimesDir = filepath.ToSlash(filepath.Join(s.Config.Storage.Root, "runtimes"))
	}
	rtStatus := pluginbus.NewPythonRunner(runtimesDir, "./sdk/python").Status()
	writeJSON(w, http.StatusOK, map[string]any{
		"initialized":      false,
		"drivers":          []string{"sqlite", "postgres", "mysql"},
		"default_storage":  s.Config.Storage.Root,
		"default_base_url": s.Config.HTTP.PublicBaseURL,
		"runtime_status":   rtStatus,
	})
}

func (s *Server) test(w http.ResponseWriter, r *http.Request) {
	if s.isCompleted() {
		http.NotFound(w, r)
		return
	}
	var in setupRequest
	if !decodeJSON(r, &in) {
		writeError(w, http.StatusBadRequest, "database configuration is required")
		return
	}
	dbCfg := in.toDatabaseConfig(2)
	if dbCfg.URL == "" {
		writeError(w, http.StatusBadRequest, "database configuration is required")
		return
	}
	db, err := database.Open(r.Context(), dbCfg.Driver, dbCfg.URL, 2)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	defer db.Close()
	if database.HasLegacySchema(r.Context(), db) {
		writeError(w, http.StatusConflict, "目标数据库已包含旧版表结构（如旧 Python 版 nyagallery.db），请更换新路径（例如 ./storage/nyagallery-v2.db）或先备份旧库。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "driver": dbCfg.Driver})
}

func (s *Server) testRedis(w http.ResponseWriter, r *http.Request) {
	if s.isCompleted() {
		http.NotFound(w, r)
		return
	}
	var in setupRequest
	if !decodeJSON(r, &in) {
		writeError(w, http.StatusBadRequest, "redis configuration is required")
		return
	}
	redisCfg := in.toRedisConfig()
	if err := redisclient.TestConnection(r.Context(), redisCfg); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) testPython(w http.ResponseWriter, r *http.Request) {
	if s.isCompleted() {
		http.NotFound(w, r)
		return
	}
	var body struct {
		PythonPath string `json:"python_path"`
	}
	if !decodeJSON(r, &body) {
		writeError(w, http.StatusBadRequest, "python_path is required")
		return
	}
	probe := pluginbus.ProbePython(r.Context(), body.PythonPath)
	writeJSON(w, http.StatusOK, probe)
}

func (s *Server) bootstrapUV(w http.ResponseWriter, r *http.Request) {
	if s.isCompleted() {
		http.NotFound(w, r)
		return
	}
	var body struct {
		StorageRoot      string `json:"storage_root"`
		MirrorURL        string `json:"mirror_url"`
		PrepareSharedEnv bool   `json:"prepare_shared_env"`
		ForceDownload    bool   `json:"force_download"`
	}
	_ = decodeJSON(r, &body)
	root := strings.TrimSpace(body.StorageRoot)
	if root == "" {
		root = s.Config.Storage.Root
	}
	if root == "" {
		root = "./storage"
	}
	runner := pluginbus.NewPythonRunner(filepath.Join(root, "runtimes"), "./sdk/python")
	res, err := runner.BootstrapUV(r.Context(), body.MirrorURL, body.PrepareSharedEnv, body.ForceDownload)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"result":  res,
		"runtime": runner.Status(),
	})
}

func (s *Server) apply(w http.ResponseWriter, r *http.Request) {
	if s.isCompleted() {
		http.NotFound(w, r)
		return
	}
	var in setupRequest
	if !decodeJSON(r, &in) {
		writeError(w, http.StatusBadRequest, "invalid setup payload")
		return
	}
	masterUsername := strings.TrimSpace(in.Username)
	if masterUsername == "" {
		masterUsername = "master"
	}
	if _, err := auth.ValidateUsername(masterUsername); err != nil {
		writeError(w, http.StatusBadRequest, "invalid username: "+err.Error())
		return
	}
	masterPassword := in.Password
	if masterPassword == "" {
		var genErr error
		masterPassword, genErr = auth.GenerateInitialPassword(16)
		if genErr != nil {
			writeError(w, http.StatusInternalServerError, "failed to generate initial master password")
			return
		}
	} else if err := auth.ValidatePassword(masterPassword); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	dbCfg := in.toDatabaseConfig(s.Config.Database.MaxConns)
	if dbCfg.URL == "" {
		writeError(w, http.StatusBadRequest, "database configuration is required")
		return
	}
	masterKey, err := randomSecret(32)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate master key")
		return
	}
	cookieKey, err := randomSecret(32)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate cookie key")
		return
	}

	cfg := s.Config
	cfg.Database = dbCfg
	if strings.TrimSpace(in.PublicBaseURL) != "" {
		cfg.HTTP.PublicBaseURL = strings.TrimSpace(in.PublicBaseURL)
	}
	if strings.TrimSpace(in.StorageRoot) != "" {
		cfg.Storage.Root = strings.TrimSpace(in.StorageRoot)
		cfg.Plugins.Directory = filepath.ToSlash(filepath.Join(cfg.Storage.Root, "plugins"))
		cfg.Plugins.RuntimesDir = filepath.ToSlash(filepath.Join(cfg.Storage.Root, "runtimes"))
	}
	if in.AllowGuestView != nil {
		cfg.Security.AllowGuestView = *in.AllowGuestView
	}
	if strings.TrimSpace(in.RegistrationMode) != "" {
		cfg.Security.RegistrationMode = strings.ToLower(strings.TrimSpace(in.RegistrationMode))
	}
	cfg.Security.MasterKey = masterKey
	cfg.Security.CookieKey = cookieKey

	if in.RedisEnabled {
		redisCfg := in.toRedisConfig()
		if err := redisclient.TestConnection(r.Context(), redisCfg); err != nil {
			writeError(w, http.StatusUnprocessableEntity, "Redis connection failed: "+err.Error())
			return
		}
		cfg.Redis = redisCfg
	} else {
		cfg.Redis.Enabled = false
	}

	switch strings.ToLower(strings.TrimSpace(in.PythonMode)) {
	case "auto_uv":
		cfg.Plugins.AutoBootstrapUV = true
		cfg.Plugins.PythonPath = ""
		cfg.Plugins.UVPath = strings.TrimSpace(in.UVPath)
		runner := pluginbus.NewPythonRunner(cfg.Plugins.RuntimesDir, "./sdk/python")
		runner.ConfiguredUVPath = cfg.Plugins.UVPath
		if _, bErr := runner.BootstrapUV(r.Context(), in.UVMirrorURL, in.PrepareShared, false); bErr != nil {
			writeError(w, http.StatusUnprocessableEntity, "uv runtime bootstrap failed: "+bErr.Error())
			return
		}
	case "custom_python":
		pyPath := strings.TrimSpace(in.PythonPath)
		if pyPath == "" {
			writeError(w, http.StatusBadRequest, "python_path is required when python_mode is custom_python")
			return
		}
		probe := pluginbus.ProbePython(r.Context(), pyPath)
		if !probe.Valid {
			writeError(w, http.StatusUnprocessableEntity, "invalid python_path: "+probe.Error)
			return
		}
		cfg.Plugins.PythonPath = pyPath
		cfg.Plugins.UVPath = strings.TrimSpace(in.UVPath)
		cfg.Plugins.AutoBootstrapUV = false
	default:
		cfg.Plugins.AutoBootstrapUV = in.AutoBootstrapUV
		cfg.Plugins.PythonPath = strings.TrimSpace(in.PythonPath)
		cfg.Plugins.UVPath = strings.TrimSpace(in.UVPath)
	}

	if err := archive.NewStore(cfg.Storage.Root).EnsureLayout(); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "failed to create storage layout: "+err.Error())
		return
	}

	db, err := database.Open(r.Context(), cfg.Database.Driver, cfg.Database.URL, cfg.Database.MaxConns)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	defer db.Close()

	if err := database.MigrateFS(r.Context(), db, migrations.FS, "."); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "database migration failed: "+err.Error())
		return
	}
	box, err := appcrypto.NewBox(cfg.Security.MasterKey)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	authSvc := &auth.Service{DB: db, Box: box}
	user, err := authSvc.UpsertMasterUser(r.Context(), masterUsername, masterPassword, true)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "master account setup failed: "+err.Error())
		return
	}
	if err := config.Save(s.ConfigPath, cfg); err != nil {
		writeError(w, http.StatusInternalServerError, "could not persist config.yaml: "+err.Error())
		return
	}

	slog.Info("Initial master account generated during OOBE (password change required on first login)",
		"username", user.Username,
		"role", user.Role,
	)
	fmt.Fprintf(os.Stdout, "\n============================================================\n")
	fmt.Fprintf(os.Stdout, "NyaGallery OOBE Initial Master Account\n")
	fmt.Fprintf(os.Stdout, "  Username: %s\n", user.Username)
	fmt.Fprintf(os.Stdout, "  Password: %s\n", masterPassword)
	fmt.Fprintf(os.Stdout, "  Notice:   You must change this password on first login.\n")
	fmt.Fprintf(os.Stdout, "  CLI:      nyagallery master reset-password\n")
	fmt.Fprintf(os.Stdout, "============================================================\n\n")

	s.mu.Lock()
	s.completed = true
	s.mu.Unlock()
	writeJSON(w, http.StatusCreated, map[string]any{
		"status":               "saved",
		"database_driver":      cfg.Database.Driver,
		"master_username":      user.Username,
		"master_password":      masterPassword,
		"admin_username":       user.Username,
		"must_change_password": true,
		"storage_root":         cfg.Storage.Root,
	})
	if s.Done != nil {
		go func() {
			time.Sleep(150 * time.Millisecond)
			s.once.Do(func() { close(s.Done) })
		}()
	}
}

func (s *Server) page(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
		http.NotFound(w, r)
		return
	}
	if s.WebRoot != "" && !strings.EqualFold(s.WebRoot, "embed") {
		if absRoot, err := filepath.Abs(s.WebRoot); err == nil {
			relPath := strings.TrimPrefix(filepath.Clean(filepath.FromSlash(r.URL.Path)), string(filepath.Separator))
			if relPath != "" && relPath != "." {
				candidate := filepath.Join(absRoot, relPath)
				if rel, relErr := filepath.Rel(absRoot, candidate); relErr == nil &&
					rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
					if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
						if strings.HasPrefix(r.URL.Path, "/assets/") {
							w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
						}
						http.ServeFile(w, r, candidate)
						return
					}
				}
			}
			index := filepath.Join(absRoot, "index.html")
			if info, statErr := os.Stat(index); statErr == nil && !info.IsDir() {
				if file, openErr := os.Open(index); openErr == nil {
					defer file.Close()
					w.Header().Set("Cache-Control", "no-cache")
					http.ServeContent(w, r, "index.html", info.ModTime(), file)
					return
				}
			}
		}
	}
	if s.EmbedWeb != nil && serveEmbeddedPage(w, r, s.EmbedWeb) {
		return
	}
	http.Error(w, "NyaGallery setup is required. Build the web app or POST /api/v1/setup/apply.", http.StatusServiceUnavailable)
}

func serveEmbeddedPage(w http.ResponseWriter, r *http.Request, fsys fs.FS) bool {
	rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if rel != "" && rel != "." {
		if info, err := fs.Stat(fsys, rel); err == nil && !info.IsDir() {
			if strings.HasPrefix(r.URL.Path, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			return serveEmbeddedFile(w, r, fsys, rel, info.ModTime())
		}
	}
	info, err := fs.Stat(fsys, "index.html")
	if err != nil || info.IsDir() {
		return false
	}
	w.Header().Set("Cache-Control", "no-cache")
	return serveEmbeddedFile(w, r, fsys, "index.html", info.ModTime())
}

func serveEmbeddedFile(w http.ResponseWriter, r *http.Request, fsys fs.FS, name string, modTime time.Time) bool {
	f, err := fsys.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, path.Base(name), modTime, rs)
		return true
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return false
	}
	http.ServeContent(w, r, path.Base(name), modTime, bytes.NewReader(data))
	return true
}

func decodeJSON(r *http.Request, target any) bool {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(target) == nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"data": value})
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": message})
}

func randomSecret(size int) (string, error) {
	b := make([]byte, size)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
