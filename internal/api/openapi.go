package api

import (
	"encoding/json"
	"net/http"
)

func (s *Server) handleOpenAPISpec(w http.ResponseWriter, r *http.Request) {
	scheme := "http"
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	serverURL := scheme + "://" + r.Host

	spec := map[string]any{
		"openapi": "3.1.0",
		"info": map[string]any{
			"title":       "NyaGallery Headless API",
			"version":     "2.0.0",
			"description": "Self-contained Go single-binary illustration archive & Booru gallery REST API.",
		},
		"servers": []map[string]any{
			{"url": serverURL},
		},
		"components": map[string]any{
			"securitySchemes": map[string]any{
				"bearerAuth": map[string]any{
					"type":        "http",
					"scheme":      "bearer",
					"description": "Personal API token (nya_...) issued from Settings or CLI issue-token.",
				},
				"cookieAuth": map[string]any{
					"type": "apiKey",
					"in":   "cookie",
					"name": sessionCookieName,
				},
			},
		},
		"security": []map[string]any{
			{"bearerAuth": []string{}},
			{"cookieAuth": []string{}},
		},
		"paths": map[string]any{
			"/health":                          map[string]any{"get": map[string]any{"tags": []string{"System"}, "summary": "Liveness check"}},
			"/ready":                           map[string]any{"get": map[string]any{"tags": []string{"System"}, "summary": "Database readiness check"}},
			"/api/v1/site/config":              map[string]any{"get": map[string]any{"tags": []string{"System"}, "summary": "Public site configuration"}},
			"/api/v1/auth/login":               map[string]any{"post": map[string]any{"tags": []string{"Auth"}, "summary": "Sign in with username and password"}},
			"/api/v1/auth/register":            map[string]any{"post": map[string]any{"tags": []string{"Auth"}, "summary": "Register account (open/invite mode)"}},
			"/api/v1/auth/me":                  map[string]any{"get": map[string]any{"tags": []string{"Auth"}, "summary": "Current user profile and permissions"}},
			"/api/v1/auth/profile":             map[string]any{"patch": map[string]any{"tags": []string{"Auth"}, "summary": "Update display name and bio"}},
			"/api/v1/auth/password":            map[string]any{"post": map[string]any{"tags": []string{"Auth"}, "summary": "Change password"}},
			"/api/v1/auth/avatar":              map[string]any{"post": map[string]any{"tags": []string{"Auth"}, "summary": "Upload avatar"}, "delete": map[string]any{"tags": []string{"Auth"}, "summary": "Remove avatar"}},
			"/api/v1/auth/tokens":              map[string]any{"get": map[string]any{"tags": []string{"Auth"}, "summary": "List API tokens"}, "post": map[string]any{"tags": []string{"Auth"}, "summary": "Create API token"}},
			"/api/v1/assets":                   map[string]any{"get": map[string]any{"tags": []string{"Assets"}, "summary": "Search and list assets with Booru syntax"}},
			"/api/v1/assets/upload":            map[string]any{"post": map[string]any{"tags": []string{"Assets"}, "summary": "Multipart file upload"}},
			"/api/v1/assets/upload-url":        map[string]any{"post": map[string]any{"tags": []string{"Assets"}, "summary": "Fetch and ingest public URL"}},
			"/api/v1/assets/bulk":              map[string]any{"post": map[string]any{"tags": []string{"Assets"}, "summary": "Bulk update visibility, rating, tags, delete or restore"}},
			"/api/v1/assets/random":            map[string]any{"get": map[string]any{"tags": []string{"Assets"}, "summary": "Random matching assets"}},
			"/api/v1/assets/sensitive-count":   map[string]any{"get": map[string]any{"tags": []string{"Assets"}, "summary": "Count assets hidden by viewer content filters"}},
			"/api/v1/assets/{key}":             map[string]any{"get": map[string]any{"tags": []string{"Assets"}, "summary": "Get asset metadata"}, "patch": map[string]any{"tags": []string{"Assets"}, "summary": "Update asset metadata/tags"}, "delete": map[string]any{"tags": []string{"Assets"}, "summary": "Soft-delete asset"}},
			"/api/v1/assets/{key}/file":        map[string]any{"get": map[string]any{"tags": []string{"Assets"}, "summary": "Serve original, preview, or thumb media file"}},
			"/api/v1/assets/{key}/siblings":    map[string]any{"get": map[string]any{"tags": []string{"Assets"}, "summary": "List multi-page artwork siblings"}},
			"/api/v1/assets/{key}/purge":       map[string]any{"delete": map[string]any{"tags": []string{"Assets"}, "summary": "Permanently delete asset and disk files (admin)"}},
			"/api/v1/assets/{key}/likes":       map[string]any{"get": map[string]any{"tags": []string{"Social"}, "summary": "Get like count"}, "put": map[string]any{"tags": []string{"Social"}, "summary": "Like asset"}, "delete": map[string]any{"tags": []string{"Social"}, "summary": "Unlike asset"}},
			"/api/v1/assets/{key}/share-links": map[string]any{"get": map[string]any{"tags": []string{"Sharing"}, "summary": "List asset share links"}, "post": map[string]any{"tags": []string{"Sharing"}, "summary": "Create public/password-protected share link"}},
			"/api/v1/assets/{key}/short-links": map[string]any{"get": map[string]any{"tags": []string{"Sharing"}, "summary": "List asset short links"}, "post": map[string]any{"tags": []string{"Sharing"}, "summary": "Create short link (/s/{slug})"}},
			"/api/v1/upload/chunks/init":       map[string]any{"post": map[string]any{"tags": []string{"Upload"}, "summary": "Initialize resumable chunked upload"}},
			"/api/v1/upload/chunks/{id}":       map[string]any{"get": map[string]any{"tags": []string{"Upload"}, "summary": "Query received chunk indices"}},
			"/api/v1/upload/chunks/{id}/{index}": map[string]any{"put": map[string]any{"tags": []string{"Upload"}, "summary": "Upload a single binary chunk"}},
			"/api/v1/upload/chunks/{id}/complete": map[string]any{"post": map[string]any{"tags": []string{"Upload"}, "summary": "Assemble chunks and ingest asset"}},
			"/api/img/random":                  map[string]any{"get": map[string]any{"tags": []string{"DirectImage"}, "summary": "Serve random public safe image directly (supports orientation/tag/variant/format=json)"}},
			"/api/img/{tag}":                   map[string]any{"get": map[string]any{"tags": []string{"DirectImage"}, "summary": "Serve random public safe image matching tag"}},
			"/s/{slug}":                        map[string]any{"get": map[string]any{"tags": []string{"Sharing"}, "summary": "Resolve short link (302 redirect or ?raw=1 file)"}},
			"/api/v1/search/natural":           map[string]any{"get": map[string]any{"tags": []string{"Search"}, "summary": "Parse natural language query into Booru filters"}},
			"/api/v1/timeline":                 map[string]any{"get": map[string]any{"tags": []string{"Timeline"}, "summary": "Grouped timeline view (day/month/year)"}},
			"/api/v1/timeline/views":           map[string]any{"get": map[string]any{"tags": []string{"Timeline"}, "summary": "List saved timeline views"}, "post": map[string]any{"tags": []string{"Timeline"}, "summary": "Save timeline filter view"}},
			"/api/v1/tags":                     map[string]any{"get": map[string]any{"tags": []string{"Tags"}, "summary": "List canonical tag catalog"}, "post": map[string]any{"tags": []string{"Tags"}, "summary": "Create canonical tag"}},
			"/api/v1/tags/suggest":             map[string]any{"get": map[string]any{"tags": []string{"Tags"}, "summary": "Autocomplete tag suggestions"}},
			"/api/v1/tags/stats":               map[string]any{"get": map[string]any{"tags": []string{"Tags"}, "summary": "Tag usage frequency stats"}},
			"/api/v1/tags/export":              map[string]any{"get": map[string]any{"tags": []string{"Tags"}, "summary": "Export tag catalog as CSV or JSON"}},
			"/api/v1/groups":                   map[string]any{"get": map[string]any{"tags": []string{"Groups"}, "summary": "List user share groups"}, "post": map[string]any{"tags": []string{"Groups"}, "summary": "Create share group"}},
			"/api/v1/albums":                   map[string]any{"get": map[string]any{"tags": []string{"Albums"}, "summary": "List accessible shared albums"}, "post": map[string]any{"tags": []string{"Albums"}, "summary": "Create shared album"}},
			"/api/v1/albums/{id}":              map[string]any{"get": map[string]any{"tags": []string{"Albums"}, "summary": "Get album assets, group ACL, and share links"}, "patch": map[string]any{"tags": []string{"Albums"}, "summary": "Update album"}, "delete": map[string]any{"tags": []string{"Albums"}, "summary": "Delete album"}},
			"/api/v1/album-share/{token}":      map[string]any{"get": map[string]any{"tags": []string{"Sharing"}, "summary": "Resolve public/password-protected shared album link"}},
			"/api/v1/import/jobs":              map[string]any{"get": map[string]any{"tags": []string{"Migration"}, "summary": "List batch import jobs (admin)"}, "post": map[string]any{"tags": []string{"Migration"}, "summary": "Create batch import job from local_dir, url_list, or storage_strategy (admin)"}},
			"/api/v1/my/short-links":           map[string]any{"get": map[string]any{"tags": []string{"Sharing"}, "summary": "List current user's short links"}},
			"/api/v1/my/share-links":           map[string]any{"get": map[string]any{"tags": []string{"Sharing"}, "summary": "List current user's asset share links"}},
		},
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(spec)
}
