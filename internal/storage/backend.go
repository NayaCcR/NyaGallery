package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
)

const LocalStrategyName = "local"

type Backend interface {
	Name() string
	Type() string
	IsRemote() bool
	Put(ctx context.Context, key string, data []byte, contentType string) error
	Get(ctx context.Context, key string) ([]byte, error)
	Exists(ctx context.Context, key string) (bool, error)
	Delete(ctx context.Context, key string) error
}

// StrategyConfig holds configuration for any of the 6 supported storage backends:
// local, webdav, upyun, oss, s3 (S3/R2/MinIO/B2), onedrive.
type StrategyConfig struct {
	Name            string `json:"name"`
	Type            string `json:"type"`
	Prefix          string `json:"prefix,omitempty"`
	TimeoutSeconds  int    `json:"timeout_seconds,omitempty"`
	IsDefault       bool   `json:"is_default"`
	Enabled         bool   `json:"enabled"`

	// Local
	RootPath string `json:"root_path,omitempty"`

	// WebDAV / Upyun / OSS / S3 / OneDrive shared endpoint/auth fields
	Endpoint        string `json:"endpoint,omitempty"`
	Region          string `json:"region,omitempty"`
	Bucket          string `json:"bucket,omitempty"`
	Username        string `json:"username,omitempty"`
	Password        string `json:"password,omitempty"`
	AccessKeyID     string `json:"access_key_id,omitempty"`
	AccessKeySecret string `json:"access_key_secret,omitempty"`
	Token           string `json:"token,omitempty"`
	RefreshToken    string `json:"refresh_token,omitempty"`
	ClientID        string `json:"client_id,omitempty"`
	ClientSecret    string `json:"client_secret,omitempty"`
	TenantID        string `json:"tenant_id,omitempty"`
	PathStyle       bool   `json:"path_style,omitempty"`
	PublicURLPrefix string `json:"public_url_prefix,omitempty"`
}

// Masked returns a copy safe for API responses (secret fields replaced with "***" if set).
func (c StrategyConfig) Masked() StrategyConfig {
	out := c
	if out.Password != "" {
		out.Password = "***"
	}
	if out.AccessKeySecret != "" {
		out.AccessKeySecret = "***"
	}
	if out.Token != "" {
		out.Token = "***"
	}
	if out.RefreshToken != "" {
		out.RefreshToken = "***"
	}
	if out.ClientSecret != "" {
		out.ClientSecret = "***"
	}
	return out
}

func (c *StrategyConfig) PreserveSecretsFrom(prev StrategyConfig) {
	if c.Password == "" || c.Password == "***" {
		c.Password = prev.Password
	}
	if c.AccessKeySecret == "" || c.AccessKeySecret == "***" {
		c.AccessKeySecret = prev.AccessKeySecret
	}
	if c.Token == "" || c.Token == "***" {
		c.Token = prev.Token
	}
	if c.RefreshToken == "" || c.RefreshToken == "***" {
		c.RefreshToken = prev.RefreshToken
	}
	if c.ClientSecret == "" || c.ClientSecret == "***" {
		c.ClientSecret = prev.ClientSecret
	}
}

func normalizeStrategyName(name string) string {
	s := archive.SafeKeyPart(strings.ToLower(strings.TrimSpace(name)))
	if s == "" {
		return LocalStrategyName
	}
	return s
}

func normalizeBackendType(t string) string {
	v := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(t)), "-", "_")
	switch v {
	case "r2", "minio", "b2", "aws_s3", "s3_compatible":
		return "s3"
	case "aliyun_oss", "alibaba_oss":
		return "oss"
	case "graph", "onedrive_graph":
		return "onedrive"
	default:
		return v
	}
}

func joinObjectKey(prefix, rel string) string {
	p := strings.Trim(path.Clean("/"+strings.TrimSpace(prefix)), "/")
	r := strings.Trim(path.Clean("/"+strings.TrimSpace(rel)), "/")
	if p == "" || p == "." {
		return r
	}
	if r == "" || r == "." {
		return p
	}
	return p + "/" + r
}

func buildBackend(cfg StrategyConfig, defaultLocalRoot string) (Backend, error) {
	cfg.Name = normalizeStrategyName(cfg.Name)
	cfg.Type = normalizeBackendType(cfg.Type)
	if cfg.TimeoutSeconds <= 0 {
		cfg.TimeoutSeconds = 60
	}
	switch cfg.Type {
	case "local":
		root := strings.TrimSpace(cfg.RootPath)
		if root == "" {
			root = defaultLocalRoot
		}
		return NewLocalBackend(cfg.Name, root), nil
	case "webdav":
		return NewWebDAVBackend(cfg)
	case "upyun":
		return NewUpyunBackend(cfg)
	case "oss":
		return NewOSSBackend(cfg)
	case "s3":
		return NewS3Backend(cfg)
	case "onedrive":
		return NewOneDriveBackend(cfg)
	default:
		return nil, fmt.Errorf("unsupported storage backend type %q (supported: local, webdav, upyun, oss, s3, onedrive)", cfg.Type)
	}
}

// Manager manages encrypted storage strategies and the local remote-cache directory.
type Manager struct {
	DB          *database.DB
	Box         *appcrypto.Box
	StorageRoot string

	mu         sync.RWMutex
	configs    map[string]StrategyConfig
	backends   map[string]Backend
	defaultKey string
}

func NewManager(ctx context.Context, db *database.DB, box *appcrypto.Box, storageRoot string) (*Manager, error) {
	m := &Manager{
		DB:          db,
		Box:         box,
		StorageRoot: storageRoot,
		configs:     make(map[string]StrategyConfig),
		backends:    make(map[string]Backend),
		defaultKey:  LocalStrategyName,
	}
	localCfg := StrategyConfig{
		Name:      LocalStrategyName,
		Type:      "local",
		RootPath:  storageRoot,
		IsDefault: true,
		Enabled:   true,
	}
	m.configs[LocalStrategyName] = localCfg
	m.backends[LocalStrategyName] = NewLocalBackend(LocalStrategyName, storageRoot)
	if err := os.MkdirAll(filepath.Join(storageRoot, "remote-cache"), 0o755); err != nil {
		return nil, err
	}
	if err := m.Reload(ctx); err != nil {
		return nil, err
	}
	return m, nil
}

func (m *Manager) Reload(ctx context.Context) error {
	rows, err := m.DB.Query(ctx, `SELECT name, backend_type, config_ciphertext, config_nonce, is_default, enabled FROM storage_strategies`)
	if err != nil {
		return err
	}
	defer rows.Close()

	nextConfigs := map[string]StrategyConfig{
		LocalStrategyName: {
			Name:      LocalStrategyName,
			Type:      "local",
			RootPath:  m.StorageRoot,
			IsDefault: true,
			Enabled:   true,
		},
	}
	nextBackends := map[string]Backend{
		LocalStrategyName: NewLocalBackend(LocalStrategyName, m.StorageRoot),
	}
	defaultName := LocalStrategyName

	for rows.Next() {
		var name, bType string
		var cipherText, nonce []byte
		var isDef, enabled int
		if err := rows.Scan(&name, &bType, &cipherText, &nonce, &isDef, &enabled); err != nil {
			return err
		}
		plain, err := m.Box.Decrypt(cipherText, nonce, []byte("storage_strategy:"+name))
		if err != nil {
			continue
		}
		var cfg StrategyConfig
		if err := json.Unmarshal(plain, &cfg); err != nil {
			continue
		}
		cfg.Name = normalizeStrategyName(name)
		cfg.Type = normalizeBackendType(bType)
		cfg.IsDefault = isDef != 0
		cfg.Enabled = enabled != 0
		b, err := buildBackend(cfg, m.StorageRoot)
		if err != nil {
			continue
		}
		nextConfigs[cfg.Name] = cfg
		nextBackends[cfg.Name] = b
		if cfg.IsDefault && cfg.Enabled {
			defaultName = cfg.Name
		}
	}
	if defaultName != LocalStrategyName {
		lc := nextConfigs[LocalStrategyName]
		lc.IsDefault = false
		nextConfigs[LocalStrategyName] = lc
	}

	m.mu.Lock()
	m.configs = nextConfigs
	m.backends = nextBackends
	m.defaultKey = defaultName
	m.mu.Unlock()
	return rows.Err()
}

func (m *Manager) DefaultName() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.defaultKey
}

func (m *Manager) List() []StrategyConfig {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]StrategyConfig, 0, len(m.configs))
	for _, c := range m.configs {
		out = append(out, c.Masked())
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDefault != out[j].IsDefault {
			return out[i].IsDefault
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func (m *Manager) Backend(name string) (Backend, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	key := normalizeStrategyName(name)
	if strings.TrimSpace(name) == "" {
		key = m.defaultKey
	}
	b, ok := m.backends[key]
	if !ok {
		return nil, fmt.Errorf("storage strategy %q not found", key)
	}
	return b, nil
}

func (m *Manager) Upsert(ctx context.Context, cfg StrategyConfig) (StrategyConfig, error) {
	cfg.Name = normalizeStrategyName(cfg.Name)
	cfg.Type = normalizeBackendType(cfg.Type)
	if cfg.Name == "" || cfg.Type == "" {
		return StrategyConfig{}, errors.New("strategy name and type are required")
	}
	if cfg.TimeoutSeconds <= 0 {
		cfg.TimeoutSeconds = 60
	}

	m.mu.RLock()
	if prev, ok := m.configs[cfg.Name]; ok {
		cfg.PreserveSecretsFrom(prev)
	}
	m.mu.RUnlock()

	if _, err := buildBackend(cfg, m.StorageRoot); err != nil {
		return StrategyConfig{}, err
	}

	raw, err := json.Marshal(cfg)
	if err != nil {
		return StrategyConfig{}, err
	}
	ct, nonce, err := m.Box.Encrypt(raw, []byte("storage_strategy:"+cfg.Name))
	if err != nil {
		return StrategyConfig{}, err
	}

	tx, err := m.DB.Begin(ctx)
	if err != nil {
		return StrategyConfig{}, err
	}
	defer tx.Rollback(ctx)

	if cfg.IsDefault {
		if _, err := tx.Exec(ctx, `UPDATE storage_strategies SET is_default=0`); err != nil {
			return StrategyConfig{}, err
		}
	}
	isDef, en := 0, 0
	if cfg.IsDefault {
		isDef = 1
	}
	if cfg.Enabled {
		en = 1
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = tx.Exec(ctx,
		`INSERT INTO storage_strategies(name, backend_type, config_ciphertext, config_nonce, is_default, enabled, created_at, updated_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7, $8)
		 ON CONFLICT(name) DO UPDATE SET
			backend_type=EXCLUDED.backend_type,
			config_ciphertext=EXCLUDED.config_ciphertext,
			config_nonce=EXCLUDED.config_nonce,
			is_default=EXCLUDED.is_default,
			enabled=EXCLUDED.enabled,
			updated_at=EXCLUDED.updated_at`,
		cfg.Name, cfg.Type, ct, nonce, isDef, en, now, now,
	)
	if err != nil {
		return StrategyConfig{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return StrategyConfig{}, err
	}
	if err := m.Reload(ctx); err != nil {
		return StrategyConfig{}, err
	}
	return cfg.Masked(), nil
}

func (m *Manager) Delete(ctx context.Context, name string) error {
	key := normalizeStrategyName(name)
	if key == LocalStrategyName {
		return errors.New("cannot delete built-in local strategy")
	}
	res, err := m.DB.Exec(ctx, `DELETE FROM storage_strategies WHERE name=$1`, key)
	if err != nil {
		return err
	}
	if database.RowsAffected(res) == 0 {
		return database.ErrNoRows
	}
	return m.Reload(ctx)
}

func (m *Manager) Test(ctx context.Context, cfg StrategyConfig) error {
	cfg.Name = normalizeStrategyName(cfg.Name)
	cfg.Type = normalizeBackendType(cfg.Type)
	m.mu.RLock()
	if prev, ok := m.configs[cfg.Name]; ok {
		cfg.PreserveSecretsFrom(prev)
	}
	m.mu.RUnlock()
	b, err := buildBackend(cfg, m.StorageRoot)
	if err != nil {
		return err
	}
	probeKey := ".nyagallery-probe-" + fmt.Sprintf("%d", time.Now().UnixNano())
	if err := b.Put(ctx, probeKey, []byte("ok"), "text/plain"); err != nil {
		return fmt.Errorf("put probe failed: %w", err)
	}
	got, err := b.Get(ctx, probeKey)
	if err != nil {
		_ = b.Delete(ctx, probeKey)
		return fmt.Errorf("get probe failed: %w", err)
	}
	_ = b.Delete(ctx, probeKey)
	if !bytes.Equal(got, []byte("ok")) {
		return errors.New("probe readback mismatch")
	}
	return nil
}

// RemoteCachePath returns the deterministic local cache file path for a remote original.
func (m *Manager) RemoteCachePath(strategy, relPath string) (string, error) {
	return archive.SafeJoinUnder(
		filepath.Join(m.StorageRoot, "remote-cache"),
		path.Join(normalizeStrategyName(strategy), strings.TrimPrefix(relPath, "/")),
	)
}

// FetchToLocalCache ensures a remote original exists in storage/remote-cache and returns its local file path.
func (m *Manager) FetchToLocalCache(ctx context.Context, strategy, relPath string) (string, error) {
	b, err := m.Backend(strategy)
	if err != nil {
		return "", err
	}
	if !b.IsRemote() {
		return archive.SafeJoinUnder(m.StorageRoot, relPath)
	}
	cachePath, err := m.RemoteCachePath(strategy, relPath)
	if err != nil {
		return "", err
	}
	if info, statErr := os.Stat(cachePath); statErr == nil && !info.IsDir() && info.Size() > 0 {
		return cachePath, nil
	}
	data, err := b.Get(ctx, relPath)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		return "", err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", cachePath, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, cachePath); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return cachePath, nil
}

// PushLocalFile uploads an already-staged local file to a remote backend and optionally caches it.
func (m *Manager) PushLocalFile(ctx context.Context, strategy, relPath, localPath, contentType string) error {
	b, err := m.Backend(strategy)
	if err != nil {
		return err
	}
	if !b.IsRemote() {
		return nil
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	if err := b.Put(ctx, relPath, data, contentType); err != nil {
		return err
	}
	// Populate remote-cache so immediate preview/transcode avoids an extra roundtrip.
	if cachePath, err := m.RemoteCachePath(strategy, relPath); err == nil {
		if os.MkdirAll(filepath.Dir(cachePath), 0o755) == nil {
			_ = os.WriteFile(cachePath, data, 0o644)
		}
	}
	return nil
}

func readAllBounded(r io.Reader, maxBytes int64) ([]byte, error) {
	if maxBytes <= 0 {
		maxBytes = 256 << 20
	}
	data, err := io.ReadAll(io.LimitReader(r, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("remote object exceeds maximum allowed size")
	}
	return data, nil
}
