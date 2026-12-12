package api

import (
	"bytes"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

func spaHandler(root string, embedFS fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "endpoint not found")
			return
		}

		if root != "" && !strings.EqualFold(root, "embed") {
			if absRoot, err := filepath.Abs(root); err == nil {
				index := filepath.Join(absRoot, "index.html")
				if indexInfo, statErr := os.Stat(index); statErr == nil && !indexInfo.IsDir() {
					relPath := strings.TrimPrefix(filepath.Clean(filepath.FromSlash(r.URL.Path)), string(filepath.Separator))
					if relPath != "" && relPath != "." {
						candidate := filepath.Join(absRoot, relPath)
						if rel, relErr := filepath.Rel(absRoot, candidate); relErr == nil &&
							rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
							if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
								if strings.HasPrefix(r.URL.Path, "/assets/") {
									w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
								}
								http.ServeFile(w, r, candidate)
								return
							}
						}
					}
					if file, openErr := os.Open(index); openErr == nil {
						defer file.Close()
						w.Header().Set("Cache-Control", "no-cache")
						http.ServeContent(w, r, "index.html", indexInfo.ModTime(), file)
						return
					}
				}
			}
		}

		if embedFS != nil && serveEmbeddedSPA(w, r, embedFS) {
			return
		}

		writeError(w, http.StatusNotFound, "frontend is not built")
	})
}

func serveEmbeddedSPA(w http.ResponseWriter, r *http.Request, fsys fs.FS) bool {
	rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if rel != "" && rel != "." {
		if info, err := fs.Stat(fsys, rel); err == nil && !info.IsDir() {
			if strings.HasPrefix(r.URL.Path, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			return serveFSFile(w, r, fsys, rel, info.ModTime())
		}
	}
	info, err := fs.Stat(fsys, "index.html")
	if err != nil || info.IsDir() {
		return false
	}
	w.Header().Set("Cache-Control", "no-cache")
	return serveFSFile(w, r, fsys, "index.html", info.ModTime())
}

func serveFSFile(w http.ResponseWriter, r *http.Request, fsys fs.FS, name string, modTime time.Time) bool {
	f, err := fsys.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, path.Base(name), modTime, rs)
		return true
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return false
	}
	http.ServeContent(w, r, path.Base(name), modTime, bytes.NewReader(data))
	return true
}
