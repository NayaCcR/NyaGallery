package auth

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

func (s *Service) hydrateProfile(ctx context.Context, u *User) {
	if s == nil || s.DB == nil || u == nil || u.ID == "" {
		return
	}
	var bio, avatarPath string
	err := s.DB.QueryRow(ctx, `SELECT bio, avatar_path FROM user_profiles WHERE user_id=$1`, u.ID).Scan(&bio, &avatarPath)
	if err != nil {
		return
	}
	u.Bio = bio
	if clean := strings.TrimSpace(avatarPath); clean != "" {
		u.AvatarURL = "/api/v1/users/" + url.PathEscape(u.ID) + "/avatar?v=" + url.QueryEscape(filepath.Base(clean))
	}
}

func (s *Service) ChangePassword(ctx context.Context, userID, currentPassword, newPassword string) error {
	_, err := s.ChangeCredentials(ctx, userID, currentPassword, newPassword, "")
	return err
}

// ChangeCredentials verifies currentPassword, updates password_hash, clears must_change_password,
// and optionally renames the user when newUsername is non-empty.
func (s *Service) ChangeCredentials(ctx context.Context, userID, currentPassword, newPassword, newUsername string) (User, error) {
	var curUsername, curDisplay, passwordHash string
	var mustChange bool
	err := s.DB.QueryRow(ctx,
		`SELECT username, display_name, password_hash, must_change_password FROM users WHERE id=$1 AND status='active'`,
		userID,
	).Scan(&curUsername, &curDisplay, &passwordHash, &mustChange)
	if err != nil {
		return User{}, errors.New("user not found")
	}
	if !VerifyPassword(passwordHash, currentPassword) {
		return User{}, errors.New("current password is incorrect")
	}
	if mustChange && newPassword == currentPassword {
		return User{}, errors.New("new password must differ from the initial password")
	}
	nextHash, err := HashPassword(newPassword)
	if err != nil {
		return User{}, err
	}

	nextUsername := curUsername
	nextDisplay := curDisplay
	if trimmed := strings.TrimSpace(newUsername); trimmed != "" && trimmed != curUsername {
		cleanUser, err := ValidateUsername(trimmed)
		if err != nil {
			return User{}, err
		}
		var existingID string
		if qErr := s.DB.QueryRow(ctx, `SELECT id FROM users WHERE LOWER(username)=LOWER($1) AND id<>$2`, cleanUser, userID).Scan(&existingID); qErr == nil && existingID != "" {
			return User{}, fmt.Errorf("username %q is already taken", cleanUser)
		}
		nextUsername = cleanUser
		if nextDisplay == "" || nextDisplay == curUsername {
			nextDisplay = cleanUser
		}
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx,
		`UPDATE users SET username=$1, display_name=$2, password_hash=$3, must_change_password=$4, updated_at=$5 WHERE id=$6`,
		nextUsername, nextDisplay, nextHash, false, now, userID,
	)
	if err != nil {
		return User{}, err
	}
	s.invalidateUserCache(ctx, userID)
	return s.GetUserByID(ctx, userID)
}

func (s *Service) UpdateProfile(ctx context.Context, userID, displayName, bio string) (User, error) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	cleanDisplay := strings.TrimSpace(displayName)
	if cleanDisplay != "" {
		if len([]rune(cleanDisplay)) > 64 {
			return User{}, errors.New("display_name is too long (max 64 chars)")
		}
		if _, err := s.DB.Exec(ctx, `UPDATE users SET display_name=$1, updated_at=$2 WHERE id=$3`, cleanDisplay, now, userID); err != nil {
			return User{}, err
		}
	}
	cleanBio := strings.TrimSpace(bio)
	if len([]rune(cleanBio)) > 500 {
		return User{}, errors.New("bio is too long (max 500 chars)")
	}
	_, err := s.DB.Exec(ctx,
		`INSERT INTO user_profiles(user_id, bio, avatar_path, updated_at) VALUES($1, $2, '', $3)
		 ON CONFLICT(user_id) DO UPDATE SET bio=EXCLUDED.bio, updated_at=EXCLUDED.updated_at`,
		userID, cleanBio, now,
	)
	if err != nil {
		return User{}, fmt.Errorf("update profile: %w", err)
	}
	s.invalidateUserCache(ctx, userID)
	return s.GetUserByID(ctx, userID)
}

func (s *Service) SetAvatarPath(ctx context.Context, userID, relPath string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.DB.Exec(ctx,
		`INSERT INTO user_profiles(user_id, bio, avatar_path, updated_at) VALUES($1, '', $2, $3)
		 ON CONFLICT(user_id) DO UPDATE SET avatar_path=EXCLUDED.avatar_path, updated_at=EXCLUDED.updated_at`,
		userID, strings.TrimSpace(relPath), now,
	)
	if err == nil {
		s.invalidateUserCache(ctx, userID)
	}
	return err
}

func (s *Service) GetAvatarPath(ctx context.Context, userID string) (string, error) {
	var relPath string
	err := s.DB.QueryRow(ctx, `SELECT avatar_path FROM user_profiles WHERE user_id=$1`, userID).Scan(&relPath)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(relPath), nil
}
