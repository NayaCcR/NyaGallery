package security

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nayaccr/nyagallery/internal/database"
)

const securitySettingsKey = "security_policy"

type Policy struct {
	RateLimitEnabled bool     `json:"rate_limit_enabled"`
	RequestsPerMin   int      `json:"requests_per_min"`
	Burst            int      `json:"burst"`
	AuthReqPerMin    int      `json:"auth_req_per_min"`
	BlockedIPs       []string `json:"blocked_ips"`
	BlockedUAs       []string `json:"blocked_uas"`
	RegistrationMode string   `json:"registration_mode"` // closed | open | invite
	AllowGuestView   bool     `json:"allow_guest_view"`
	CommentsEnabled  bool     `json:"comments_enabled"`
	AppName          string   `json:"app_name"`
	ICPBeian         string   `json:"icp_beian"`
}

func DefaultPolicy(regMode string, allowGuest bool) Policy {
	if regMode == "" {
		regMode = "closed"
	}
	return Policy{
		RateLimitEnabled: true,
		RequestsPerMin:   300,
		Burst:            60,
		AuthReqPerMin:    30,
		BlockedIPs:       []string{},
		BlockedUAs:       []string{},
		RegistrationMode: regMode,
		AllowGuestView:   allowGuest,
		CommentsEnabled:  false,
		AppName:          "NyaGallery",
		ICPBeian:         "",
	}
}

type bucket struct {
	tokens   float64
	lastSeen time.Time
}

type RateLimitBackend interface {
	AllowRateLimit(ctx context.Context, bucketKey string, limitPerMin, burst int) (allowed bool, ok bool)
}

type Guard struct {
	DB    *database.DB
	Redis RateLimitBackend

	mu             sync.RWMutex
	policy         Policy
	buckets        map[string]*bucket
	blockedCount   atomic.Int64
	rateLimitCount atomic.Int64
}

func NewGuard(ctx context.Context, db *database.DB, regMode string, allowGuest bool) *Guard {
	g := &Guard{
		DB:      db,
		policy:  DefaultPolicy(regMode, allowGuest),
		buckets: make(map[string]*bucket),
	}
	g.loadFromDB(ctx)
	return g
}

func (g *Guard) loadFromDB(ctx context.Context) {
	if g.DB == nil {
		return
	}
	var raw string
	err := g.DB.QueryRow(ctx, `SELECT value_json FROM app_settings WHERE setting_key=$1`, securitySettingsKey).Scan(&raw)
	if err != nil || strings.TrimSpace(raw) == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	_ = json.Unmarshal([]byte(raw), &g.policy)
	g.normalizePolicyLocked()
}

func (g *Guard) normalizePolicyLocked() {
	if g.policy.RequestsPerMin <= 0 {
		g.policy.RequestsPerMin = 300
	}
	if g.policy.Burst <= 0 {
		g.policy.Burst = 60
	}
	if g.policy.AuthReqPerMin <= 0 {
		g.policy.AuthReqPerMin = 30
	}
	if g.policy.BlockedIPs == nil {
		g.policy.BlockedIPs = []string{}
	}
	if g.policy.BlockedUAs == nil {
		g.policy.BlockedUAs = []string{}
	}
	switch strings.ToLower(strings.TrimSpace(g.policy.RegistrationMode)) {
	case "open", "invite", "closed":
		g.policy.RegistrationMode = strings.ToLower(strings.TrimSpace(g.policy.RegistrationMode))
	default:
		g.policy.RegistrationMode = "closed"
	}
	if strings.TrimSpace(g.policy.AppName) == "" {
		g.policy.AppName = "NyaGallery"
	}
}

func (g *Guard) Policy() Policy {
	g.mu.RLock()
	defer g.mu.RUnlock()
	out := g.policy
	out.BlockedIPs = append([]string(nil), g.policy.BlockedIPs...)
	out.BlockedUAs = append([]string(nil), g.policy.BlockedUAs...)
	return out
}

func (g *Guard) UpdatePolicy(ctx context.Context, next Policy) (Policy, error) {
	g.mu.Lock()
	g.policy = next
	g.normalizePolicyLocked()
	clean := g.policy
	g.mu.Unlock()

	if g.DB != nil {
		raw, err := json.Marshal(clean)
		if err != nil {
			return clean, err
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		_, err = g.DB.Exec(ctx,
			`INSERT INTO app_settings(setting_key, value_json, updated_at) VALUES($1, $2, $3)
			 ON CONFLICT(setting_key) DO UPDATE SET value_json=EXCLUDED.value_json, updated_at=EXCLUDED.updated_at`,
			securitySettingsKey, string(raw), now,
		)
		if err != nil {
			return clean, err
		}
	}
	return clean, nil
}

type Metrics struct {
	BlockedRequests     int64 `json:"blocked_requests"`
	RateLimitedRequests int64 `json:"rate_limited_requests"`
	TrackedIPs          int   `json:"tracked_ips"`
}

func (g *Guard) Metrics() Metrics {
	g.mu.RLock()
	tracked := len(g.buckets)
	g.mu.RUnlock()
	return Metrics{
		BlockedRequests:     g.blockedCount.Load(),
		RateLimitedRequests: g.rateLimitCount.Load(),
		TrackedIPs:          tracked,
	}
}

func ClientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		first := strings.TrimSpace(strings.Split(xff, ",")[0])
		if first != "" {
			return first
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		return xri
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

// Check evaluates IP/UA denylists and per-IP token-bucket rate limits.
// Returns (allowed, httpStatus, reason).
func (g *Guard) Check(r *http.Request) (bool, int, string) {
	ip := ClientIP(r)
	ua := strings.ToLower(strings.TrimSpace(r.UserAgent()))

	g.mu.Lock()
	defer g.mu.Unlock()

	for _, denied := range g.policy.BlockedIPs {
		d := strings.TrimSpace(denied)
		if d == "" {
			continue
		}
		if d == ip {
			g.blockedCount.Add(1)
			return false, http.StatusForbidden, "access denied by IP policy"
		}
		if strings.Contains(d, "/") {
			if _, cidr, err := net.ParseCIDR(d); err == nil {
				if parsedIP := net.ParseIP(ip); parsedIP != nil && cidr.Contains(parsedIP) {
					g.blockedCount.Add(1)
					return false, http.StatusForbidden, "access denied by IP CIDR policy"
				}
			}
		}
	}

	if ua != "" {
		for _, pat := range g.policy.BlockedUAs {
			p := strings.ToLower(strings.TrimSpace(pat))
			if p != "" && strings.Contains(ua, p) {
				g.blockedCount.Add(1)
				return false, http.StatusForbidden, "access denied by User-Agent policy"
			}
		}
	}

	if !g.policy.RateLimitEnabled {
		return true, 0, ""
	}

	isAuth := strings.HasPrefix(r.URL.Path, "/api/v1/auth/login") || strings.HasPrefix(r.URL.Path, "/api/v1/auth/register")
	rpm := g.policy.RequestsPerMin
	burst := float64(g.policy.Burst)
	key := "api:" + ip
	if isAuth {
		rpm = g.policy.AuthReqPerMin
		burst = float64(max(5, rpm/2))
		key = "auth:" + ip
	}
	if g.Redis != nil {
		// Release mutex before Redis network round-trip; falls back to memory bucket on outage.
		g.mu.Unlock()
		allowed, ok := g.Redis.AllowRateLimit(r.Context(), key, rpm, int(burst))
		g.mu.Lock()
		if ok {
			if !allowed {
				g.rateLimitCount.Add(1)
				return false, http.StatusTooManyRequests, "rate limit exceeded; please retry shortly"
			}
			return true, 0, ""
		}
	}

	ratePerSec := float64(rpm) / 60.0
	now := time.Now()

	// Periodically evict stale entries to keep memory bounded
	if len(g.buckets) > 4096 {
		cutoff := now.Add(-10 * time.Minute)
		for k, b := range g.buckets {
			if b.lastSeen.Before(cutoff) {
				delete(g.buckets, k)
			}
		}
	}

	b, ok := g.buckets[key]
	if !ok {
		b = &bucket{tokens: burst, lastSeen: now}
		g.buckets[key] = b
	}
	elapsed := now.Sub(b.lastSeen).Seconds()
	b.lastSeen = now
	b.tokens += elapsed * ratePerSec
	if b.tokens > burst {
		b.tokens = burst
	}
	if b.tokens < 1.0 {
		g.rateLimitCount.Add(1)
		return false, http.StatusTooManyRequests, "rate limit exceeded; please retry shortly"
	}
	b.tokens -= 1.0
	return true, 0, ""
}
