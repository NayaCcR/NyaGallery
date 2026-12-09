package pluginbus

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const SupportedAPIVersion = "2"

var (
	pluginIDRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,63}$`)
	groupScopeRe  = regexp.MustCompile(`^group:[a-z0-9][a-z0-9._-]{0,47}$`)
	validPermsSet = map[string]bool{
		"read_assets":  true,
		"write_assets": true,
		"credentials":  true,
		"network":      true,
		"notify":       true,
		"routes":       true,
		"events":       true,
		"services":     true,
	}
)

type ConfigFieldOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type ConfigFieldSchema struct {
	Key         string              `json:"key"`
	Type        string              `json:"type"` // "string" | "secret" | "number" | "boolean" | "select"
	Label       string              `json:"label"`
	Description string              `json:"description,omitempty"`
	Placeholder string              `json:"placeholder,omitempty"`
	Required    bool                `json:"required,omitempty"`
	Default     any                 `json:"default,omitempty"`
	Options     []ConfigFieldOption `json:"options,omitempty"`
}

type Manifest struct {
	ID               string              `json:"id"`
	Name             string              `json:"name"`
	Version          string              `json:"version"`
	APIVersion       string              `json:"api_version"`
	Description      string              `json:"description,omitempty"`
	Author           string              `json:"author,omitempty"`
	Runtime          string              `json:"runtime"`               // "wasm-wasi" | "native" | "python>=3.11"
	EnvScope         string              `json:"env_scope,omitempty"`   // "shared" | "isolated" | "group:<name>"
	Entry            string              `json:"entry"`                 // e.g. "main.py", "plugin.wasm", "plugin-bin"
	Dependencies     []string            `json:"dependencies,omitempty"`
	Permissions      []string            `json:"permissions,omitempty"`
	Requires         []string            `json:"requires,omitempty"`
	OptionalRequires []string            `json:"optional_requires,omitempty"`
	Provides         []string            `json:"provides,omitempty"`
	URLPatterns      []string            `json:"url_patterns,omitempty"`
	Events           []string            `json:"events,omitempty"`
	ConfigSchema     []ConfigFieldSchema `json:"config_schema,omitempty"`
}

func (m *Manifest) RuntimeKind() string {
	r := strings.ToLower(strings.TrimSpace(m.Runtime))
	switch {
	case r == "wasm-wasi" || r == "wasm":
		return "wasm-wasi"
	case r == "native":
		return "native"
	case strings.HasPrefix(r, "python"):
		return "python"
	default:
		return r
	}
}

func (m *Manifest) EffectiveEnvScope() string {
	s := strings.TrimSpace(m.EnvScope)
	if s == "" {
		return "shared"
	}
	return s
}

func (m *Manifest) HasPermission(perm string) bool {
	for _, p := range m.Permissions {
		if p == perm {
			return true
		}
	}
	return false
}

func (m *Manifest) SecretKeys() map[string]bool {
	out := make(map[string]bool)
	for _, field := range m.ConfigSchema {
		if strings.EqualFold(field.Type, "secret") {
			out[field.Key] = true
		}
	}
	return out
}

func (m *Manifest) MaskConfig(raw map[string]any) map[string]any {
	secrets := m.SecretKeys()
	out := make(map[string]any, len(raw))
	for k, v := range raw {
		if secrets[k] {
			if s, ok := v.(string); ok && s != "" {
				out[k] = "***"
			} else {
				out[k] = ""
			}
			continue
		}
		out[k] = v
	}
	return out
}

func (m *Manifest) MergeConfigPreservingSecrets(next, prev map[string]any) map[string]any {
	secrets := m.SecretKeys()
	out := make(map[string]any, len(next))
	for k, v := range next {
		if secrets[k] {
			if s, ok := v.(string); ok && (s == "" || s == "***") {
				if oldVal, exists := prev[k]; exists {
					out[k] = oldVal
					continue
				}
			}
		}
		out[k] = v
	}
	for _, f := range m.ConfigSchema {
		if _, exists := out[f.Key]; !exists && f.Default != nil {
			out[f.Key] = f.Default
		}
	}
	return out
}

func (m *Manifest) Validate() error {
	m.ID = strings.TrimSpace(m.ID)
	m.Name = strings.TrimSpace(m.Name)
	m.Version = strings.TrimSpace(m.Version)
	m.APIVersion = strings.TrimSpace(m.APIVersion)
	m.Entry = strings.TrimSpace(m.Entry)

	if !pluginIDRe.MatchString(m.ID) {
		return fmt.Errorf("invalid plugin id %q (expected 2-64 chars matching [a-z0-9._-])", m.ID)
	}
	if m.Name == "" || m.Version == "" {
		return errors.New("plugin name and version are required")
	}
	if m.APIVersion != SupportedAPIVersion {
		return fmt.Errorf("unsupported plugin api_version %q (expected %q)", m.APIVersion, SupportedAPIVersion)
	}
	kind := m.RuntimeKind()
	if kind != "wasm-wasi" && kind != "native" && kind != "python" {
		return fmt.Errorf("unsupported runtime %q (expected wasm-wasi, native, or python>=3.11)", m.Runtime)
	}
	if m.Entry == "" || strings.Contains(m.Entry, "..") || filepath.IsAbs(m.Entry) {
		return fmt.Errorf("invalid plugin entry %q", m.Entry)
	}
	scope := m.EffectiveEnvScope()
	if scope != "shared" && scope != "isolated" && !groupScopeRe.MatchString(scope) {
		return fmt.Errorf("invalid env_scope %q (expected shared, isolated, or group:<name>)", scope)
	}
	for _, perm := range m.Permissions {
		if !validPermsSet[perm] {
			return fmt.Errorf("unknown plugin permission %q", perm)
		}
	}
	for _, pat := range m.URLPatterns {
		if _, err := regexp.Compile(pat); err != nil {
			return fmt.Errorf("invalid url_pattern %q: %w", pat, err)
		}
	}
	return nil
}

func LoadManifestFile(path string) (Manifest, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return Manifest{}, err
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return Manifest{}, fmt.Errorf("parse %s: %w", path, err)
	}
	if err := m.Validate(); err != nil {
		return Manifest{}, fmt.Errorf("validate %s: %w", path, err)
	}
	return m, nil
}
