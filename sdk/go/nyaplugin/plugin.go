package nyaplugin

import (
	"encoding/json"
	"io"
	"os"
)

type Request struct {
	Action     string         `json:"action"`
	PluginID   string         `json:"plugin_id"`
	Capability string         `json:"capability,omitempty"`
	Event      string         `json:"event,omitempty"`
	Payload    map[string]any `json:"payload,omitempty"`
	Config     map[string]any `json:"config,omitempty"`
}

type Response struct {
	OK     bool     `json:"ok"`
	Error  string   `json:"error,omitempty"`
	Result any      `json:"result,omitempty"`
	Logs   []string `json:"logs,omitempty"`
}

// Serve runs a WASI/Native plugin handler reading one JSON Request from stdin
// and writing one JSON Response to stdout.
func Serve(handler func(req Request) (any, error)) {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		writeResp(Response{OK: false, Error: err.Error()})
		return
	}
	var req Request
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &req); err != nil {
			writeResp(Response{OK: false, Error: "invalid request json: " + err.Error()})
			return
		}
	}
	if req.Action == "health" {
		writeResp(Response{OK: true, Result: map[string]string{"status": "ok"}})
		return
	}
	result, err := handler(req)
	if err != nil {
		writeResp(Response{OK: false, Error: err.Error()})
		return
	}
	writeResp(Response{OK: true, Result: result})
}

func writeResp(resp Response) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(resp)
}
