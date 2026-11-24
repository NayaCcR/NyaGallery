package redisclient

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/config"
	"github.com/redis/go-redis/v9"
)

const defaultKeyPrefix = "nyagallery:"

// tokenBucketLua atomically refills and consumes 1 token from a per-key bucket.
// KEYS[1]: bucket key
// ARGV[1]: refill rate per millisecond
// ARGV[2]: max burst capacity
// ARGV[3]: current unix timestamp in ms
// ARGV[4]: key TTL in ms
// Returns 1 if allowed, 0 if rate-limited.
var tokenBucketLua = redis.NewScript(`
local key = KEYS[1]
local rate_per_ms = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local ttl_ms = tonumber(ARGV[4])

local data = redis.call("HMGET", key, "tokens", "ts")
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])

if not tokens or not last_ts then
  tokens = burst
  last_ts = now_ms
else
  local elapsed = now_ms - last_ts
  if elapsed > 0 then
    tokens = math.min(burst, tokens + elapsed * rate_per_ms)
  end
  last_ts = now_ms
end

if tokens < 1.0 then
  redis.call("HSET", key, "tokens", tostring(tokens), "ts", tostring(last_ts))
  redis.call("PEXPIRE", key, ttl_ms)
  return 0
end

tokens = tokens - 1.0
redis.call("HSET", key, "tokens", tostring(tokens), "ts", tostring(last_ts))
redis.call("PEXPIRE", key, ttl_ms)
return 1
`)

type Client struct {
	rdb    *redis.Client
	prefix string
}

func buildOptions(cfg config.Redis) (*redis.Options, error) {
	if rawURL := strings.TrimSpace(cfg.URL); rawURL != "" && !cfg.HasStructuredTarget() {
		opts, err := redis.ParseURL(rawURL)
		if err != nil {
			return nil, fmt.Errorf("parse redis url: %w", err)
		}
		if opts.DialTimeout == 0 {
			opts.DialTimeout = 3 * time.Second
		}
		if opts.ReadTimeout == 0 {
			opts.ReadTimeout = 2 * time.Second
		}
		if opts.WriteTimeout == 0 {
			opts.WriteTimeout = 2 * time.Second
		}
		return opts, nil
	}
	host := strings.TrimSpace(cfg.Host)
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = 6379
	}
	db := cfg.DB
	if db < 0 {
		db = 0
	}
	return &redis.Options{
		Addr:         net.JoinHostPort(host, strconv.Itoa(port)),
		Username:     strings.TrimSpace(cfg.Username),
		Password:     cfg.Password,
		DB:           db,
		DialTimeout:  3 * time.Second,
		ReadTimeout:  2 * time.Second,
		WriteTimeout: 2 * time.Second,
	}, nil
}

// Open initializes a Redis client when cfg.Enabled is true.
// Returns (nil, nil) when Redis is disabled.
func Open(ctx context.Context, cfg config.Redis) (*Client, error) {
	if !cfg.Enabled {
		return nil, nil
	}
	opts, err := buildOptions(cfg)
	if err != nil {
		return nil, err
	}
	rdb := redis.NewClient(opts)
	c := &Client{rdb: rdb, prefix: defaultKeyPrefix}
	pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := c.Ping(pingCtx); err != nil {
		return c, err
	}
	return c, nil
}

// TestConnection validates Redis reachability & authentication (used by OOBE setup wizard).
func TestConnection(ctx context.Context, cfg config.Redis) error {
	cfg.Enabled = true
	opts, err := buildOptions(cfg)
	if err != nil {
		return err
	}
	rdb := redis.NewClient(opts)
	defer rdb.Close()
	tctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	if err := rdb.Ping(tctx).Err(); err != nil {
		return err
	}
	return nil
}

func (c *Client) Enabled() bool {
	return c != nil && c.rdb != nil
}

func (c *Client) Close() error {
	if !c.Enabled() {
		return nil
	}
	return c.rdb.Close()
}

func (c *Client) Ping(ctx context.Context) error {
	if !c.Enabled() {
		return errors.New("redis is disabled")
	}
	return c.rdb.Ping(ctx).Err()
}

func (c *Client) k(key string) string {
	return c.prefix + key
}

func (c *Client) GetJSON(ctx context.Context, key string, dst any) bool {
	if !c.Enabled() {
		return false
	}
	tctx, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
	defer cancel()
	raw, err := c.rdb.Get(tctx, c.k(key)).Bytes()
	if err != nil || len(raw) == 0 {
		return false
	}
	return json.Unmarshal(raw, dst) == nil
}

func (c *Client) SetJSON(ctx context.Context, key string, val any, ttl time.Duration) {
	if !c.Enabled() {
		return
	}
	raw, err := json.Marshal(val)
	if err != nil {
		return
	}
	tctx, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
	defer cancel()
	_ = c.rdb.Set(tctx, c.k(key), raw, ttl).Err()
}

func (c *Client) Delete(ctx context.Context, keys ...string) {
	if !c.Enabled() || len(keys) == 0 {
		return
	}
	prefixed := make([]string, len(keys))
	for i, k := range keys {
		prefixed[i] = c.k(k)
	}
	tctx, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
	defer cancel()
	_ = c.rdb.Del(tctx, prefixed...).Err()
}

// AllowRateLimit executes an atomic Redis Lua token bucket check.
// Returns (allowed, usedRedis). If Redis is unavailable, returns (false, false)
// so callers can transparently fall back to local in-memory rate limiting.
func (c *Client) AllowRateLimit(ctx context.Context, bucketKey string, limitPerMin, burst int) (bool, bool) {
	if !c.Enabled() || limitPerMin <= 0 || burst <= 0 {
		return false, false
	}
	tctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
	defer cancel()

	ratePerMs := float64(limitPerMin) / 60000.0
	nowMs := time.Now().UnixMilli()
	ttlMs := int64(10 * 60 * 1000)

	res, err := tokenBucketLua.Run(tctx, c.rdb, []string{c.k("rl:" + bucketKey)}, ratePerMs, burst, nowMs, ttlMs).Int()
	if err != nil {
		return false, false
	}
	return res == 1, true
}
