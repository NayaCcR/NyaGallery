package pluginbus

import (
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"

	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
)

const PluginTokenPrefix = "nyp_"

type ScopedGrant struct {
	PluginID    string
	Permissions map[string]bool
	ExpiresAt   time.Time
}

func (g ScopedGrant) Allows(perm string) bool {
	return g.Permissions[perm]
}

// TokenStore issues ephemeral in-memory scoped tokens for plugin subprocesses/WASM calls.
// The master encryption key never leaves Go Core.
type TokenStore struct {
	mu     sync.RWMutex
	grants map[string]ScopedGrant
}

func NewTokenStore() *TokenStore {
	return &TokenStore{grants: make(map[string]ScopedGrant)}
}

func hashPluginToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func (s *TokenStore) Issue(pluginID string, permissions []string, ttl time.Duration) (string, func(), error) {
	randPart, err := appcrypto.RandomToken(24)
	if err != nil {
		return "", nil, err
	}
	raw := PluginTokenPrefix + randPart
	key := hashPluginToken(raw)
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	permMap := make(map[string]bool, len(permissions))
	for _, p := range permissions {
		permMap[p] = true
	}
	s.mu.Lock()
	s.grants[key] = ScopedGrant{
		PluginID:    pluginID,
		Permissions: permMap,
		ExpiresAt:   time.Now().UTC().Add(ttl),
	}
	s.mu.Unlock()

	revoke := func() {
		s.mu.Lock()
		delete(s.grants, key)
		s.mu.Unlock()
	}
	return raw, revoke, nil
}

func (s *TokenStore) Resolve(raw string) (ScopedGrant, bool) {
	if raw == "" {
		return ScopedGrant{}, false
	}
	key := hashPluginToken(raw)
	s.mu.RLock()
	grant, ok := s.grants[key]
	s.mu.RUnlock()
	if !ok {
		return ScopedGrant{}, false
	}
	if time.Now().UTC().After(grant.ExpiresAt) {
		s.mu.Lock()
		delete(s.grants, key)
		s.mu.Unlock()
		return ScopedGrant{}, false
	}
	return grant, true
}
