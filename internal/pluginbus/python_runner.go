package pluginbus

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type RuntimeInfo struct {
	WasmReady            bool     `json:"wasm_ready"`
	NativeReady          bool     `json:"native_ready"`
	UVAvailable          bool     `json:"uv_available"`
	UVPath               string   `json:"uv_path,omitempty"`
	UVVersion            string   `json:"uv_version,omitempty"`
	UVSource             string   `json:"uv_source,omitempty"` // configured | managed | cwd | path
	PythonReady          bool     `json:"python_ready"`
	PythonPath           string   `json:"python_path,omitempty"`
	PythonVersion        string   `json:"python_version,omitempty"`
	PythonHasPip         bool     `json:"python_has_pip"`
	PythonIsConda        bool     `json:"python_is_conda"`
	ConfiguredPythonPath string   `json:"configured_python_path,omitempty"`
	ConfiguredUVPath     string   `json:"configured_uv_path,omitempty"`
	AutoBootstrapUV      bool     `json:"auto_bootstrap_uv"`
	Envs                 []string `json:"python_envs"`
}

type PythonProbeResult struct {
	Valid      bool   `json:"valid"`
	Path       string `json:"path"`
	Version    string `json:"version,omitempty"`
	Executable string `json:"executable,omitempty"`
	HasPip     bool   `json:"has_pip"`
	IsConda    bool   `json:"is_conda"`
	Error      string `json:"error,omitempty"`
}

type UVBootstrapResult struct {
	UVPath      string `json:"uv_path"`
	Version     string `json:"version"`
	Source      string `json:"source"`
	SharedEnvPy string `json:"shared_env_python,omitempty"`
}

type PythonRunner struct {
	RuntimesDir          string
	SDKDir               string
	ConfiguredPythonPath string
	ConfiguredUVPath     string
	AutoBootstrapUV      bool

	mu        sync.Mutex
	syncedEnv map[string]bool
}

func NewPythonRunner(runtimesDir, sdkDir string) *PythonRunner {
	if strings.TrimSpace(runtimesDir) == "" {
		runtimesDir = "./storage/runtimes"
	}
	if strings.TrimSpace(sdkDir) == "" {
		sdkDir = "./sdk/python"
	}
	return &PythonRunner{
		RuntimesDir: runtimesDir,
		SDKDir:      sdkDir,
		syncedEnv:   make(map[string]bool),
	}
}

func uvBinaryName() string {
	if runtime.GOOS == "windows" {
		return "uv.exe"
	}
	return "uv"
}

func (p *PythonRunner) managedUVPath() string {
	return filepath.Join(p.RuntimesDir, "uv", uvBinaryName())
}

func (p *PythonRunner) uvEnv() []string {
	absRT, err := filepath.Abs(p.RuntimesDir)
	if err != nil {
		absRT = p.RuntimesDir
	}
	return append(os.Environ(),
		"UV_CACHE_DIR="+filepath.Join(absRT, "uv", "cache"),
		"UV_PYTHON_INSTALL_DIR="+filepath.Join(absRT, "python", "installs"),
		"UV_LINK_MODE=copy",
	)
}

func isRegularFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// findUVWithSource locates uv in deterministic priority order:
// 1. Explicit configured uv_path
// 2. Managed portable storage/runtimes/uv/uv(.exe)
// 3. Current working directory (./uv(.exe), ./tools/uv(.exe), ./.venv/Scripts|bin/uv(.exe))
// 4. System PATH
func (p *PythonRunner) findUVWithSource() (string, string) {
	exe := uvBinaryName()
	if cfgPath := strings.TrimSpace(p.ConfiguredUVPath); cfgPath != "" && isRegularFile(cfgPath) {
		abs, _ := filepath.Abs(cfgPath)
		if abs != "" {
			return abs, "configured"
		}
		return cfgPath, "configured"
	}

	managed := p.managedUVPath()
	if isRegularFile(managed) {
		abs, _ := filepath.Abs(managed)
		if abs != "" {
			return abs, "managed"
		}
		return managed, "managed"
	}

	cwdCandidates := []string{
		exe,
		filepath.Join("tools", exe),
		filepath.Join("uv", exe),
	}
	if runtime.GOOS == "windows" {
		cwdCandidates = append(cwdCandidates, filepath.Join(".venv", "Scripts", exe))
	} else {
		cwdCandidates = append(cwdCandidates, filepath.Join(".venv", "bin", exe))
	}
	for _, cand := range cwdCandidates {
		if isRegularFile(cand) {
			abs, _ := filepath.Abs(cand)
			if abs != "" {
				return abs, "cwd"
			}
			return cand, "cwd"
		}
	}

	if found, err := exec.LookPath("uv"); err == nil {
		return found, "path"
	}
	return "", ""
}

func (p *PythonRunner) findUV() string {
	path, _ := p.findUVWithSource()
	return path
}

func (p *PythonRunner) findFallbackPython() string {
	if cfgPy := strings.TrimSpace(p.ConfiguredPythonPath); cfgPy != "" && isRegularFile(cfgPy) {
		abs, _ := filepath.Abs(cfgPy)
		if abs != "" {
			return abs
		}
		return cfgPy
	}
	candidates := []string{}
	if runtime.GOOS == "windows" {
		candidates = append(candidates,
			filepath.Join(p.RuntimesDir, "python", "envs", "shared", "Scripts", "python.exe"),
			filepath.Join(".venv", "Scripts", "python.exe"),
		)
	} else {
		candidates = append(candidates,
			filepath.Join(p.RuntimesDir, "python", "envs", "shared", "bin", "python"),
			filepath.Join(".venv", "bin", "python"),
		)
	}
	for _, c := range candidates {
		if isRegularFile(c) {
			if abs, err := filepath.Abs(c); err == nil {
				return abs
			}
			return c
		}
	}
	for _, name := range []string{"python3", "python"} {
		if found, err := exec.LookPath(name); err == nil {
			return found
		}
	}
	return ""
}

// ProbePython executes a fast read-only inspection against any Python interpreter
// (standard Python, virtualenv, or Conda environment) to verify version and pip availability.
func ProbePython(ctx context.Context, pyPath string) PythonProbeResult {
	clean := strings.TrimSpace(pyPath)
	if clean == "" {
		return PythonProbeResult{Valid: false, Error: "python path is required"}
	}
	tctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	code := `import sys, json, importlib.util, os
print(json.dumps({
  "version": ".".join(map(str, sys.version_info[:3])),
  "executable": sys.executable,
  "has_pip": bool(importlib.util.find_spec("pip")),
  "is_conda": os.path.exists(os.path.join(sys.prefix, "conda-meta"))
}))`
	cmd := exec.CommandContext(tctx, clean, "-c", code)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return PythonProbeResult{
			Valid: false,
			Path:  clean,
			Error: fmt.Sprintf("failed running python: %v (%s)", err, strings.TrimSpace(string(out))),
		}
	}
	var parsed struct {
		Version    string `json:"version"`
		Executable string `json:"executable"`
		HasPip     bool   `json:"has_pip"`
		IsConda    bool   `json:"is_conda"`
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	lastLine := strings.TrimSpace(lines[len(lines)-1])
	if uErr := json.Unmarshal([]byte(lastLine), &parsed); uErr != nil {
		return PythonProbeResult{
			Valid: false,
			Path:  clean,
			Error: fmt.Sprintf("invalid python probe output: %s", strings.TrimSpace(string(out))),
		}
	}
	return PythonProbeResult{
		Valid:      true,
		Path:       clean,
		Version:    parsed.Version,
		Executable: parsed.Executable,
		HasPip:     parsed.HasPip,
		IsConda:    parsed.IsConda,
	}
}

func probeUVVersion(ctx context.Context, uvPath string) string {
	tctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(tctx, uvPath, "--version").CombinedOutput()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func uvReleaseAssetName() (string, error) {
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "windows/amd64":
		return "uv-x86_64-pc-windows-msvc.zip", nil
	case "windows/arm64":
		return "uv-aarch64-pc-windows-msvc.zip", nil
	case "linux/amd64":
		return "uv-x86_64-unknown-linux-musl.tar.gz", nil
	case "linux/arm64":
		return "uv-aarch64-unknown-linux-musl.tar.gz", nil
	case "darwin/amd64":
		return "uv-x86_64-apple-darwin.tar.gz", nil
	case "darwin/arm64":
		return "uv-aarch64-apple-darwin.tar.gz", nil
	default:
		return "", fmt.Errorf("unsupported platform for portable uv bootstrap: %s/%s", runtime.GOOS, runtime.GOARCH)
	}
}

// BootstrapUV ensures a portable uv binary is ready in storage/runtimes/uv (or reuses an existing
// local/PATH uv unless forceDownload is true), and optionally prepares the shared Python 3.12 venv.
func (p *PythonRunner) BootstrapUV(ctx context.Context, mirrorBaseURL string, prepareSharedEnv bool, forceDownload bool) (UVBootstrapResult, error) {
	if !forceDownload {
		if existing, src := p.findUVWithSource(); existing != "" {
			res := UVBootstrapResult{
				UVPath:  existing,
				Version: probeUVVersion(ctx, existing),
				Source:  src,
			}
			if prepareSharedEnv {
				py, envErr := p.EnsureSharedEnv(ctx)
				if envErr != nil {
					return res, fmt.Errorf("uv ready (%s) but failed creating shared python env: %w", res.Version, envErr)
				}
				res.SharedEnvPy = py
			}
			return res, nil
		}
	}

	assetName, err := uvReleaseAssetName()
	if err != nil {
		return UVBootstrapResult{}, err
	}
	base := strings.TrimRight(strings.TrimSpace(mirrorBaseURL), "/")
	if base == "" {
		base = "https://github.com/astral-sh/uv/releases/latest/download"
	}
	downloadURL := base + "/" + assetName

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, downloadURL, nil)
	if err != nil {
		return UVBootstrapResult{}, err
	}
	req.Header.Set("User-Agent", "NyaGallery-Runtime-Bootstrapper/2.0")
	client := &http.Client{Timeout: 3 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return UVBootstrapResult{}, fmt.Errorf("download uv from %s: %w", downloadURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return UVBootstrapResult{}, fmt.Errorf("download uv from %s failed: HTTP %d", downloadURL, resp.StatusCode)
	}

	archiveBytes, err := io.ReadAll(io.LimitReader(resp.Body, 128<<20))
	if err != nil {
		return UVBootstrapResult{}, fmt.Errorf("read uv archive: %w", err)
	}

	destDir := filepath.Join(p.RuntimesDir, "uv")
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return UVBootstrapResult{}, err
	}
	targetExe := uvBinaryName()
	var extracted []byte
	if strings.HasSuffix(assetName, ".zip") {
		extracted, err = extractFileFromZip(archiveBytes, targetExe)
	} else {
		extracted, err = extractFileFromTarGz(archiveBytes, targetExe)
	}
	if err != nil {
		return UVBootstrapResult{}, fmt.Errorf("extract %s from %s: %w", targetExe, assetName, err)
	}

	destPath := p.managedUVPath()
	tmpPath := destPath + ".tmp"
	if err := os.WriteFile(tmpPath, extracted, 0o755); err != nil {
		return UVBootstrapResult{}, err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return UVBootstrapResult{}, err
	}
	absDest, err := filepath.Abs(destPath)
	if err != nil {
		absDest = destPath
	}

	ver := probeUVVersion(ctx, absDest)
	if ver == "" {
		return UVBootstrapResult{}, fmt.Errorf("downloaded uv at %s failed --version verification", absDest)
	}

	res := UVBootstrapResult{
		UVPath:  absDest,
		Version: ver,
		Source:  "managed",
	}
	if prepareSharedEnv {
		py, envErr := p.EnsureSharedEnv(ctx)
		if envErr != nil {
			return res, fmt.Errorf("uv installed (%s) but failed creating shared python env: %w", ver, envErr)
		}
		res.SharedEnvPy = py
	}
	return res, nil
}

func extractFileFromZip(data []byte, targetName string) ([]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	for _, f := range zr.File {
		if strings.EqualFold(filepath.Base(f.Name), targetName) && !f.FileInfo().IsDir() {
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			defer rc.Close()
			return io.ReadAll(rc)
		}
	}
	return nil, fmt.Errorf("%s not found in zip archive", targetName)
}

func extractFileFromTarGz(data []byte, targetName string) ([]byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if hdr.Typeflag == tar.TypeReg && strings.EqualFold(filepath.Base(hdr.Name), targetName) {
			return io.ReadAll(tr)
		}
	}
	return nil, fmt.Errorf("%s not found in tar.gz archive", targetName)
}

// EnvDir resolves the isolated environment directory for `shared`, `isolated`, or `group:<name>`.
func (p *PythonRunner) EnvDir(pluginID, envScope string) string {
	scope := strings.TrimSpace(envScope)
	base := filepath.Join(p.RuntimesDir, "python", "envs")
	switch {
	case scope == "" || scope == "shared":
		return filepath.Join(base, "shared")
	case scope == "isolated":
		return filepath.Join(base, "plugin-"+pluginID)
	case strings.HasPrefix(scope, "group:"):
		groupName := strings.TrimPrefix(scope, "group:")
		return filepath.Join(base, "group-"+groupName)
	default:
		return filepath.Join(base, "shared")
	}
}

func venvPythonExe(envDir string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(envDir, "Scripts", "python.exe")
	}
	return filepath.Join(envDir, "bin", "python")
}

// EnsureSharedEnv creates the default managed `shared` Python venv using uv (downloading Python 3.12 if needed).
func (p *PythonRunner) EnsureSharedEnv(ctx context.Context) (string, error) {
	uvPath := p.findUV()
	if uvPath == "" {
		return "", errors.New("uv not found")
	}
	envDir := p.EnvDir("shared", "shared")
	envPy := venvPythonExe(envDir)
	if isRegularFile(envPy) {
		abs, _ := filepath.Abs(envPy)
		if abs != "" {
			return abs, nil
		}
		return envPy, nil
	}
	if err := os.MkdirAll(filepath.Dir(envDir), 0o755); err != nil {
		return "", err
	}
	var cmd *exec.Cmd
	if cfgPy := strings.TrimSpace(p.ConfiguredPythonPath); cfgPy != "" && isRegularFile(cfgPy) {
		cmd = exec.CommandContext(ctx, uvPath, "venv", "--python", cfgPy, envDir)
	} else {
		cmd = exec.CommandContext(ctx, uvPath, "venv", "--python-preference", "only-managed", "--python", "3.12", envDir)
	}
	cmd.Env = p.uvEnv()
	if out, err := cmd.CombinedOutput(); err != nil {
		// Fallback to letting uv pick any compatible 3.12+ interpreter (e.g. offline environment).
		cmd2 := exec.CommandContext(ctx, uvPath, "venv", "--python", "3.12", envDir)
		cmd2.Env = p.uvEnv()
		if out2, err2 := cmd2.CombinedOutput(); err2 != nil {
			return "", fmt.Errorf("uv venv failed: %w (%s / %s)", err2, strings.TrimSpace(string(out)), strings.TrimSpace(string(out2)))
		}
	}
	abs, _ := filepath.Abs(envPy)
	if abs != "" {
		return abs, nil
	}
	return envPy, nil
}

func (p *PythonRunner) Status() RuntimeInfo {
	uvPath, uvSrc := p.findUVWithSource()
	pyPath := ""
	if cfgPy := strings.TrimSpace(p.ConfiguredPythonPath); cfgPy != "" && isRegularFile(cfgPy) {
		if abs, err := filepath.Abs(cfgPy); err == nil {
			pyPath = abs
		} else {
			pyPath = cfgPy
		}
	} else if sharedPy := venvPythonExe(p.EnvDir("shared", "shared")); isRegularFile(sharedPy) {
		if abs, err := filepath.Abs(sharedPy); err == nil {
			pyPath = abs
		} else {
			pyPath = sharedPy
		}
	} else {
		pyPath = p.findFallbackPython()
	}
	envs := []string{}
	envsRoot := filepath.Join(p.RuntimesDir, "python", "envs")
	if entries, err := os.ReadDir(envsRoot); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				envs = append(envs, e.Name())
			}
		}
	}

	info := RuntimeInfo{
		WasmReady:            true,
		NativeReady:          true,
		UVAvailable:          uvPath != "",
		UVPath:               uvPath,
		UVSource:             uvSrc,
		PythonReady:          uvPath != "" || pyPath != "",
		PythonPath:           pyPath,
		ConfiguredPythonPath: p.ConfiguredPythonPath,
		ConfiguredUVPath:     p.ConfiguredUVPath,
		AutoBootstrapUV:      p.AutoBootstrapUV,
		Envs:                 envs,
	}
	ctx := context.Background()
	if uvPath != "" {
		info.UVVersion = probeUVVersion(ctx, uvPath)
	}
	if pyPath != "" {
		pr := ProbePython(ctx, pyPath)
		if pr.Valid {
			info.PythonVersion = pr.Version
			info.PythonHasPip = pr.HasPip
			info.PythonIsConda = pr.IsConda
		}
	}
	return info
}

func (p *PythonRunner) ensurePythonForPlugin(ctx context.Context, plugin *LoadedPlugin) (string, error) {
	scope := plugin.Manifest.EffectiveEnvScope()
	envDir := p.EnvDir(plugin.Manifest.ID, scope)
	envPy := venvPythonExe(envDir)

	uvPath := p.findUV()
	if uvPath == "" && p.AutoBootstrapUV && strings.TrimSpace(p.ConfiguredPythonPath) == "" {
		if res, err := p.BootstrapUV(ctx, "", false, false); err == nil {
			uvPath = res.UVPath
		}
	}

	// Route A: uv available (works cleanly both standalone with managed Python 3.12 AND over a configured Python/Conda exe)
	if uvPath != "" {
		p.mu.Lock()
		alreadySynced := p.syncedEnv[envDir+":"+plugin.Manifest.ID]
		p.mu.Unlock()

		if !isRegularFile(envPy) {
			if err := os.MkdirAll(filepath.Dir(envDir), 0o755); err != nil {
				return "", err
			}
			var cmd *exec.Cmd
			if cfgPy := strings.TrimSpace(p.ConfiguredPythonPath); cfgPy != "" && isRegularFile(cfgPy) {
				cmd = exec.CommandContext(ctx, uvPath, "venv", "--python", cfgPy, envDir)
			} else {
				cmd = exec.CommandContext(ctx, uvPath, "venv", "--python-preference", "only-managed", "--python", "3.12", envDir)
			}
			cmd.Env = p.uvEnv()
			if out, err := cmd.CombinedOutput(); err != nil {
				cmd2 := exec.CommandContext(ctx, uvPath, "venv", envDir)
				cmd2.Env = p.uvEnv()
				if out2, err2 := cmd2.CombinedOutput(); err2 != nil {
					return "", fmt.Errorf("uv venv failed: %w (%s / %s)", err2, string(out), string(out2))
				}
			}
		}
		if !alreadySynced && len(plugin.Manifest.Dependencies) > 0 {
			args := append([]string{"pip", "install", "--python", envPy}, plugin.Manifest.Dependencies...)
			cmd := exec.CommandContext(ctx, uvPath, args...)
			cmd.Env = p.uvEnv()
			if out, err := cmd.CombinedOutput(); err != nil {
				return "", fmt.Errorf("uv pip install for %s failed: %w (%s)", plugin.Manifest.ID, err, string(out))
			}
			p.mu.Lock()
			p.syncedEnv[envDir+":"+plugin.Manifest.ID] = true
			p.mu.Unlock()
		}
		if isRegularFile(envPy) {
			abs, _ := filepath.Abs(envPy)
			return abs, nil
		}
	}

	// Route B: Explicit Python / Conda interpreter (or fallback system Python) without uv
	if fallback := p.findFallbackPython(); fallback != "" {
		p.mu.Lock()
		alreadySynced := p.syncedEnv["py:"+fallback+":"+plugin.Manifest.ID]
		p.mu.Unlock()

		// For configured Conda / custom Python environments, install dependencies directly via pip if needed,
		// or reuse the interpreter cleanly when dependencies are already satisfied.
		if !alreadySynced && len(plugin.Manifest.Dependencies) > 0 {
			probe := ProbePython(ctx, fallback)
			if probe.Valid && probe.HasPip {
				args := append([]string{"-m", "pip", "install", "--disable-pip-version-check", "--quiet"}, plugin.Manifest.Dependencies...)
				cmd := exec.CommandContext(ctx, fallback, args...)
				if out, err := cmd.CombinedOutput(); err != nil {
					return "", fmt.Errorf("pip install via %s failed: %w (%s)", fallback, err, strings.TrimSpace(string(out)))
				}
			} else if probe.Valid && !probe.HasPip {
				// Try bootstrapping pip via stdlib ensurepip; if unavailable, still allow running if deps are pre-installed.
				_ = exec.CommandContext(ctx, fallback, "-m", "ensurepip", "--upgrade").Run()
			}
			p.mu.Lock()
			p.syncedEnv["py:"+fallback+":"+plugin.Manifest.ID] = true
			p.mu.Unlock()
		}
		return fallback, nil
	}
	return "", errors.New("no Python runtime found: install portable uv from Admin -> Plugins (or OOBE setup), or set plugins.python_path in config.yaml")
}

func (p *PythonRunner) Invoke(ctx context.Context, plugin *LoadedPlugin, req InvokeRequest, timeout time.Duration) (InvokeResponse, error) {
	if timeout <= 0 {
		timeout = 90 * time.Second
	}
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	pyExe, err := p.ensurePythonForPlugin(tctx, plugin)
	if err != nil {
		return InvokeResponse{}, err
	}

	absSDK, err := filepath.Abs(p.SDKDir)
	if err != nil {
		return InvokeResponse{}, err
	}
	runnerScript := filepath.Join(absSDK, "nyagallery_sdk", "runner.py")
	if _, err := os.Stat(runnerScript); err != nil {
		return InvokeResponse{}, fmt.Errorf("python sdk runner not found at %s", runnerScript)
	}
	absPluginDir, err := filepath.Abs(plugin.Dir)
	if err != nil {
		return InvokeResponse{}, err
	}
	entryPath := filepath.Join(absPluginDir, filepath.FromSlash(plugin.Manifest.Entry))

	reqBytes, err := json.Marshal(req)
	if err != nil {
		return InvokeResponse{}, err
	}

	cmd := exec.CommandContext(tctx, pyExe, runnerScript, entryPath)
	cmd.Dir = absPluginDir
	cmd.Stdin = bytes.NewReader(reqBytes)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	pyPathVal := absSDK + string(os.PathListSeparator) + absPluginDir
	if existing := os.Getenv("PYTHONPATH"); existing != "" {
		pyPathVal += string(os.PathListSeparator) + existing
	}
	cmd.Env = append(os.Environ(),
		"PYTHONPATH="+pyPathVal,
		"PYTHONUTF8=1",
		"PYTHONIOENCODING=utf-8",
		"NYAGALLERY_PLUGIN_ID="+plugin.Manifest.ID,
		"NYAGALLERY_PLUGIN_TOKEN="+req.Token,
		"NYAGALLERY_API_BASE="+req.APIBase,
	)

	err = cmd.Run()
	if err != nil && stdout.Len() == 0 {
		return InvokeResponse{}, fmt.Errorf("python plugin %s failed: %w (%s)", plugin.Manifest.ID, err, strings.TrimSpace(stderr.String()))
	}
	// Parse last non-empty JSON line in case plugin printed stray stdout debug lines
	outStr := strings.TrimSpace(stdout.String())
	if idx := strings.LastIndex(outStr, "\n"); idx >= 0 {
		candidate := strings.TrimSpace(outStr[idx+1:])
		if strings.HasPrefix(candidate, "{") {
			outStr = candidate
		}
	}
	var resp InvokeResponse
	if decErr := json.Unmarshal([]byte(outStr), &resp); decErr != nil {
		return InvokeResponse{}, fmt.Errorf("decode python response from %s: %w (stdout=%q stderr=%q)", plugin.Manifest.ID, decErr, outStr, strings.TrimSpace(stderr.String()))
	}
	return resp, nil
}
