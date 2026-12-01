package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

type WebDAVBackend struct {
	name     string
	endpoint string
	prefix   string
	username string
	password string
	token    string
	client   *http.Client
}

func NewWebDAVBackend(cfg StrategyConfig) (*WebDAVBackend, error) {
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if ep == "" {
		return nil, errors.New("webdav endpoint is required")
	}
	return &WebDAVBackend{
		name:     normalizeStrategyName(cfg.Name),
		endpoint: ep,
		prefix:   cfg.Prefix,
		username: cfg.Username,
		password: cfg.Password,
		token:    cfg.Token,
		client:   &http.Client{Timeout: time.Duration(cfg.TimeoutSeconds) * time.Second},
	}, nil
}

func (b *WebDAVBackend) Name() string   { return b.name }
func (b *WebDAVBackend) Type() string   { return "webdav" }
func (b *WebDAVBackend) IsRemote() bool { return true }

func (b *WebDAVBackend) urlFor(key string) string {
	full := joinObjectKey(b.prefix, key)
	segs := strings.Split(full, "/")
	for i, s := range segs {
		segs[i] = url.PathEscape(s)
	}
	return b.endpoint + "/" + strings.Join(segs, "/")
}

func (b *WebDAVBackend) applyAuth(req *http.Request) {
	if b.token != "" {
		req.Header.Set("Authorization", "Bearer "+b.token)
	} else if b.username != "" {
		req.SetBasicAuth(b.username, b.password)
	}
}

func (b *WebDAVBackend) ensureParentDirs(ctx context.Context, key string) {
	dir := path.Dir(joinObjectKey(b.prefix, key))
	if dir == "." || dir == "/" || dir == "" {
		return
	}
	parts := strings.Split(dir, "/")
	cur := ""
	for _, p := range parts {
		if p == "" {
			continue
		}
		if cur == "" {
			cur = url.PathEscape(p)
		} else {
			cur += "/" + url.PathEscape(p)
		}
		req, err := http.NewRequestWithContext(ctx, "MKCOL", b.endpoint+"/"+cur+"/", nil)
		if err != nil {
			continue
		}
		b.applyAuth(req)
		resp, err := b.client.Do(req)
		if err == nil {
			resp.Body.Close()
		}
	}
}

func (b *WebDAVBackend) Put(ctx context.Context, key string, data []byte, contentType string) error {
	b.ensureParentDirs(ctx, key)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, b.urlFor(key), bytes.NewReader(data))
	if err != nil {
		return err
	}
	b.applyAuth(req)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := b.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("webdav put failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func (b *WebDAVBackend) Get(ctx context.Context, key string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, b.urlFor(key), nil)
	if err != nil {
		return nil, err
	}
	b.applyAuth(req)
	resp, err := b.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("webdav get failed: HTTP %d", resp.StatusCode)
	}
	return readAllBounded(resp.Body, 256<<20)
}

func (b *WebDAVBackend) Exists(ctx context.Context, key string) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, b.urlFor(key), nil)
	if err != nil {
		return false, err
	}
	b.applyAuth(req)
	resp, err := b.client.Do(req)
	if err != nil {
		return false, err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, nil
	}
	return resp.StatusCode >= 200 && resp.StatusCode < 300, nil
}

func (b *WebDAVBackend) Delete(ctx context.Context, key string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, b.urlFor(key), nil)
	if err != nil {
		return err
	}
	b.applyAuth(req)
	resp, err := b.client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("webdav delete failed: HTTP %d", resp.StatusCode)
	}
	return nil
}
