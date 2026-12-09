package pluginbus

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type NativeRunner struct{}

func NewNativeRunner() *NativeRunner {
	return &NativeRunner{}
}

func (n *NativeRunner) Invoke(ctx context.Context, plugin *LoadedPlugin, req InvokeRequest, timeout time.Duration) (InvokeResponse, error) {
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	absDir, err := filepath.Abs(plugin.Dir)
	if err != nil {
		return InvokeResponse{}, err
	}
	entry := filepath.Join(absDir, filepath.FromSlash(plugin.Manifest.Entry))
	if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(entry), ".exe") {
		if _, err := os.Stat(entry + ".exe"); err == nil {
			entry += ".exe"
		}
	}
	rel, err := filepath.Rel(absDir, entry)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return InvokeResponse{}, errors.New("native plugin entry escapes plugin directory")
	}
	if info, err := os.Stat(entry); err != nil || info.IsDir() {
		return InvokeResponse{}, fmt.Errorf("native plugin binary not found: %s", entry)
	}

	reqBytes, err := json.Marshal(req)
	if err != nil {
		return InvokeResponse{}, err
	}
	cmd := exec.CommandContext(tctx, entry)
	cmd.Dir = absDir
	cmd.Stdin = bytes.NewReader(reqBytes)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	cmd.Env = append(os.Environ(),
		"NYAGALLERY_PLUGIN_ID="+plugin.Manifest.ID,
		"NYAGALLERY_PLUGIN_TOKEN="+req.Token,
		"NYAGALLERY_API_BASE="+req.APIBase,
	)

	err = cmd.Run()
	if err != nil && stdout.Len() == 0 {
		return InvokeResponse{}, fmt.Errorf("native plugin %s failed: %w (%s)", plugin.Manifest.ID, err, strings.TrimSpace(stderr.String()))
	}
	var resp InvokeResponse
	if decErr := json.Unmarshal(bytes.TrimSpace(stdout.Bytes()), &resp); decErr != nil {
		return InvokeResponse{}, fmt.Errorf("decode native response from %s: %w (stderr=%s)", plugin.Manifest.ID, decErr, strings.TrimSpace(stderr.String()))
	}
	return resp, nil
}
