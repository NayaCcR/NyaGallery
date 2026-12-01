package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/archive"
)

// Lister is an optional capability implemented by storage backends that can enumerate object keys.
type Lister interface {
	List(ctx context.Context, prefix string, limit int) ([]string, error)
}

func (m *Manager) ListObjects(ctx context.Context, strategyName, prefix string, limit int) ([]string, error) {
	b, err := m.Backend(strategyName)
	if err != nil {
		return nil, err
	}
	lister, ok := b.(Lister)
	if !ok {
		return nil, fmt.Errorf("storage strategy %q (%s) does not support listing objects", strategyName, b.Type())
	}
	return lister.List(ctx, prefix, limit)
}

// LocalBackend.List walks files under root/prefix returning relative slash keys.
func (b *LocalBackend) List(ctx context.Context, prefix string, limit int) ([]string, error) {
	if limit <= 0 || limit > 10000 {
		limit = 2000
	}
	baseDir := b.root
	if clean := strings.Trim(strings.TrimSpace(prefix), "/"); clean != "" {
		joined, err := archive.SafeJoinUnder(b.root, clean)
		if err != nil {
			return nil, err
		}
		baseDir = joined
	}
	out := []string{}
	err := filepath.WalkDir(baseDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if os.IsNotExist(walkErr) {
				return nil
			}
			return walkErr
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if d.IsDir() {
			if strings.HasPrefix(d.Name(), ".") && p != baseDir {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") {
			return nil
		}
		rel, err := filepath.Rel(b.root, p)
		if err != nil {
			return nil
		}
		out = append(out, filepath.ToSlash(rel))
		if len(out) >= limit {
			return fs.SkipAll
		}
		return nil
	})
	sort.Strings(out)
	return out, err
}

// WebDAVBackend.List enumerates files via PROPFIND Depth: 1 recursively.
func (b *WebDAVBackend) List(ctx context.Context, prefix string, limit int) ([]string, error) {
	if limit <= 0 || limit > 10000 {
		limit = 2000
	}
	type davResp struct {
		Href string `xml:"href"`
	}
	type multiStatus struct {
		Responses []davResp `xml:"response"`
	}

	epURL, err := url.Parse(b.endpoint)
	if err != nil {
		return nil, err
	}
	epBasePath := strings.TrimRight(epURL.Path, "/")
	prefixClean := strings.Trim(joinObjectKey(b.prefix, prefix), "/")

	queue := []string{prefixClean}
	visited := map[string]bool{}
	out := []string{}

	for len(queue) > 0 && len(out) < limit {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		cur := queue[0]
		queue = queue[1:]
		if visited[cur] {
			continue
		}
		visited[cur] = true

		targetURL := b.endpoint + "/"
		if cur != "" {
			segs := strings.Split(cur, "/")
			for i, s := range segs {
				segs[i] = url.PathEscape(s)
			}
			targetURL = b.endpoint + "/" + strings.Join(segs, "/") + "/"
		}
		req, err := http.NewRequestWithContext(ctx, "PROPFIND", targetURL, bytes.NewBufferString(`<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`))
		if err != nil {
			return out, err
		}
		b.applyAuth(req)
		req.Header.Set("Depth", "1")
		req.Header.Set("Content-Type", "application/xml")
		resp, err := b.client.Do(req)
		if err != nil {
			return out, err
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return out, fmt.Errorf("webdav propfind failed: HTTP %d", resp.StatusCode)
		}

		var ms multiStatus
		if err := xml.Unmarshal(raw, &ms); err != nil {
			return out, err
		}
		for _, item := range ms.Responses {
			href := strings.TrimSpace(item.Href)
			if href == "" {
				continue
			}
			if u, pErr := url.Parse(href); pErr == nil && u.Path != "" {
				href = u.Path
			}
			unescaped, _ := url.PathUnescape(href)
			isDir := strings.HasSuffix(unescaped, "/")
			rel := strings.TrimPrefix(strings.TrimRight(unescaped, "/"), epBasePath)
			rel = strings.Trim(rel, "/")
			if rel == cur || rel == "" {
				continue
			}
			if isDir {
				if !visited[rel] && len(queue) < 256 {
					queue = append(queue, rel)
				}
				continue
			}
			// Strip backend prefix so Get(key) resolves cleanly.
			key := rel
			if bp := strings.Trim(b.prefix, "/"); bp != "" {
				key = strings.TrimPrefix(rel, bp+"/")
			}
			out = append(out, key)
			if len(out) >= limit {
				break
			}
		}
	}
	sort.Strings(out)
	return out, nil
}

// S3Backend.List enumerates keys using AWS SigV4 signed ListObjectsV2.
func (b *S3Backend) List(ctx context.Context, prefix string, limit int) ([]string, error) {
	if limit <= 0 || limit > 10000 {
		limit = 2000
	}
	type s3Content struct {
		Key string `xml:"Key"`
	}
	type listResult struct {
		Contents              []s3Content `xml:"Contents"`
		IsTruncated           bool        `xml:"IsTruncated"`
		NextContinuationToken string      `xml:"NextContinuationToken"`
	}

	u, err := url.Parse(b.endpoint)
	if err != nil {
		return nil, err
	}
	fullPrefix := strings.TrimLeft(joinObjectKey(b.prefix, prefix), "/")
	backendPrefix := strings.Trim(b.prefix, "/")

	out := []string{}
	contToken := ""

	for len(out) < limit {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		qParams := map[string]string{
			"list-type": "2",
			"max-keys":  "1000",
		}
		if fullPrefix != "" {
			qParams["prefix"] = fullPrefix
		}
		if contToken != "" {
			qParams["continuation-token"] = contToken
		}
		qKeys := make([]string, 0, len(qParams))
		for k := range qParams {
			qKeys = append(qKeys, k)
		}
		sort.Strings(qKeys)
		var canonicalQueryParts []string
		for _, k := range qKeys {
			canonicalQueryParts = append(canonicalQueryParts, awsURIEncode(k)+"="+awsURIEncode(qParams[k]))
		}
		canonicalQuery := strings.Join(canonicalQueryParts, "&")

		host := u.Host
		canonicalURI := "/"
		if b.pathStyle {
			canonicalURI = "/" + url.PathEscape(b.bucket)
		} else {
			host = b.bucket + "." + u.Host
		}
		fullURL := u.Scheme + "://" + host + canonicalURI + "?" + canonicalQuery

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, fullURL, bytes.NewReader(nil))
		if err != nil {
			return out, err
		}
		now := time.Now().UTC()
		amzDate := now.Format("20060102T150405Z")
		dateStamp := now.Format("20060102")
		emptySum := sha256.Sum256(nil)
		payloadHash := hex.EncodeToString(emptySum[:])

		req.Header.Set("x-amz-date", amzDate)
		req.Header.Set("x-amz-content-sha256", payloadHash)

		canonicalHeaders := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n", host, payloadHash, amzDate)
		signedHeaders := "host;x-amz-content-sha256;x-amz-date"
		canonicalReq := strings.Join([]string{
			http.MethodGet,
			canonicalURI,
			canonicalQuery,
			canonicalHeaders,
			signedHeaders,
			payloadHash,
		}, "\n")
		crSum := sha256.Sum256([]byte(canonicalReq))
		scope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, b.region)
		stringToSign := strings.Join([]string{
			"AWS4-HMAC-SHA256",
			amzDate,
			scope,
			hex.EncodeToString(crSum[:]),
		}, "\n")
		kDate := hmacSHA256([]byte("AWS4"+b.secretKey), []byte(dateStamp))
		kRegion := hmacSHA256(kDate, []byte(b.region))
		kService := hmacSHA256(kRegion, []byte("s3"))
		kSigning := hmacSHA256(kService, []byte("aws4_request"))
		signature := hex.EncodeToString(hmacSHA256(kSigning, []byte(stringToSign)))
		req.Header.Set("Authorization", fmt.Sprintf(
			"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
			b.accessKey, scope, signedHeaders, signature,
		))

		resp, err := b.client.Do(req)
		if err != nil {
			return out, err
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return out, fmt.Errorf("s3 list failed: HTTP %d", resp.StatusCode)
		}
		var res listResult
		if err := xml.Unmarshal(raw, &res); err != nil {
			return out, err
		}
		for _, c := range res.Contents {
			k := strings.TrimLeft(c.Key, "/")
			if k == "" || strings.HasSuffix(k, "/") {
				continue
			}
			if backendPrefix != "" {
				k = strings.TrimPrefix(k, backendPrefix+"/")
			}
			out = append(out, k)
			if len(out) >= limit {
				break
			}
		}
		if !res.IsTruncated || res.NextContinuationToken == "" {
			break
		}
		contToken = res.NextContinuationToken
	}
	return out, nil
}
