//go:build embed_web

package webassets

import (
	"embed"
	"io/fs"
)

//go:embed all:out
var distFS embed.FS

// EmbeddedFS returns the embedded SPA build output rooted at web/out.
func EmbeddedFS() fs.FS {
	sub, err := fs.Sub(distFS, "out")
	if err != nil {
		return nil
	}
	return sub
}
