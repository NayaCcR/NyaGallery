package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
)

type UserAdminItem struct {
	ID                 string    `json:"id"`
	Username           string    `json:"username"`
	Role               string    `json:"role"`
	Status             string    `json:"status"`
	DisplayName        string    `json:"display_name"`
	MustChangePassword bool      `json:"must_change_password"`
	CreatedAt          time.Time `json:"created_at"`
	UpdatedAt          time.Time `json:"updated_at"`
}

type InviteCodeItem struct {
	ID        string     `json:"id"`
	Role      string     `json:"role"`
	CreatedBy string     `json:"created_by,omitempty"`
	MaxUses   int        `json:"max_uses"`
	UsedCount int        `json:"used_count"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	RevokedAt *time.Time `json:"revoked_at,omitempty"`
	CreatedAt time.Time  `json:"created_at"`
}

func (s *Service) ListUsers(ctx context.Context) ([]UserAdminItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, username, role, status, display_name, must_change_password, created_at, updated_at FROM users ORDER BY created_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserAdminItem{}
	for rows.Next() {
		var u UserAdminItem
		var cRaw, uRaw string
		if err := rows.Scan(&u.ID, &u.Username, &u.Role, &u.Status, &u.DisplayName, &u.MustChangePassword, &cRaw, &uRaw); err != nil {
			return nil, err
		}
		u.Role = NormalizeRole(u.Role)
		if t, err := parseTimeValue(cRaw); err == nil {
			u.CreatedAt = t
		}
		if t, err := parseTimeValue(uRaw); err == nil {
			u.UpdatedAt = t
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

type UserAdminPatch struct {
	Role        *string `json:"role"`
	Status      *string `json:"status"`
	DisplayName *string `json:"display_name"`
	Password    *string `json:"password"`
}

func (s *Service) UpdateUserAdmin(ctx context.Context, userID string, patch UserAdminPatch) (UserAdminItem, error) {
	var cur UserAdminItem
	var cRaw, uRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT id, username, role, status, display_name, must_change_password, created_at, updated_at FROM users WHERE id=$1`, userID,
	).Scan(&cur.ID, &cur.Username, &cur.Role, &cur.Status, &cur.DisplayName, &cur.MustChangePassword, &cRaw, &uRaw)
	if err != nil {
		return UserAdminItem{}, err
	}
	cur.Role = NormalizeRole(cur.Role)

	nextRole := cur.Role
	nextStatus := cur.Status
	nextDisplay := cur.DisplayName
	if patch.Role != nil && strings.TrimSpace(*patch.Role) != "" {
		r, err := ValidateRole(*patch.Role)
		if err != nil {
			return UserAdminItem{}, err
		}
		nextRole = r
	}
	if patch.Status != nil && strings.TrimSpace(*patch.Status) != "" {
		st := strings.ToLower(strings.TrimSpace(*patch.Status))
		if st != "active" && st != "disabled" {
			return UserAdminItem{}, errors.New("status must be active or disabled")
		}
		nextStatus = st
	}
	if patch.DisplayName != nil {
		nextDisplay = strings.TrimSpace(*patch.DisplayName)
	}

	// Prevent locking out the last active master or last active administrator.
	if cur.Role == "master" && cur.Status == "active" && (nextRole != "master" || nextStatus != "active") {
		var otherMasters int
		_ = s.DB.QueryRow(ctx,
			`SELECT COUNT(*) FROM users WHERE id<>$1 AND status='active' AND role='master'`, userID,
		).Scan(&otherMasters)
		if otherMasters == 0 {
			return UserAdminItem{}, errors.New("cannot demote or disable the last active master account")
		}
	}
	wasPrivileged := (cur.Role == "admin" || cur.Role == "master") && cur.Status == "active"
	staysPrivileged := (nextRole == "admin" || nextRole == "master") && nextStatus == "active"
	if wasPrivileged && !staysPrivileged {
		var otherAdmins int
		_ = s.DB.QueryRow(ctx,
			`SELECT COUNT(*) FROM users WHERE id<>$1 AND status='active' AND role IN ('admin','master')`, userID,
		).Scan(&otherAdmins)
		if otherAdmins == 0 {
			return UserAdminItem{}, errors.New("cannot demote or disable the last active administrator")
		}
	}

	now := time.Now().UTC()
	if patch.Password != nil && *patch.Password != "" {
		hash, err := HashPassword(*patch.Password)
		if err != nil {
			return UserAdminItem{}, err
		}
		_, err = s.DB.Exec(ctx,
			`UPDATE users SET role=$1, status=$2, display_name=$3, password_hash=$4, updated_at=$5 WHERE id=$6`,
			nextRole, nextStatus, nextDisplay, hash, now.Format(time.RFC3339Nano), userID,
		)
		if err != nil {
			return UserAdminItem{}, err
		}
	} else {
		_, err = s.DB.Exec(ctx,
			`UPDATE users SET role=$1, status=$2, display_name=$3, updated_at=$4 WHERE id=$5`,
			nextRole, nextStatus, nextDisplay, now.Format(time.RFC3339Nano), userID,
		)
		if err != nil {
			return UserAdminItem{}, err
		}
	}

	if nextStatus != "active" {
		_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, userID)
	}
	s.invalidateUserCache(ctx, userID)

	cur.Role = nextRole
	cur.Status = nextStatus
	cur.DisplayName = nextDisplay
	if t, err := parseTimeValue(cRaw); err == nil {
		cur.CreatedAt = t
	}
	cur.UpdatedAt = now
	return cur, nil
}

func (s *Service) CreateInviteCode(ctx context.Context, creatorID, role string, maxUses, expireDays int) (string, InviteCodeItem, error) {
	if role == "" {
		role = "viewer"
	}
	cleanRole, err := ValidateRole(role)
	if err != nil {
		return "", InviteCodeItem{}, err
	}
	if maxUses <= 0 {
		maxUses = 1
	}
	rawRand, err := appcrypto.RandomToken(20)
	if err != nil {
		return "", InviteCodeItem{}, err
	}
	code := InvitePrefix + rawRand
	id, err := s.newID()
	if err != nil {
		return "", InviteCodeItem{}, err
	}
	now := time.Now().UTC()
	var expPtr *time.Time
	var expVal any
	if expireDays > 0 {
		t := now.AddDate(0, 0, expireDays)
		expPtr = &t
		expVal = t.Format(time.RFC3339Nano)
	}
	var cBy any
	if strings.TrimSpace(creatorID) != "" {
		cBy = creatorID
	}
	_, err = s.DB.Exec(ctx,
		`INSERT INTO invite_codes(id, code_hash, role, created_by, max_uses, used_count, expires_at, created_at)
		 VALUES($1,$2,$3,$4,$5,0,$6,$7)`,
		id, s.Box.Digest([]byte(code)), cleanRole, cBy, maxUses, expVal, now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return "", InviteCodeItem{}, err
	}
	return code, InviteCodeItem{
		ID:        id,
		Role:      cleanRole,
		CreatedBy: creatorID,
		MaxUses:   maxUses,
		UsedCount: 0,
		ExpiresAt: expPtr,
		CreatedAt: now,
	}, nil
}

func (s *Service) ListInviteCodes(ctx context.Context) ([]InviteCodeItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, role, created_by, max_uses, used_count, expires_at, revoked_at, created_at
		 FROM invite_codes ORDER BY created_at DESC LIMIT 100`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []InviteCodeItem{}
	for rows.Next() {
		var item InviteCodeItem
		var cBy, expRaw, revRaw sql.NullString
		var createdRaw string
		if err := rows.Scan(&item.ID, &item.Role, &cBy, &item.MaxUses, &item.UsedCount, &expRaw, &revRaw, &createdRaw); err != nil {
			return nil, err
		}
		item.CreatedBy = cBy.String
		if expRaw.Valid && expRaw.String != "" {
			if t, err := parseTimeValue(expRaw.String); err == nil {
				item.ExpiresAt = &t
			}
		}
		if revRaw.Valid && revRaw.String != "" {
			if t, err := parseTimeValue(revRaw.String); err == nil {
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

func (s *Service) RevokeInviteCode(ctx context.Context, id string) error {
	res, err := s.DB.Exec(ctx, `UPDATE invite_codes SET revoked_at=$1 WHERE id=$2`,
		time.Now().UTC().Format(time.RFC3339Nano), id)
	if err != nil {
		return err
	}
	if database.RowsAffected(res) == 0 {
		return database.ErrNoRows
	}
	return nil
}

// SetUserPasswordByUsername resets any user's password by username, revokes existing sessions,
// and optionally requires a password change on next login. If newPassword is empty, a 16-char
// strong password is generated automatically.
func (s *Service) SetUserPasswordByUsername(ctx context.Context, username, newPassword string, forceChange bool) (User, string, error) {
	clean := strings.TrimSpace(username)
	if clean == "" {
		return User{}, "", errors.New("username is required")
	}
	var userID string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM users WHERE LOWER(username)=LOWER($1)`, clean).Scan(&userID); err != nil {
		return User{}, "", fmt.Errorf("user %q not found", clean)
	}
	pw := newPassword
	if pw == "" {
		var err error
		pw, err = GenerateInitialPassword(16)
		if err != nil {
			return User{}, "", err
		}
	}
	hash, err := HashPassword(pw)
	if err != nil {
		return User{}, "", err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := s.DB.Exec(ctx,
		`UPDATE users SET password_hash=$1, must_change_password=$2, updated_at=$3 WHERE id=$4`,
		hash, forceChange, now, userID,
	); err != nil {
		return User{}, "", err
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, userID)
	s.invalidateUserCache(ctx, userID)
	u, err := s.GetUserByID(ctx, userID)
	return u, pw, err
}
