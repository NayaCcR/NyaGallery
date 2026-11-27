package auth

import (
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
)

const (
	TokenPrefix   = "nya_"
	SessionPrefix = "nys_"
	CSRFPrefix    = "nyc_"
	InvitePrefix  = "nyi_"
)

type Session struct {
	User      User
	CSRFToken string
	ExpiresAt time.Time
}

type APIToken struct {
	ID          string     `json:"id"`
	UserID      string     `json:"user_id"`
	Name        string     `json:"name"`
	TokenPrefix string     `json:"token_prefix"`
	Scopes      []string   `json:"scopes,omitempty"`
	LastUsedAt  *time.Time `json:"last_used_at,omitempty"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
}

type Cache interface {
	GetJSON(ctx context.Context, key string, dst any) bool
	SetJSON(ctx context.Context, key string, val any, ttl time.Duration)
	Delete(ctx context.Context, keys ...string)
}

type Service struct {
	DB    *database.DB
	Box   *appcrypto.Box
	TTL   time.Duration
	Cache Cache
}

func (s *Service) invalidateUserCache(ctx context.Context, userID string) {
	if s.Cache != nil && userID != "" {
		s.Cache.Delete(ctx, "u:"+userID)
	}
}

func (s *Service) newID() (string, error) {
	return appcrypto.RandomToken(16)
}

func parsePreferences(raw string) UserPreferences {
	prefs := DefaultPreferences()
	if strings.TrimSpace(raw) == "" {
		return prefs
	}
	_ = json.Unmarshal([]byte(raw), &prefs)
	if prefs.ViewFit != "fit" && prefs.ViewFit != "fill" {
		prefs.ViewFit = "fill"
	}
	return prefs
}

func (s *Service) CreateUser(ctx context.Context, username, password, role, displayName string) (User, error) {
	return s.CreateUserWithOptions(ctx, username, password, role, displayName, false)
}

func (s *Service) CreateUserWithOptions(ctx context.Context, username, password, role, displayName string, mustChangePassword bool) (User, error) {
	cleanUser, err := ValidateUsername(username)
	if err != nil {
		return User{}, err
	}
	cleanRole, err := ValidateRole(role)
	if err != nil {
		return User{}, err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return User{}, err
	}
	id, err := s.newID()
	if err != nil {
		return User{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	prefs := DefaultPreferences()
	prefsRaw, _ := json.Marshal(prefs)
	if strings.TrimSpace(displayName) == "" {
		displayName = cleanUser
	}
	_, err = s.DB.Exec(ctx,
		`INSERT INTO users(id, username, password_hash, role, status, display_name, must_change_password, preferences_json, created_at, updated_at)
		 VALUES($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9)`,
		id, cleanUser, hash, cleanRole, displayName, mustChangePassword, string(prefsRaw), now, now,
	)
	if err != nil {
		return User{}, fmt.Errorf("create user: %w", err)
	}
	return User{
		ID:                 id,
		Username:           cleanUser,
		Role:               cleanRole,
		Status:             "active",
		DisplayName:        displayName,
		MustChangePassword: mustChangePassword,
		Permissions:        PermissionsForRole(cleanRole),
		Preferences:        prefs,
	}, nil
}

func (s *Service) UpsertAdminUser(ctx context.Context, username, password, role string) (User, error) {
	return s.upsertUserWithFlag(ctx, username, password, role, false)
}

func (s *Service) UpsertMasterUser(ctx context.Context, username, password string, mustChangePassword bool) (User, error) {
	if strings.TrimSpace(username) == "" {
		username = "master"
	}
	return s.upsertUserWithFlag(ctx, username, password, "master", mustChangePassword)
}

func (s *Service) upsertUserWithFlag(ctx context.Context, username, password, role string, mustChangePassword bool) (User, error) {
	cleanUser, err := ValidateUsername(username)
	if err != nil {
		return User{}, err
	}
	if role == "" {
		role = "master"
	}
	cleanRole, err := ValidateRole(role)
	if err != nil {
		return User{}, err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return User{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var existingID string
	err = s.DB.QueryRow(ctx, `SELECT id FROM users WHERE LOWER(username)=LOWER($1)`, cleanUser).Scan(&existingID)
	if err == nil && existingID != "" {
		_, err = s.DB.Exec(ctx,
			`UPDATE users SET password_hash=$1, role=$2, status='active', must_change_password=$3, updated_at=$4 WHERE id=$5`,
			hash, cleanRole, mustChangePassword, now, existingID,
		)
		if err != nil {
			return User{}, err
		}
		s.invalidateUserCache(ctx, existingID)
		return s.GetUserByID(ctx, existingID)
	}
	return s.CreateUserWithOptions(ctx, cleanUser, password, cleanRole, cleanUser, mustChangePassword)
}

func (s *Service) GetUserByID(ctx context.Context, id string) (User, error) {
	var u User
	var prefsRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT id, username, role, status, display_name, must_change_password, preferences_json FROM users WHERE id=$1`, id,
	).Scan(&u.ID, &u.Username, &u.Role, &u.Status, &u.DisplayName, &u.MustChangePassword, &prefsRaw)
	if err != nil {
		return User{}, err
	}
	u.Role = NormalizeRole(u.Role)
	u.Permissions = PermissionsForRole(u.Role)
	u.Preferences = parsePreferences(prefsRaw)
	s.hydrateProfile(ctx, &u)
	return u, nil
}

func (s *Service) UpdatePreferences(ctx context.Context, userID string, prefs UserPreferences) (UserPreferences, error) {
	if prefs.ViewFit != "fit" && prefs.ViewFit != "fill" {
		prefs.ViewFit = "fill"
	}
	raw, err := json.Marshal(prefs)
	if err != nil {
		return prefs, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx, `UPDATE users SET preferences_json=$1, updated_at=$2 WHERE id=$3`, string(raw), now, userID)
	if err == nil {
		s.invalidateUserCache(ctx, userID)
	}
	return prefs, err
}

func (s *Service) Login(ctx context.Context, username, password string) (string, Session, error) {
	var u User
	var passwordHash, prefsRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT id, username, password_hash, role, status, display_name, must_change_password, preferences_json FROM users WHERE username=$1`,
		strings.TrimSpace(username),
	).Scan(&u.ID, &u.Username, &passwordHash, &u.Role, &u.Status, &u.DisplayName, &u.MustChangePassword, &prefsRaw)
	if err != nil || u.Status != "active" || !VerifyPassword(passwordHash, password) {
		return "", Session{}, errors.New("invalid username or password")
	}
	u.Role = NormalizeRole(u.Role)
	u.Permissions = PermissionsForRole(u.Role)
	u.Preferences = parsePreferences(prefsRaw)
	s.hydrateProfile(ctx, &u)
	return s.createSessionForUser(ctx, u)
}

func (s *Service) createSessionForUser(ctx context.Context, u User) (string, Session, error) {
	rawCookie, err := appcrypto.RandomToken(32)
	if err != nil {
		return "", Session{}, err
	}
	cookie := SessionPrefix + rawCookie
	rawCSRF, err := appcrypto.RandomToken(24)
	if err != nil {
		return "", Session{}, err
	}
	csrf := CSRFPrefix + rawCSRF
	sessionID, err := s.newID()
	if err != nil {
		return "", Session{}, err
	}
	ttl := s.TTL
	if ttl <= 0 {
		ttl = 7 * 24 * time.Hour
	}
	now := time.Now().UTC()
	exp := now.Add(ttl)
	_, err = s.DB.Exec(ctx,
		`INSERT INTO sessions(id, user_id, token_hash, csrf_hash, expires_at, last_seen_at, created_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7)`,
		sessionID,
		u.ID,
		s.Box.Digest([]byte(cookie)),
		s.Box.Digest([]byte(csrf)),
		exp.Format(time.RFC3339Nano),
		now.Format(time.RFC3339Nano),
		now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return "", Session{}, err
	}
	return cookie, Session{User: u, CSRFToken: csrf, ExpiresAt: exp}, nil
}

func (s *Service) Register(ctx context.Context, username, password, inviteCode, mode string) (string, Session, error) {
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode == "" || mode == "closed" {
		return "", Session{}, errors.New("self registration is disabled")
	}
	role := "viewer"
	var inviteID string
	if mode == "invite" {
		code := strings.TrimSpace(inviteCode)
		if code == "" {
			return "", Session{}, errors.New("invite code is required")
		}
		var maxUses, usedCount int
		var expiresRaw, revokedRaw sql.NullString
		err := s.DB.QueryRow(ctx,
			`SELECT id, role, max_uses, used_count, expires_at, revoked_at FROM invite_codes WHERE code_hash=$1`,
			s.Box.Digest([]byte(code)),
		).Scan(&inviteID, &role, &maxUses, &usedCount, &expiresRaw, &revokedRaw)
		if err != nil {
			return "", Session{}, errors.New("invalid invite code")
		}
		if revokedRaw.Valid && revokedRaw.String != "" {
			return "", Session{}, errors.New("invite code has been revoked")
		}
		if maxUses > 0 && usedCount >= maxUses {
			return "", Session{}, errors.New("invite code has reached its usage limit")
		}
		if expiresRaw.Valid && expiresRaw.String != "" {
			if exp, parseErr := parseTimeValue(expiresRaw.String); parseErr == nil && time.Now().UTC().After(exp) {
				return "", Session{}, errors.New("invite code has expired")
			}
		}
	}
	user, err := s.CreateUser(ctx, username, password, role, username)
	if err != nil {
		return "", Session{}, err
	}
	if inviteID != "" {
		_, _ = s.DB.Exec(ctx, `UPDATE invite_codes SET used_count = used_count + 1 WHERE id=$1`, inviteID)
	}
	return s.createSessionForUser(ctx, user)
}

type cachedSession struct {
	UserID    string    `json:"user_id"`
	ExpiresAt time.Time `json:"expires_at"`
}

type cachedToken struct {
	UserID    string     `json:"user_id"`
	Scopes    []string   `json:"scopes,omitempty"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
}

func (s *Service) ResolveSession(ctx context.Context, cookie string) (Session, error) {
	if cookie == "" {
		return Session{}, errors.New("session is missing")
	}
	digest := s.Box.Digest([]byte(cookie))
	digestKey := "sess:" + hex.EncodeToString(digest)
	if s.Cache != nil {
		var cs cachedSession
		if s.Cache.GetJSON(ctx, digestKey, &cs) && time.Now().UTC().Before(cs.ExpiresAt) {
			var u User
			if s.Cache.GetJSON(ctx, "u:"+cs.UserID, &u) && u.Status == "active" {
				return Session{User: u, ExpiresAt: cs.ExpiresAt}, nil
			}
		}
	}
	var u User
	var prefsRaw, expiresRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT u.id, u.username, u.role, u.status, u.display_name, u.must_change_password, u.preferences_json, se.expires_at
		 FROM sessions se
		 JOIN users u ON u.id = se.user_id
		 WHERE se.token_hash=$1 AND u.status='active'`,
		digest,
	).Scan(&u.ID, &u.Username, &u.Role, &u.Status, &u.DisplayName, &u.MustChangePassword, &prefsRaw, &expiresRaw)
	if err != nil {
		return Session{}, errors.New("session is invalid or expired")
	}
	exp, err := parseTimeValue(expiresRaw)
	if err != nil || time.Now().UTC().After(exp) {
		_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE token_hash=$1`, digest)
		if s.Cache != nil {
			s.Cache.Delete(ctx, digestKey)
		}
		return Session{}, errors.New("session is expired")
	}
	u.Role = NormalizeRole(u.Role)
	u.Permissions = PermissionsForRole(u.Role)
	u.Preferences = parsePreferences(prefsRaw)
	s.hydrateProfile(ctx, &u)
	_, _ = s.DB.Exec(ctx, `UPDATE sessions SET last_seen_at=$1 WHERE token_hash=$2`,
		time.Now().UTC().Format(time.RFC3339Nano), digest)
	if s.Cache != nil {
		s.Cache.SetJSON(ctx, digestKey, cachedSession{UserID: u.ID, ExpiresAt: exp}, 60*time.Second)
		s.Cache.SetJSON(ctx, "u:"+u.ID, u, 60*time.Second)
	}
	return Session{User: u, ExpiresAt: exp}, nil
}

func (s *Service) CheckSessionCSRF(ctx context.Context, cookie, csrf string) bool {
	if cookie == "" || csrf == "" {
		return false
	}
	var expiresRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT expires_at FROM sessions WHERE token_hash=$1 AND csrf_hash=$2`,
		s.Box.Digest([]byte(cookie)), s.Box.Digest([]byte(csrf)),
	).Scan(&expiresRaw)
	if err != nil {
		return false
	}
	exp, err := parseTimeValue(expiresRaw)
	return err == nil && time.Now().UTC().Before(exp)
}

func (s *Service) Logout(ctx context.Context, cookie string) {
	if cookie != "" {
		digest := s.Box.Digest([]byte(cookie))
		_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE token_hash=$1`, digest)
		if s.Cache != nil {
			s.Cache.Delete(ctx, "sess:"+hex.EncodeToString(digest))
		}
	}
}

func (s *Service) IssueAPIToken(ctx context.Context, userID, name string, scopes []string, expiresAt *time.Time) (string, APIToken, error) {
	user, err := s.GetUserByID(ctx, userID)
	if err != nil {
		return "", APIToken{}, err
	}
	effectiveScopes := IntersectPermissions(user.Role, scopes)
	if len(scopes) > 0 && len(effectiveScopes) != len(scopes) {
		return "", APIToken{}, errors.New("requested scopes exceed caller role permissions")
	}
	raw, err := appcrypto.RandomToken(32)
	if err != nil {
		return "", APIToken{}, err
	}
	token := TokenPrefix + raw
	prefix := token
	if len(prefix) > 16 {
		prefix = prefix[:16]
	}
	id, err := s.newID()
	if err != nil {
		return "", APIToken{}, err
	}
	var scopesRaw any
	if len(scopes) > 0 {
		b, _ := json.Marshal(effectiveScopes)
		scopesRaw = string(b)
	}
	var expVal any
	if expiresAt != nil {
		expVal = expiresAt.UTC().Format(time.RFC3339Nano)
	}
	now := time.Now().UTC()
	_, err = s.DB.Exec(ctx,
		`INSERT INTO api_tokens(id, user_id, name, token_prefix, token_hash, scopes_json, expires_at, created_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7, $8)`,
		id, userID, strings.TrimSpace(name), prefix, s.Box.Digest([]byte(token)), scopesRaw, expVal, now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return "", APIToken{}, err
	}
	return token, APIToken{
		ID:          id,
		UserID:      userID,
		Name:        strings.TrimSpace(name),
		TokenPrefix: prefix,
		Scopes:      effectiveScopes,
		ExpiresAt:   expiresAt,
		CreatedAt:   now,
	}, nil
}

func (s *Service) ResolveAPIToken(ctx context.Context, rawToken string) (User, error) {
	if rawToken == "" {
		return User{}, errors.New("missing token")
	}
	digest := s.Box.Digest([]byte(rawToken))
	digestKey := "tok:" + hex.EncodeToString(digest)
	if s.Cache != nil {
		var ct cachedToken
		if s.Cache.GetJSON(ctx, digestKey, &ct) {
			if ct.ExpiresAt == nil || time.Now().UTC().Before(*ct.ExpiresAt) {
				var u User
				if s.Cache.GetJSON(ctx, "u:"+ct.UserID, &u) && u.Status == "active" {
					u.Permissions = IntersectPermissions(u.Role, ct.Scopes)
					return u, nil
				}
			}
		}
	}
	var u User
	var tokenID, prefsRaw string
	var scopesRaw, expiresRaw, revokedRaw sql.NullString
	err := s.DB.QueryRow(ctx,
		`SELECT t.id, u.id, u.username, u.role, u.status, u.display_name, u.must_change_password, u.preferences_json, t.scopes_json, t.expires_at, t.revoked_at
		 FROM api_tokens t
		 JOIN users u ON u.id = t.user_id
		 WHERE t.token_hash=$1 AND u.status='active'`,
		digest,
	).Scan(&tokenID, &u.ID, &u.Username, &u.Role, &u.Status, &u.DisplayName, &u.MustChangePassword, &prefsRaw, &scopesRaw, &expiresRaw, &revokedRaw)
	if err != nil {
		return User{}, errors.New("invalid api token")
	}
	if revokedRaw.Valid && revokedRaw.String != "" {
		return User{}, errors.New("api token has been revoked")
	}
	var expPtr *time.Time
	if expiresRaw.Valid && expiresRaw.String != "" {
		if exp, parseErr := parseTimeValue(expiresRaw.String); parseErr == nil {
			if time.Now().UTC().After(exp) {
				return User{}, errors.New("api token has expired")
			}
			expPtr = &exp
		}
	}
	var scopes []string
	if scopesRaw.Valid && strings.TrimSpace(scopesRaw.String) != "" {
		_ = json.Unmarshal([]byte(scopesRaw.String), &scopes)
	}
	u.Role = NormalizeRole(u.Role)
	u.Permissions = PermissionsForRole(u.Role)
	u.Preferences = parsePreferences(prefsRaw)
	s.hydrateProfile(ctx, &u)
	if s.Cache != nil {
		s.Cache.SetJSON(ctx, "u:"+u.ID, u, 60*time.Second)
		s.Cache.SetJSON(ctx, digestKey, cachedToken{UserID: u.ID, Scopes: scopes, ExpiresAt: expPtr}, 60*time.Second)
	}
	u.Permissions = IntersectPermissions(u.Role, scopes)
	_, _ = s.DB.Exec(ctx, `UPDATE api_tokens SET last_used_at=$1 WHERE id=$2`, time.Now().UTC().Format(time.RFC3339Nano), tokenID)
	return u, nil
}

func (s *Service) ListAPITokens(ctx context.Context, userID string) ([]APIToken, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, user_id, name, token_prefix, scopes_json, last_used_at, expires_at, revoked_at, created_at
		 FROM api_tokens WHERE user_id=$1 ORDER BY created_at DESC`, userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []APIToken{}
	for rows.Next() {
		var item APIToken
		var scopesRaw, lastUsedRaw, expiresRaw, revokedRaw sql.NullString
		var createdRaw string
		if err := rows.Scan(&item.ID, &item.UserID, &item.Name, &item.TokenPrefix, &scopesRaw, &lastUsedRaw, &expiresRaw, &revokedRaw, &createdRaw); err != nil {
			return nil, err
		}
		if scopesRaw.Valid && scopesRaw.String != "" {
			_ = json.Unmarshal([]byte(scopesRaw.String), &item.Scopes)
		}
		if lastUsedRaw.Valid && lastUsedRaw.String != "" {
			if t, err := parseTimeValue(lastUsedRaw.String); err == nil {
				item.LastUsedAt = &t
			}
		}
		if expiresRaw.Valid && expiresRaw.String != "" {
			if t, err := parseTimeValue(expiresRaw.String); err == nil {
				item.ExpiresAt = &t
			}
		}
		if revokedRaw.Valid && revokedRaw.String != "" {
			if t, err := parseTimeValue(revokedRaw.String); err == nil {
				item.RevokedAt = &t
			}
		}
		if t, err := parseTimeValue(createdRaw); err == nil {
			item.CreatedAt = t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) RevokeAPIToken(ctx context.Context, userID, tokenID string, isAdmin bool) error {
	var tokenHash []byte
	_ = s.DB.QueryRow(ctx, `SELECT token_hash FROM api_tokens WHERE id=$1`, tokenID).Scan(&tokenHash)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var res sql.Result
	var err error
	if isAdmin {
		res, err = s.DB.Exec(ctx, `UPDATE api_tokens SET revoked_at=$1 WHERE id=$2`, now, tokenID)
	} else {
		res, err = s.DB.Exec(ctx, `UPDATE api_tokens SET revoked_at=$1 WHERE id=$2 AND user_id=$3`, now, tokenID, userID)
	}
	if err != nil {
		return err
	}
	if database.RowsAffected(res) == 0 {
		return database.ErrNoRows
	}
	if s.Cache != nil && len(tokenHash) > 0 {
		s.Cache.Delete(ctx, "tok:"+hex.EncodeToString(tokenHash))
	}
	return nil
}

func parseTimeValue(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999Z07:00",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05",
	} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("cannot parse time %q", raw)
}
