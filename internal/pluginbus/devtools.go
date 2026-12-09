package pluginbus

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// InvokePlugin executes an explicit RPC action on a discovered plugin by ID.
// If req.Config contains keys, they override the persisted config for this call only.
func (b *Bus) InvokePlugin(ctx context.Context, pluginID string, req InvokeRequest, timeout time.Duration) (InvokeResponse, error) {
	b.mu.RLock()
	p, ok := b.plugins[pluginID]
	b.mu.RUnlock()
	if !ok {
		return InvokeResponse{}, fmt.Errorf("plugin %q not found", pluginID)
	}
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	return b.invokePlugin(ctx, p, req, timeout)
}

type PluginCheckResult struct {
	OK       bool      `json:"ok"`
	Path     string    `json:"path"`
	Manifest *Manifest `json:"manifest,omitempty"`
	Errors   []string  `json:"errors"`
	Warnings []string  `json:"warnings"`
}

// CheckPluginDir validates a v2 plugin folder's plugin.json, entrypoint, permissions, and source files.
func CheckPluginDir(dir string) PluginCheckResult {
	abs, err := filepath.Abs(dir)
	if err != nil {
		abs = dir
	}
	res := PluginCheckResult{
		Path:     filepath.ToSlash(abs),
		Errors:   []string{},
		Warnings: []string{},
	}
	info, err := os.Stat(abs)
	if err != nil || !info.IsDir() {
		res.Errors = append(res.Errors, fmt.Sprintf("plugin directory not found: %s", abs))
		return res
	}
	manifestPath := filepath.Join(abs, "plugin.json")
	m, err := LoadManifestFile(manifestPath)
	if err != nil {
		res.Errors = append(res.Errors, err.Error())
		return res
	}
	res.Manifest = &m

	entryPath := filepath.Join(abs, filepath.FromSlash(m.Entry))
	cleanAbs := filepath.Clean(abs)
	cleanEntry := filepath.Clean(entryPath)
	if !strings.HasPrefix(cleanEntry, cleanAbs+string(os.PathSeparator)) {
		res.Errors = append(res.Errors, fmt.Sprintf("entry path escapes plugin directory: %s", m.Entry))
	} else if st, statErr := os.Stat(cleanEntry); statErr != nil || st.IsDir() {
		res.Errors = append(res.Errors, fmt.Sprintf("entry file missing: %s", m.Entry))
	}

	if m.RuntimeKind() == "python" {
		_ = filepath.WalkDir(abs, func(p string, d os.DirEntry, walkErr error) error {
			if walkErr != nil || d.IsDir() || !strings.HasSuffix(strings.ToLower(d.Name()), ".py") {
				return nil
			}
			raw, rErr := os.ReadFile(p)
			if rErr != nil {
				return nil
			}
			content := string(raw)
			if strings.Contains(content, "import nyagallery.app") || strings.Contains(content, "from nyagallery.app") {
				rel, _ := filepath.Rel(abs, p)
				res.Errors = append(res.Errors, fmt.Sprintf("%s: forbidden legacy import nyagallery.app (use nyagallery_sdk instead)", filepath.ToSlash(rel)))
			}
			return nil
		})
	}
	if len(m.Provides) == 0 && len(m.URLPatterns) == 0 && len(m.Events) == 0 {
		res.Warnings = append(res.Warnings, "manifest declares no provides, url_patterns, or events")
	}

	res.OK = len(res.Errors) == 0
	return res
}

type PluginTestCheck struct {
	Name       string `json:"name"`
	OK         bool   `json:"ok"`
	DurationMS int64  `json:"duration_ms"`
	Detail     string `json:"detail,omitempty"`
	Error      string `json:"error,omitempty"`
}

type PluginContractResult struct {
	OK       bool              `json:"ok"`
	Path     string            `json:"path"`
	PluginID string            `json:"plugin_id,omitempty"`
	Runtime  string            `json:"runtime,omitempty"`
	Checks   []PluginTestCheck `json:"checks"`
	Errors   []string          `json:"errors"`
}

// TestPluginContract runs a sandboxed lifecycle/RPC contract test against a plugin directory
// without requiring a database or running server.
func TestPluginContract(ctx context.Context, dir, runtimesDir, sdkDir, configuredPython, configuredUV string) PluginContractResult {
	check := CheckPluginDir(dir)
	res := PluginContractResult{
		Path:   check.Path,
		Checks: []PluginTestCheck{},
		Errors: append([]string{}, check.Errors...),
	}
	res.Checks = append(res.Checks, PluginTestCheck{
		Name:   "manifest_check",
		OK:     check.OK,
		Detail: fmt.Sprintf("warnings=%d", len(check.Warnings)),
		Error:  strings.Join(check.Errors, "; "),
	})
	if !check.OK || check.Manifest == nil {
		return res
	}
	m := *check.Manifest
	res.PluginID = m.ID
	res.Runtime = m.Runtime

	abs, _ := filepath.Abs(dir)
	lp := &LoadedPlugin{
		Manifest: m,
		Dir:      abs,
		Enabled:  true,
		Config:   map[string]any{},
	}
	for _, f := range m.ConfigSchema {
		if f.Default != nil {
			lp.Config[f.Key] = f.Default
		}
	}

	var invoke func(req InvokeRequest) (InvokeResponse, error)
	var cleanup func()

	switch m.RuntimeKind() {
	case "wasm-wasi":
		wr, err := NewWasmRunner(ctx)
		if err != nil {
			res.Errors = append(res.Errors, "init wasm runner: "+err.Error())
			return res
		}
		cleanup = func() { _ = wr.Close(ctx) }
		invoke = func(req InvokeRequest) (InvokeResponse, error) {
			return wr.Invoke(ctx, lp, req, 20*time.Second)
		}
	case "native":
		nr := NewNativeRunner()
		cleanup = func() {}
		invoke = func(req InvokeRequest) (InvokeResponse, error) {
			return nr.Invoke(ctx, lp, req, 20*time.Second)
		}
	case "python":
		pr := NewPythonRunner(runtimesDir, sdkDir)
		pr.ConfiguredPythonPath = configuredPython
		pr.ConfiguredUVPath = configuredUV
		cleanup = func() {}
		invoke = func(req InvokeRequest) (InvokeResponse, error) {
			return pr.Invoke(ctx, lp, req, 30*time.Second)
		}
	default:
		res.Errors = append(res.Errors, fmt.Sprintf("unsupported runtime %q", m.Runtime))
		return res
	}
	defer cleanup()

	// 1. Health probe
	t0 := time.Now()
	hResp, err := invoke(InvokeRequest{
		Action:   "health",
		PluginID: m.ID,
		Config:   lp.Config,
	})
	hCheck := PluginTestCheck{
		Name:       "rpc_health",
		DurationMS: time.Since(t0).Milliseconds(),
	}
	if err != nil || !hResp.OK {
		errMsg := ""
		if err != nil {
			errMsg = err.Error()
		} else {
			errMsg = hResp.Error
		}
		hCheck.OK = false
		hCheck.Error = errMsg
		res.Errors = append(res.Errors, "rpc_health: "+errMsg)
	} else {
		hCheck.OK = true
		hCheck.Detail = "ok"
	}
	res.Checks = append(res.Checks, hCheck)

	// 2. Event dispatch probe (if plugin subscribes to events)
	if len(m.Events) > 0 {
		evName := m.Events[0]
		if evName == "*" {
			evName = "asset.created"
		}
		t1 := time.Now()
		eResp, eErr := invoke(InvokeRequest{
			Action:   "event",
			PluginID: m.ID,
			Event:    evName,
			Payload:  map[string]any{"asset_key": "contract_test_asset", "dry_run": true},
			Config:   lp.Config,
		})
		eCheck := PluginTestCheck{
			Name:       "rpc_event:" + evName,
			DurationMS: time.Since(t1).Milliseconds(),
		}
		if eErr != nil || !eResp.OK {
			errMsg := eResp.Error
			if eErr != nil {
				errMsg = eErr.Error()
			}
			eCheck.OK = false
			eCheck.Error = errMsg
			res.Errors = append(res.Errors, eCheck.Name+": "+errMsg)
		} else {
			eCheck.OK = true
			eCheck.Detail = "handled"
		}
		res.Checks = append(res.Checks, eCheck)
	}

	// 3. Service capability probe (for declared service:* providers)
	for _, capName := range m.Provides {
		if !strings.HasPrefix(capName, "service:") {
			continue
		}
		samplePayload := map[string]any{"ping": true}
		if capName == "service:tag-translate" {
			samplePayload = map[string]any{"tags": []string{"桜", "original"}, "locale": "zh-CN"}
		}
		t2 := time.Now()
		sResp, sErr := invoke(InvokeRequest{
			Action:     "service",
			PluginID:   m.ID,
			Capability: capName,
			Payload:    samplePayload,
			Config:     lp.Config,
		})
		sCheck := PluginTestCheck{
			Name:       "rpc_service:" + capName,
			DurationMS: time.Since(t2).Milliseconds(),
		}
		if sErr != nil || !sResp.OK {
			errMsg := sResp.Error
			if sErr != nil {
				errMsg = sErr.Error()
			}
			sCheck.OK = false
			sCheck.Error = errMsg
			res.Errors = append(res.Errors, sCheck.Name+": "+errMsg)
		} else {
			sCheck.OK = true
			sCheck.Detail = "ok"
		}
		res.Checks = append(res.Checks, sCheck)
	}

	res.OK = len(res.Errors) == 0
	return res
}

// InitPluginScaffold creates a ready-to-run NyaGallery v2 plugin scaffold for python, wasm, or native runtimes.
func InitPluginScaffold(name, runtimeKind, targetDir, title string) (string, error) {
	id := strings.ToLower(strings.TrimSpace(name))
	if !pluginIDRe.MatchString(id) {
		return "", fmt.Errorf("invalid plugin id %q (expected 2-64 chars matching [a-z0-9._-])", id)
	}
	base := targetDir
	if strings.TrimSpace(base) == "" {
		base = "."
	}
	folder := filepath.Join(base, id)
	if _, err := os.Stat(folder); err == nil {
		return "", fmt.Errorf("target folder already exists: %s", folder)
	}
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return "", err
	}

	displayTitle := strings.TrimSpace(title)
	if displayTitle == "" {
		displayTitle = strings.ReplaceAll(strings.ReplaceAll(id, "-", " "), "_", " ")
	}
	rt := strings.ToLower(strings.TrimSpace(runtimeKind))
	if rt == "" {
		rt = "python"
	}

	var manifest Manifest
	var entryName, entryContent string
	switch rt {
	case "python":
		entryName = "main.py"
		manifest = Manifest{
			ID:          id,
			Name:        displayTitle,
			Version:     "0.1.0",
			APIVersion:  SupportedAPIVersion,
			Description: displayTitle + " plugin for NyaGallery Go Core.",
			Runtime:     "python>=3.11",
			EnvScope:    "shared",
			Entry:       entryName,
			Permissions: []string{"events", "services"},
			Provides:    []string{"service:" + id},
			Events:      []string{"asset.created"},
		}
		entryContent = fmt.Sprintf(`"""NyaGallery v2 Python plugin: %s."""
from __future__ import annotations

from typing import Any
from nyagallery_sdk import PluginContext


def handle_service(ctx: PluginContext, capability: str, payload: dict[str, Any]) -> dict[str, Any]:
    ctx.log(f"service {capability} called")
    return {
        "ok": True,
        "plugin": ctx.plugin_id,
        "capability": capability,
        "echo": payload,
    }


def on_event(ctx: PluginContext, event: str, payload: dict[str, Any]) -> None:
    ctx.log(f"received event {event}: {payload.get('asset_key', '')}")
`, displayTitle)

	case "wasm", "wasm-wasi":
		entryName = "plugin.wasm"
		manifest = Manifest{
			ID:          id,
			Name:        displayTitle,
			Version:     "0.1.0",
			APIVersion:  SupportedAPIVersion,
			Description: displayTitle + " WASM plugin for NyaGallery Go Core.",
			Runtime:     "wasm-wasi",
			Entry:       entryName,
			Permissions: []string{"services"},
			Provides:    []string{"service:" + id},
		}
		entryName = "main.go"
		entryContent = fmt.Sprintf(`package main

import "github.com/nayaccr/nyagallery/sdk/go/nyaplugin"

// Build with: GOOS=wasip1 GOARCH=wasm go build -o plugin.wasm .
func main() {
	nyaplugin.Serve(func(req nyaplugin.Request) (any, error) {
		return map[string]any{
			"plugin":     %q,
			"capability": req.Capability,
			"echo":       req.Payload,
		}, nil
	})
}
`, id)

	case "native", "go":
		entryName = "main.go"
		binName := id
		manifest = Manifest{
			ID:          id,
			Name:        displayTitle,
			Version:     "0.1.0",
			APIVersion:  SupportedAPIVersion,
			Description: displayTitle + " native plugin for NyaGallery Go Core.",
			Runtime:     "native",
			Entry:       binName,
			Permissions: []string{"services"},
			Provides:    []string{"service:" + id},
		}
		entryContent = fmt.Sprintf(`package main

import "github.com/nayaccr/nyagallery/sdk/go/nyaplugin"

// Build with: go build -o %s .
func main() {
	nyaplugin.Serve(func(req nyaplugin.Request) (any, error) {
		return map[string]any{
			"plugin":     %q,
			"capability": req.Capability,
			"echo":       req.Payload,
		}, nil
	})
}
`, binName, id)

	default:
		_ = os.RemoveAll(folder)
		return "", errors.New("runtime must be python, wasm, or native")
	}

	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(folder, "plugin.json"), append(manifestBytes, '\n'), 0o644); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(folder, entryName), []byte(entryContent), 0o644); err != nil {
		return "", err
	}
	readme := fmt.Sprintf("# %s\n\n- Plugin ID: `%s`\n- Runtime: `%s`\n- API Version: `%s`\n\n## Verify\n\n```bash\nnyagallery plugin check %s\nnyagallery plugin test %s\n```\n",
		displayTitle, id, manifest.Runtime, SupportedAPIVersion, id, id)
	if err := os.WriteFile(filepath.Join(folder, "README.md"), []byte(readme), 0o644); err != nil {
		return "", err
	}
	abs, _ := filepath.Abs(folder)
	return filepath.ToSlash(abs), nil
}
