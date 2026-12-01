package storage

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
)

type LocalBackend struct {
	name string
	root string
}

func NewLocalBackend(name, root string) *LocalBackend {
	return &LocalBackend{name: normalizeStrategyName(name), root: root}
}

func (b *LocalBackend) Name() string   { return b.name }
func (b *LocalBackend) Type() string   { return "local" }
func (b *LocalBackend) IsRemote() bool { return false }

func (b *LocalBackend) resolve(key string) (string, error) {
	return archive.SafeJoinUnder(b.root, key)
}

func (b *LocalBackend) Put(_ context.Context, key string, data []byte, _ string) error {
	abs, err := b.resolve(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", abs, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, abs); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (b *LocalBackend) Get(_ context.Context, key string) ([]byte, error) {
	abs, err := b.resolve(key)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(abs)
}

func (b *LocalBackend) Exists(_ context.Context, key string) (bool, error) {
	abs, err := b.resolve(key)
	if err != nil {
		return false, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	return !info.IsDir(), nil
}

func (b *LocalBackend) Delete(_ context.Context, key string) error {
	abs, err := b.resolve(key)
	if err != nil {
		return err
	}
	err = os.Remove(abs)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
