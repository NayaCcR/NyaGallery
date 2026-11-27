package auth

import (
	"fmt"
	"sort"
	"strings"
)

var rolePermissions = map[string]map[string]bool{
	"guest": {
		"view": true,
	},
	"viewer": {
		"view":     true,
		"download": true,
		"api":      true,
	},
	"editor": {
		"view":           true,
		"download":       true,
		"api":            true,
		"upload":         true,
		"edit_tags":      true,
		"delete_request": true,
	},
	"admin": {
		"view":           true,
		"download":       true,
		"api":            true,
		"upload":         true,
		"edit_tags":      true,
		"delete_request": true,
		"delete":         true,
		"admin":          true,
	},
	"master": {
		"view":           true,
		"download":       true,
		"api":            true,
		"upload":         true,
		"edit_tags":      true,
		"delete_request": true,
		"delete":         true,
		"admin":          true,
		"master":         true,
		"config":         true,
		"console":        true,
	},
}

func NormalizeRole(role string) string {
	r := strings.ToLower(strings.TrimSpace(role))
	switch r {
	case "uploader":
		return "editor"
	case "developer":
		return "master"
	default:
		return r
	}
}

func ValidateRole(role string) (string, error) {
	r := NormalizeRole(role)
	if _, ok := rolePermissions[r]; !ok || r == "guest" {
		return "", fmt.Errorf("invalid role %q; expected viewer, editor, admin, or master", role)
	}
	return r, nil
}

func PermissionsForRole(role string) []string {
	perms := rolePermissions[NormalizeRole(role)]
	if len(perms) == 0 {
		return nil
	}
	out := make([]string, 0, len(perms))
	for p := range perms {
		out = append(out, p)
	}
	sort.Strings(out)
	return out
}

func RoleHasPermission(role, permission string) bool {
	perms := rolePermissions[NormalizeRole(role)]
	return perms[permission]
}

type UserPreferences struct {
	ViewFit  string `json:"view_fit"` // "fill" | "fit"
	ShowR18  bool   `json:"show_r18"`
	ShowR18G bool   `json:"show_r18g"`
	ShowAI   bool   `json:"show_ai"`
}

func DefaultPreferences() UserPreferences {
	return UserPreferences{
		ViewFit:  "fill",
		ShowR18:  false,
		ShowR18G: false,
		ShowAI:   true,
	}
}

type User struct {
	ID                 string          `json:"id"`
	Username           string          `json:"username"`
	Role               string          `json:"role"`
	Status             string          `json:"status"`
	DisplayName        string          `json:"display_name"`
	Bio                string          `json:"bio,omitempty"`
	AvatarURL          string          `json:"avatar_url,omitempty"`
	MustChangePassword bool            `json:"must_change_password"`
	Permissions        []string        `json:"permissions"`
	Preferences        UserPreferences `json:"preferences"`
}

func (u User) HasPermission(perm string) bool {
	for _, p := range u.Permissions {
		if p == perm {
			return true
		}
	}
	return false
}

func IntersectPermissions(role string, scopes []string) []string {
	if len(scopes) == 0 {
		return PermissionsForRole(role)
	}
	allowed := rolePermissions[strings.ToLower(strings.TrimSpace(role))]
	seen := make(map[string]bool)
	out := make([]string, 0, len(scopes))
	for _, s := range scopes {
		s = strings.TrimSpace(s)
		if allowed[s] && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}
