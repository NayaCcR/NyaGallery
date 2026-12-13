package api

import (
	"net/http"
	"strings"

	"github.com/nayaccr/nyagallery/internal/auth"
	"github.com/nayaccr/nyagallery/internal/security"
)

func (s *Server) effectiveRegistrationMode() string {
	if s.Guard != nil {
		return s.Guard.Policy().RegistrationMode
	}
	return s.Config.Security.RegistrationMode
}

func (s *Server) effectiveAllowGuestView() bool {
	if s.Guard != nil {
		return s.Guard.Policy().AllowGuestView
	}
	return s.Config.Security.AllowGuestView
}

func (s *Server) effectiveCommentsEnabled() bool {
	if s.Guard != nil {
		return s.Guard.Policy().CommentsEnabled
	}
	return false
}

func (s *Server) recordAudit(r *http.Request, actor *auth.User, action, resType, resID string, detail map[string]any, status int) {
	if s.Audit == nil {
		return
	}
	var uid, uname string
	if actor != nil {
		uid = actor.ID
		uname = actor.Username
	}
	s.Audit.RecordAudit(r.Context(), security.AuditLog{
		UserID:       uid,
		Username:     uname,
		Action:       action,
		ResourceType: resType,
		ResourceID:   resID,
		Detail:       detail,
		IP:           security.ClientIP(r),
		UserAgent:    r.UserAgent(),
		StatusCode:   status,
	})
}

func (s *Server) recordAccess(r *http.Request, actor *auth.User, assetKey, accessType string, status int) {
	if s.Audit == nil {
		return
	}
	var uid, uname string
	if actor != nil {
		uid = actor.ID
		uname = actor.Username
	}
	s.Audit.RecordAccess(r.Context(), security.AccessLog{
		UserID:     uid,
		Username:   uname,
		AssetKey:   assetKey,
		AccessType: accessType,
		IP:         security.ClientIP(r),
		UserAgent:  r.UserAgent(),
		StatusCode: status,
	})
}

// ---------- Public Site Config ----------

func (s *Server) handleSiteConfig(w http.ResponseWriter, _ *http.Request) {
	appName := "NyaGallery"
	icpBeian := ""
	if s.Guard != nil {
		p := s.Guard.Policy()
		appName = p.AppName
		icpBeian = p.ICPBeian
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"app_name":          appName,
		"icp_beian":         icpBeian,
		"allow_guest_view":  s.effectiveAllowGuestView(),
		"registration_mode": s.effectiveRegistrationMode(),
		"comments_enabled":  s.effectiveCommentsEnabled(),
	})
}

// ---------- Admin Users & Invite Codes ----------

func (s *Server) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	users, err := s.Auth.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, users)
}

func (s *Server) handleAdminCreateUser(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	var body struct {
		Username    string `json:"username"`
		Password    string `json:"password"`
		Role        string `json:"role"`
		DisplayName string `json:"display_name"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid user payload")
		return
	}
	if body.Role == "" {
		body.Role = "viewer"
	}
	if auth.NormalizeRole(body.Role) == "master" && !ac.User.HasPermission("master") {
		writeError(w, http.StatusForbidden, "only master can create master accounts")
		return
	}
	u, err := s.Auth.CreateUser(r.Context(), body.Username, body.Password, body.Role, body.DisplayName)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "user.create", "user", u.ID, map[string]any{"username": u.Username, "role": u.Role}, http.StatusCreated)
	writeJSON(w, http.StatusCreated, u)
}

func (s *Server) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	var patch auth.UserAdminPatch
	if err := decodeBody(r, &patch); err != nil {
		writeError(w, http.StatusBadRequest, "invalid user patch")
		return
	}
	targetID := r.PathValue("id")
	if !ac.User.HasPermission("master") {
		if patch.Role != nil && auth.NormalizeRole(*patch.Role) == "master" {
			writeError(w, http.StatusForbidden, "only master can assign the master role")
			return
		}
		if existing, err := s.Auth.GetUserByID(r.Context(), targetID); err == nil && existing.Role == "master" {
			writeError(w, http.StatusForbidden, "only master can modify master accounts")
			return
		}
	}
	updated, err := s.Auth.UpdateUserAdmin(r.Context(), targetID, patch)
	if err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "user.update", "user", targetID, map[string]any{"role": updated.Role, "status": updated.Status}, http.StatusOK)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleAdminListInvites(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	items, err := s.Auth.ListInviteCodes(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleAdminCreateInvite(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	var body struct {
		Role       string `json:"role"`
		MaxUses    int    `json:"max_uses"`
		ExpireDays int    `json:"expire_days"`
	}
	_ = decodeBody(r, &body)
	if auth.NormalizeRole(body.Role) == "master" && !ac.User.HasPermission("master") {
		writeError(w, http.StatusForbidden, "only master can create master invite codes")
		return
	}
	code, meta, err := s.Auth.CreateInviteCode(r.Context(), ac.User.ID, body.Role, body.MaxUses, body.ExpireDays)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "invite.create", "invite", meta.ID, map[string]any{"role": meta.Role, "max_uses": meta.MaxUses}, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{"code": code, "meta": meta})
}

func (s *Server) handleAdminRevokeInvite(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if err := s.Auth.RevokeInviteCode(r.Context(), id); err != nil {
		if isNotFoundErr(err) {
			writeError(w, http.StatusNotFound, "invite code not found")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "invite.revoke", "invite", id, nil, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

// ---------- Audit & Access Logs ----------

func (s *Server) handleAdminAuditLogs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	if s.Audit == nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []security.AuditLog{}, "total": 0})
		return
	}
	q := r.URL.Query()
	items, total, err := s.Audit.ListAuditLogs(r.Context(), security.LogFilter{
		UserID: q.Get("user_id"),
		Action: q.Get("action"),
		After:  q.Get("after"),
		Before: q.Get("before"),
		Limit:  queryInt(r, "limit", 50),
		Offset: queryInt(r, "offset", 0),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if strings.EqualFold(q.Get("format"), "csv") {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="audit-logs.csv"`)
		_, _ = w.Write(security.AuditLogsToCSV(items))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
}

func (s *Server) handleAdminAccessLogs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	if s.Audit == nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []security.AccessLog{}, "total": 0})
		return
	}
	q := r.URL.Query()
	items, total, err := s.Audit.ListAccessLogs(r.Context(), security.LogFilter{
		UserID:     q.Get("user_id"),
		AssetKey:   q.Get("asset_key"),
		AccessType: q.Get("access_type"),
		After:      q.Get("after"),
		Before:     q.Get("before"),
		Limit:      queryInt(r, "limit", 50),
		Offset:     queryInt(r, "offset", 0),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if strings.EqualFold(q.Get("format"), "csv") {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="access-logs.csv"`)
		_, _ = w.Write(security.AccessLogsToCSV(items))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
}

func (s *Server) handleAdminPruneLogs(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Audit == nil {
		writeError(w, http.StatusServiceUnavailable, "audit store unavailable")
		return
	}
	var body struct {
		RetentionDays int `json:"retention_days"`
	}
	_ = decodeBody(r, &body)
	if body.RetentionDays <= 0 {
		body.RetentionDays = 30
	}
	auditDel, accessDel, err := s.Audit.Prune(r.Context(), body.RetentionDays)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "logs.prune", "logs", "", map[string]any{
		"retention_days": body.RetentionDays, "audit_deleted": auditDel, "access_deleted": accessDel,
	}, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]int64{"audit_deleted": auditDel, "access_deleted": accessDel})
}

// ---------- Security Policy & Rate Limit ----------

func (s *Server) handleAdminGetSecurity(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r, "admin", false); !ok {
		return
	}
	if s.Guard == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"policy":  security.DefaultPolicy(s.Config.Security.RegistrationMode, s.Config.Security.AllowGuestView),
			"metrics": security.Metrics{},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"policy":  s.Guard.Policy(),
		"metrics": s.Guard.Metrics(),
	})
}

func (s *Server) handleAdminUpdateSecurity(w http.ResponseWriter, r *http.Request) {
	ac, ok := s.requireAuth(w, r, "admin", true)
	if !ok {
		return
	}
	if s.Guard == nil {
		writeError(w, http.StatusServiceUnavailable, "security guard unavailable")
		return
	}
	var policy security.Policy
	if err := decodeBody(r, &policy); err != nil {
		writeError(w, http.StatusBadRequest, "invalid security policy payload")
		return
	}
	updated, err := s.Guard.UpdatePolicy(r.Context(), policy)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.recordAudit(r, ac.User, "security.update", "security", "policy", map[string]any{
		"rate_limit_enabled": updated.RateLimitEnabled,
		"requests_per_min":   updated.RequestsPerMin,
		"registration_mode":  updated.RegistrationMode,
		"allow_guest_view":   updated.AllowGuestView,
	}, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"policy":  updated,
		"metrics": s.Guard.Metrics(),
	})
}
