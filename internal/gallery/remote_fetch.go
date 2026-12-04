package gallery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strings"
	"time"
)

type RemoteImage struct {
	Content     []byte
	ContentType string
	Filename    string
}

var cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

func isPublicIP(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() ||
		addr.IsInterfaceLocalMulticast() {
		return false
	}
	if addr.Is4() && cgnatPrefix.Contains(addr) {
		return false
	}
	return addr.IsGlobalUnicast()
}

// FetchRemoteImage downloads a single image with strict SSRF protection:
// - only http/https without userinfo
// - DNS resolved once and verified publicly routable
// - socket pinned to validated IP, no proxies, no redirects
// - bounded size and image/* Content-Type enforcement
func FetchRemoteImage(ctx context.Context, rawURL string, maxBytes int64) (RemoteImage, error) {
	if maxBytes <= 0 {
		maxBytes = 64 << 20
	}
	clean := strings.TrimSpace(rawURL)
	for _, r := range clean {
		if r < 32 || r == 127 {
			return RemoteImage{}, errors.New("invalid control character in URL")
		}
	}
	u, err := url.Parse(clean)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return RemoteImage{}, errors.New("URL must be an absolute http(s) URL without credentials")
	}

	host := u.Hostname()
	port := u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}

	tctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	ips, err := net.DefaultResolver.LookupIP(tctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return RemoteImage{}, errors.New("remote host could not be resolved")
	}
	var pinned net.IP
	for _, ip := range ips {
		if !isPublicIP(ip) {
			return RemoteImage{}, errors.New("remote host resolves to a non-public IP address")
		}
		if pinned == nil {
			pinned = ip
		}
	}

	dialer := &net.Dialer{Timeout: 10 * time.Second}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(dctx context.Context, network, _ string) (net.Conn, error) {
			return dialer.DialContext(dctx, network, net.JoinHostPort(pinned.String(), port))
		},
		TLSHandshakeTimeout: 10 * time.Second,
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   30 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return errors.New("redirects are disabled for remote image upload")
		},
	}

	req, err := http.NewRequestWithContext(tctx, http.MethodGet, clean, nil)
	if err != nil {
		return RemoteImage{}, err
	}
	req.Header.Set("User-Agent", "NyaGallery/2.0")
	req.Header.Set("Accept", "image/*, video/mp4, video/webm, video/quicktime")

	resp, err := client.Do(req)
	if err != nil {
		return RemoteImage{}, fmt.Errorf("fetch remote image: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return RemoteImage{}, fmt.Errorf("remote server returned HTTP %d", resp.StatusCode)
	}
	ct := strings.ToLower(strings.TrimSpace(strings.SplitN(resp.Header.Get("Content-Type"), ";", 2)[0]))
	if !strings.HasPrefix(ct, "image/") && ct != "video/mp4" && ct != "video/webm" && ct != "video/quicktime" {
		return RemoteImage{}, fmt.Errorf("remote resource is not a supported image or video (%s)", ct)
	}
	if resp.ContentLength > maxBytes {
		return RemoteImage{}, errors.New("remote image exceeds maximum upload size")
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return RemoteImage{}, err
	}
	if int64(len(data)) > maxBytes {
		return RemoteImage{}, errors.New("remote image exceeds maximum upload size")
	}
	filename := path.Base(u.Path)
	if filename == "" || filename == "/" || filename == "." {
		filename = "remote-image"
	}
	if unesc, err := url.PathUnescape(filename); err == nil && unesc != "" {
		filename = unesc
	}
	if path.Ext(filename) == "" {
		switch ct {
		case "video/mp4":
			filename += ".mp4"
		case "video/webm":
			filename += ".webm"
		case "video/quicktime":
			filename += ".mov"
		default:
			sub := strings.SplitN(strings.TrimPrefix(ct, "image/"), "+", 2)[0]
			if sub == "jpeg" {
				sub = "jpg"
			}
			if sub != "" {
				filename += "." + sub
			}
		}
	}
	return RemoteImage{Content: data, ContentType: ct, Filename: filename}, nil
}
