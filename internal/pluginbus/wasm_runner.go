package pluginbus

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

type cachedWasmModule struct {
	modTime  time.Time
	compiled wazero.CompiledModule
}

type WasmRunner struct {
	mu      sync.Mutex
	runtime wazero.Runtime
	cache   map[string]cachedWasmModule
}

func NewWasmRunner(ctx context.Context) (*WasmRunner, error) {
	cfg := wazero.NewRuntimeConfig().WithCloseOnContextDone(true)
	r := wazero.NewRuntimeWithConfig(ctx, cfg)
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, r); err != nil {
		_ = r.Close(ctx)
		return nil, fmt.Errorf("init wasi_snapshot_preview1: %w", err)
	}
	return &WasmRunner{
		runtime: r,
		cache:   make(map[string]cachedWasmModule),
	}, nil
}

func (w *WasmRunner) Close(ctx context.Context) error {
	if w.runtime != nil {
		return w.runtime.Close(ctx)
	}
	return nil
}

func (w *WasmRunner) loadModule(ctx context.Context, wasmPath string) (wazero.CompiledModule, error) {
	info, err := os.Stat(wasmPath)
	if err != nil {
		return nil, fmt.Errorf("stat wasm entry: %w", err)
	}

	w.mu.Lock()
	defer w.mu.Unlock()
	if cached, ok := w.cache[wasmPath]; ok && cached.modTime.Equal(info.ModTime()) {
		return cached.compiled, nil
	}
	wasmBytes, err := os.ReadFile(wasmPath)
	if err != nil {
		return nil, err
	}
	compiled, err := w.runtime.CompileModule(ctx, wasmBytes)
	if err != nil {
		return nil, fmt.Errorf("compile wasm %s: %w", filepath.Base(wasmPath), err)
	}
	w.cache[wasmPath] = cachedWasmModule{modTime: info.ModTime(), compiled: compiled}
	return compiled, nil
}

func (w *WasmRunner) Invoke(ctx context.Context, plugin *LoadedPlugin, req InvokeRequest, timeout time.Duration) (InvokeResponse, error) {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	entryPath := filepath.Join(plugin.Dir, filepath.FromSlash(plugin.Manifest.Entry))
	compiled, err := w.loadModule(tctx, entryPath)
	if err != nil {
		return InvokeResponse{}, err
	}

	reqBytes, err := json.Marshal(req)
	if err != nil {
		return InvokeResponse{}, err
	}
	var stdout, stderr bytes.Buffer
	modCfg := wazero.NewModuleConfig().
		WithName(""). // anonymous instance so concurrent invocations never collide
		WithStdin(bytes.NewReader(reqBytes)).
		WithStdout(&stdout).
		WithStderr(&stderr).
		WithArgs(plugin.Manifest.ID)

	inst, err := w.runtime.InstantiateModule(tctx, compiled, modCfg)
	if inst != nil {
		_ = inst.Close(tctx)
	}
	if err != nil && stdout.Len() == 0 {
		return InvokeResponse{}, fmt.Errorf("wasm plugin %s failed: %w (%s)", plugin.Manifest.ID, err, stderr.String())
	}

	var resp InvokeResponse
	if err := json.Unmarshal(bytes.TrimSpace(stdout.Bytes()), &resp); err != nil {
		return InvokeResponse{}, fmt.Errorf("decode wasm response from %s: %w (stderr=%s)", plugin.Manifest.ID, err, stderr.String())
	}
	return resp, nil
}
