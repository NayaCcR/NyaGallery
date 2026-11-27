package auth

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ListMasterUsers returns all accounts with the master role.
func (s *Service) ListMasterUsers(ctx context.Context) ([]UserAdminItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, username, role, status, display_name, must_change_password, created_at, updated_at
		 FROM users WHERE role='master' ORDER BY created_at ASC`,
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

// FindMasterUser resolves a master account by username, or automatically selects
// the single master account when username is omitted.
func (s *Service) FindMasterUser(ctx context.Context, username string) (UserAdminItem, error) {
	masters, err := s.ListMasterUsers(ctx)
	if err != nil {
		return UserAdminItem{}, err
	}
	clean := strings.TrimSpace(username)
	if clean == "" {
		if len(masters) == 0 {
			return UserAdminItem{}, errors.New("no master account exists (use 'nyagallery master create')")
		}
		if len(masters) > 1 {
			names := make([]string, 0, len(masters))
			for _, m := range masters {
				names = append(names, m.Username)
			}
			return UserAdminItem{}, fmt.Errorf("multiple master accounts found (%s); specify -username", strings.Join(names, ", "))
		}
		return masters[0], nil
	}
	for _, m := range masters {
		if strings.EqualFold(m.Username, clean) {
			return m, nil
		}
	}
	return UserAdminItem{}, fmt.Errorf("master account %q not found", clean)
}

// CreateMasterUser creates a new master account, generating a strong password when omitted.
func (s *Service) CreateMasterUser(ctx context.Context, username, password string, forceChange bool) (User, string, error) {
	if strings.TrimSpace(username) == "" {
		username = "master"
	}
	generated := password
	if generated == "" {
		var err error
		generated, err = GenerateInitialPassword(16)
		if err != nil {
			return User{}, "", err
		}
	}
	u, err := s.CreateUserWithOptions(ctx, username, generated, "master", username, forceChange)
	if err != nil {
		return User{}, "", err
	}
	return u, generated, nil
}

// ResetMasterPassword resets a master account's password (auto-generating if omitted),
// revokes existing sessions, and updates must_change_password.
func (s *Service) ResetMasterPassword(ctx context.Context, username, newPassword string, forceChange bool) (User, string, error) {
	target, err := s.FindMasterUser(ctx, username)
	if err != nil {
		return User{}, "", err
	}
	pw := newPassword
	if pw == "" {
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
	_, err = s.DB.Exec(ctx,
		`UPDATE users SET password_hash=$1, must_change_password=$2, status='active', updated_at=$3 WHERE id=$4`,
		hash, forceChange, now, target.ID,
	)
	if err != nil {
		return User{}, "", err
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, target.ID)
	s.invalidateUserCache(ctx, target.ID)
	u, err := s.GetUserByID(ctx, target.ID)
	return u, pw, err
}

// RenameMasterUser renames a master account after validating format and uniqueness.
func (s *Service) RenameMasterUser(ctx context.Context, fromUsername, toUsername string) (User, error) {
	target, err := s.FindMasterUser(ctx, fromUsername)
	if err != nil {
		return User{}, err
	}
	cleanTo, err := ValidateUsername(toUsername)
	if err != nil {
		return User{}, err
	}
	var existingID string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM users WHERE LOWER(username)=LOWER($1) AND id<>$2`, cleanTo, target.ID).Scan(&existingID); err == nil && existingID != "" {
		return User{}, fmt.Errorf("username %q is already taken", cleanTo)
	}
	nextDisplay := target.DisplayName
	if nextDisplay == "" || nextDisplay == target.Username {
		nextDisplay = cleanTo
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx,
		`UPDATE users SET username=$1, display_name=$2, updated_at=$3 WHERE id=$4`,
		cleanTo, nextDisplay, now, target.ID,
	)
	if err != nil {
		return User{}, err
	}
	s.invalidateUserCache(ctx, target.ID)
	return s.GetUserByID(ctx, target.ID)
}

// SetMasterStatus activates or disables a master account while protecting the last active master.
func (s *Service) SetMasterStatus(ctx context.Context, username, status string) (User, error) {
	st := strings.ToLower(strings.TrimSpace(status))
	if st != "active" && st != "disabled" {
		return User{}, errors.New("status must be active or disabled")
	}
	target, err := s.FindMasterUser(ctx, username)
	if err != nil {
		return User{}, err
	}
	if target.Status == "active" && st == "disabled" {
		var otherMasters int
		_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE id<>$1 AND status='active' AND role='master'`, target.ID).Scan(&otherMasters)
		if otherMasters == 0 {
			return User{}, errors.New("cannot disable the last active master account")
		}
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := s.DB.Exec(ctx, `UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, st, now, target.ID); err != nil {
		return User{}, err
	}
	if st != "active" {
		_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE user_id=$1`, target.ID)
	}
	s.invalidateUserCache(ctx, target.ID)
	return s.GetUserByID(ctx, target.ID)
}

// PromoteToMaster promotes an existing user to the master role and ensures it is active.
func (s *Service) PromoteToMaster(ctx context.Context, username string) (User, error) {
	clean := strings.TrimSpace(username)
	if clean == "" {
		return User{}, errors.New("username is required")
	}
	var userID string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM users WHERE LOWER(username)=LOWER($1)`, clean).Scan(&userID); err != nil {
		return User{}, fmt.Errorf("user %q not found", clean)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := s.DB.Exec(ctx, `UPDATE users SET role='master', status='active', updated_at=$1 WHERE id=$2`, now, userID); err != nil {
		return User{}, err
	}
	s.invalidateUserCache(ctx, userID)
	return s.GetUserByID(ctx, userID)
}

// DemoteMaster demotes a master account to targetRole while protecting the last active master.
func (s *Service) DemoteMaster(ctx context.Context, username, targetRole string) (User, error) {
	if strings.TrimSpace(targetRole) == "" {
		targetRole = "admin"
	}
	cleanRole, err := ValidateRole(targetRole)
	if err != nil {
		return User{}, err
	}
	if cleanRole == "master" {
		return User{}, errors.New("target role must be viewer, editor, or admin")
	}
	target, err := s.FindMasterUser(ctx, username)
	if err != nil {
		return User{}, err
	}
	if target.Status == "active" {
		var otherMasters int
		_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE id<>$1 AND status='active' AND role='master'`, target.ID).Scan(&otherMasters)
		if otherMasters == 0 {
			return User{}, errors.New("cannot demote the last active master account")
		}
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := s.DB.Exec(ctx, `UPDATE users SET role=$1, updated_at=$2 WHERE id=$3`, cleanRole, now, target.ID); err != nil {
		return User{}, err
	}
	s.invalidateUserCache(ctx, target.ID)
	return s.GetUserByID(ctx, target.ID)
}
