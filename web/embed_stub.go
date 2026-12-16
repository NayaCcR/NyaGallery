//go:build !embed_web

package webassets

import "io/fs"

// EmbeddedFS returns nil unless built with -tags embed_web.
func EmbeddedFS() fs.FS {
	return nil
}
