package storage

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// ==================== S3 / Cloudflare R2 / MinIO / B2 (AWS SigV4) ====================

type S3Backend struct {
	name      string
	endpoint  string
	region    string
	bucket    string
	prefix    string
	accessKey string
	secretKey string
	pathStyle bool
	client    *http.Client
}

func NewS3Backend(cfg StrategyConfig) (*S3Backend, error) {
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if ep == "" || strings.TrimSpace(cfg.Bucket) == "" {
		return nil, errors.New("s3 endpoint and bucket are required")
	}
	if cfg.AccessKeyID == "" || cfg.AccessKeySecret == "" {
		return nil, errors.New("s3 access_key_id and access_key_secret are required")
	}
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "auto"
	}
	return &S3Backend{
		name:      normalizeStrategyName(cfg.Name),
		endpoint:  ep,
		region:    region,
		bucket:    strings.TrimSpace(cfg.Bucket),
		prefix:    cfg.Prefix,
		accessKey: cfg.AccessKeyID,
		secretKey: cfg.AccessKeySecret,
		pathStyle: cfg.PathStyle || strings.Contains(ep, "127.0.0.1") || strings.Contains(ep, "localhost") || strings.Contains(ep, "r2.cloudflarestorage.com"),
		client:    &http.Client{Timeout: time.Duration(cfg.TimeoutSeconds) * time.Second},
	}, nil
}

func (b *S3Backend) Name() string   { return b.name }
func (b *S3Backend) Type() string   { return "s3" }
func (b *S3Backend) IsRemote() bool { return true }

func (b *S3Backend) buildURL(key string) (string, string, error) {
	u, err := url.Parse(b.endpoint)
	if err != nil {
		return "", "", err
	}
	objKey := joinObjectKey(b.prefix, key)
	encodedKey := encodeS3Path(objKey)
	if b.pathStyle {
		canonicalURI := "/" + url.PathEscape(b.bucket) + "/" + encodedKey
		return u.Scheme + "://" + u.Host + canonicalURI, canonicalURI, nil
	}
	host := b.bucket + "." + u.Host
	canonicalURI := "/" + encodedKey
	return u.Scheme + "://" + host + canonicalURI, canonicalURI, nil
}

func encodeS3Path(p string) string {
	parts := strings.Split(strings.TrimPrefix(p, "/"), "/")
	for i, seg := range parts {
		parts[i] = awsURIEncode(seg)
	}
	return strings.Join(parts, "/")
}

func awsURIEncode(s string) string {
	var buf strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			buf.WriteByte(c)
		} else {
			fmt.Fprintf(&buf, "%%%02X", c)
		}
	}
	return buf.String()
}

func hmacSHA256(key, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	_, _ = h.Write(data)
	return h.Sum(nil)
}

func (b *S3Backend) doSigned(ctx context.Context, method, key string, body []byte, contentType string) (*http.Response, error) {
	fullURL, canonicalURI, err := b.buildURL(key)
	if err != nil {
		return nil, err
	}
	var bodyReader *bytes.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	} else {
		bodyReader = bytes.NewReader(nil)
	}
	req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	payloadSum := sha256.Sum256(body)
	payloadHash := hex.EncodeToString(payloadSum[:])

	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}

	headersMap := map[string]string{
		"host":                 req.URL.Host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	if contentType != "" {
		headersMap["content-type"] = contentType
	}
	keys := make([]string, 0, len(headersMap))
	for k := range headersMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var canonicalHeaders strings.Builder
	for _, k := range keys {
		canonicalHeaders.WriteString(k + ":" + strings.TrimSpace(headersMap[k]) + "\n")
	}
	signedHeaders := strings.Join(keys, ";")

	canonicalReq := strings.Join([]string{
		method,
		canonicalURI,
		"",
		canonicalHeaders.String(),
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
	return b.client.Do(req)
}

func (b *S3Backend) Put(ctx context.Context, key string, data []byte, contentType string) error {
	resp, err := b.doSigned(ctx, http.MethodPut, key, data, contentType)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("s3 put failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func (b *S3Backend) Get(ctx context.Context, key string) ([]byte, error) {
	resp, err := b.doSigned(ctx, http.MethodGet, key, nil, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("s3 get failed: HTTP %d", resp.StatusCode)
	}
	return readAllBounded(resp.Body, 256<<20)
}

func (b *S3Backend) Exists(ctx context.Context, key string) (bool, error) {
	resp, err := b.doSigned(ctx, http.MethodHead, key, nil, "")
	if err != nil {
		return false, err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, nil
	}
	return resp.StatusCode >= 200 && resp.StatusCode < 300, nil
}

func (b *S3Backend) Delete(ctx context.Context, key string) error {
	resp, err := b.doSigned(ctx, http.MethodDelete, key, nil, "")
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("s3 delete failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

// ==================== Alibaba Cloud OSS (OSS V1 HMAC-SHA1) ====================

type OSSBackend struct {
	name      string
	endpoint  string
	bucket    string
	prefix    string
	accessKey string
	secretKey string
	client    *http.Client
}

func NewOSSBackend(cfg StrategyConfig) (*OSSBackend, error) {
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if ep == "" || strings.TrimSpace(cfg.Bucket) == "" || cfg.AccessKeyID == "" || cfg.AccessKeySecret == "" {
		return nil, errors.New("oss requires endpoint, bucket, access_key_id, and access_key_secret")
	}
	return &OSSBackend{
		name:      normalizeStrategyName(cfg.Name),
		endpoint:  ep,
		bucket:    strings.TrimSpace(cfg.Bucket),
		prefix:    cfg.Prefix,
		accessKey: cfg.AccessKeyID,
		secretKey: cfg.AccessKeySecret,
		client:    &http.Client{Timeout: time.Duration(cfg.TimeoutSeconds) * time.Second},
	}, nil
}

func (b *OSSBackend) Name() string   { return b.name }
func (b *OSSBackend) Type() string   { return "oss" }
func (b *OSSBackend) IsRemote() bool { return true }

func (b *OSSBackend) doOSS(ctx context.Context, method, key string, body []byte, contentType string) (*http.Response, error) {
	u, err := url.Parse(b.endpoint)
	if err != nil {
		return nil, err
	}
	objKey := joinObjectKey(b.prefix, key)
	host := u.Host
	if !strings.HasPrefix(host, b.bucket+".") {
		host = b.bucket + "." + host
	}
	fullURL := fmt.Sprintf("%s://%s/%s", u.Scheme, host, encodeS3Path(objKey))
	req, err := http.NewRequestWithContext(ctx, method, fullURL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	dateStr := time.Now().UTC().Format(http.TimeFormat)
	req.Header.Set("Date", dateStr)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	canonicalResource := "/" + b.bucket + "/" + objKey
	stringToSign := strings.Join([]string{method, "", contentType, dateStr, canonicalResource}, "\n")
	mac := hmac.New(sha1.New, []byte(b.secretKey))
	_, _ = mac.Write([]byte(stringToSign))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	req.Header.Set("Authorization", "OSS "+b.accessKey+":"+sig)
	return b.client.Do(req)
}

func (b *OSSBackend) Put(ctx context.Context, key string, data []byte, contentType string) error {
	resp, err := b.doOSS(ctx, http.MethodPut, key, data, contentType)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("oss put failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func (b *OSSBackend) Get(ctx context.Context, key string) ([]byte, error) {
	resp, err := b.doOSS(ctx, http.MethodGet, key, nil, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("oss get failed: HTTP %d", resp.StatusCode)
	}
	return readAllBounded(resp.Body, 256<<20)
}

func (b *OSSBackend) Exists(ctx context.Context, key string) (bool, error) {
	resp, err := b.doOSS(ctx, http.MethodHead, key, nil, "")
	if err != nil {
		return false, err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, nil
	}
	return resp.StatusCode >= 200 && resp.StatusCode < 300, nil
}

func (b *OSSBackend) Delete(ctx context.Context, key string) error {
	resp, err := b.doOSS(ctx, http.MethodDelete, key, nil, "")
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("oss delete failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

// ==================== Upyun 又拍云 (REST API HMAC-SHA1) ====================

type UpyunBackend struct {
	name     string
	endpoint string
	bucket   string
	prefix   string
	operator string
	password string
	client   *http.Client
}

func NewUpyunBackend(cfg StrategyConfig) (*UpyunBackend, error) {
	if strings.TrimSpace(cfg.Bucket) == "" || cfg.Username == "" || cfg.Password == "" {
		return nil, errors.New("upyun requires bucket, username (operator), and password")
	}
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if ep == "" {
		ep = "https://v0.api.upyun.com"
	}
	return &UpyunBackend{
		name:     normalizeStrategyName(cfg.Name),
		endpoint: ep,
		bucket:   strings.TrimSpace(cfg.Bucket),
		prefix:   cfg.Prefix,
		operator: cfg.Username,
		password: cfg.Password,
		client:   &http.Client{Timeout: time.Duration(cfg.TimeoutSeconds) * time.Second},
	}, nil
}

func (b *UpyunBackend) Name() string   { return b.name }
func (b *UpyunBackend) Type() string   { return "upyun" }
func (b *UpyunBackend) IsRemote() bool { return true }

func (b *UpyunBackend) doUpyun(ctx context.Context, method, key string, body []byte, contentType string) (*http.Response, error) {
	uri := "/" + b.bucket + "/" + encodeS3Path(joinObjectKey(b.prefix, key))
	req, err := http.NewRequestWithContext(ctx, method, b.endpoint+uri, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	dateStr := time.Now().UTC().Format(http.TimeFormat)
	req.Header.Set("Date", dateStr)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	passMD5 := md5.Sum([]byte(b.password))
	passHex := hex.EncodeToString(passMD5[:])
	signParts := []string{method, uri, dateStr}
	if len(body) > 0 {
		bodyMD5 := md5.Sum(body)
		md5Hex := hex.EncodeToString(bodyMD5[:])
		req.Header.Set("Content-MD5", md5Hex)
		signParts = append(signParts, md5Hex)
	}
	mac := hmac.New(sha1.New, []byte(passHex))
	_, _ = mac.Write([]byte(strings.Join(signParts, "&")))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	req.Header.Set("Authorization", fmt.Sprintf("UPYUN %s:%s", b.operator, sig))
	return b.client.Do(req)
}

func (b *UpyunBackend) Put(ctx context.Context, key string, data []byte, contentType string) error {
	resp, err := b.doUpyun(ctx, http.MethodPut, key, data, contentType)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("upyun put failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func (b *UpyunBackend) Get(ctx context.Context, key string) ([]byte, error) {
	resp, err := b.doUpyun(ctx, http.MethodGet, key, nil, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("upyun get failed: HTTP %d", resp.StatusCode)
	}
	return readAllBounded(resp.Body, 256<<20)
}

func (b *UpyunBackend) Exists(ctx context.Context, key string) (bool, error) {
	resp, err := b.doUpyun(ctx, http.MethodHead, key, nil, "")
	if err != nil {
		return false, err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, nil
	}
	return resp.StatusCode >= 200 && resp.StatusCode < 300, nil
}

func (b *UpyunBackend) Delete(ctx context.Context, key string) error {
	resp, err := b.doUpyun(ctx, http.MethodDelete, key, nil, "")
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("upyun delete failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

// ==================== OneDrive (Microsoft Graph API) ====================

type OneDriveBackend struct {
	name         string
	endpoint     string
	prefix       string
	clientID     string
	clientSecret string
	tenantID     string
	refreshToken string
	client       *http.Client

	mu          sync.Mutex
	accessToken string
	expiresAt   time.Time
}

func NewOneDriveBackend(cfg StrategyConfig) (*OneDriveBackend, error) {
	if cfg.Token == "" && (cfg.RefreshToken == "" || cfg.ClientID == "") {
		return nil, errors.New("onedrive requires token or (client_id + refresh_token)")
	}
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if ep == "" {
		ep = "https://graph.microsoft.com/v1.0/me/drive"
	}
	tenant := strings.TrimSpace(cfg.TenantID)
	if tenant == "" {
		tenant = "common"
	}
	return &OneDriveBackend{
		name:         normalizeStrategyName(cfg.Name),
		endpoint:     ep,
		prefix:       cfg.Prefix,
		clientID:     cfg.ClientID,
		clientSecret: cfg.ClientSecret,
		tenantID:     tenant,
		refreshToken: cfg.RefreshToken,
		accessToken:  cfg.Token,
		client:       &http.Client{Timeout: time.Duration(cfg.TimeoutSeconds) * time.Second},
	}, nil
}

func (b *OneDriveBackend) Name() string   { return b.name }
func (b *OneDriveBackend) Type() string   { return "onedrive" }
func (b *OneDriveBackend) IsRemote() bool { return true }

func (b *OneDriveBackend) bearer(ctx context.Context) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.accessToken != "" && (b.expiresAt.IsZero() || time.Now().Before(b.expiresAt.Add(-time.Minute))) {
		return b.accessToken, nil
	}
	if b.refreshToken == "" || b.clientID == "" {
		return b.accessToken, nil
	}
	form := url.Values{
		"client_id":     {b.clientID},
		"refresh_token": {b.refreshToken},
		"grant_type":    {"refresh_token"},
	}
	if b.clientSecret != "" {
		form.Set("client_secret", b.clientSecret)
	}
	tokenURL := fmt.Sprintf("https://login.microsoftonline.com/%s/oauth2/v2.0/token", url.PathEscape(b.tenantID))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := b.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("onedrive token refresh failed: HTTP %d", resp.StatusCode)
	}
	var payload struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return "", err
	}
	b.accessToken = payload.AccessToken
	if payload.ExpiresIn > 0 {
		b.expiresAt = time.Now().Add(time.Duration(payload.ExpiresIn) * time.Second)
	}
	return b.accessToken, nil
}

func (b *OneDriveBackend) itemURL(key string, suffix string) string {
	full := encodeS3Path(joinObjectKey(b.prefix, key))
	return fmt.Sprintf("%s/root:/%s:%s", b.endpoint, full, suffix)
}

func (b *OneDriveBackend) Put(ctx context.Context, key string, data []byte, contentType string) error {
	tok, err := b.bearer(ctx)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, b.itemURL(key, "/content"), bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := b.client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("onedrive put failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func (b *OneDriveBackend) Get(ctx context.Context, key string) ([]byte, error) {
	tok, err := b.bearer(ctx)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, b.itemURL(key, "/content"), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := b.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("onedrive get failed: HTTP %d", resp.StatusCode)
	}
	return readAllBounded(resp.Body, 256<<20)
}

func (b *OneDriveBackend) Exists(ctx context.Context, key string) (bool, error) {
	tok, err := b.bearer(ctx)
	if err != nil {
		return false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, b.itemURL(key, ""), nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := b.client.Do(req)
	if err != nil {
		return false, err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return false, nil
	}
	return resp.StatusCode >= 200 && resp.StatusCode < 300, nil
}

func (b *OneDriveBackend) Delete(ctx context.Context, key string) error {
	tok, err := b.bearer(ctx)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, b.itemURL(key, ""), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := b.client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("onedrive delete failed: HTTP %d", resp.StatusCode)
	}
	return nil
}
