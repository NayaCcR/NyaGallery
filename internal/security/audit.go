package security

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/database"
)

type AuditLog struct {
	ID           string         `json:"id"`
	UserID       string         `json:"user_id,omitempty"`
	Username     string         `json:"username"`
	Action       string         `json:"action"`
	ResourceType string         `json:"resource_type"`
	ResourceID   string         `json:"resource_id"`
	Detail       map[string]any `json:"detail"`
	IP           string         `json:"ip"`
	UserAgent    string         `json:"user_agent"`
	StatusCode   int            `json:"status_code"`
	CreatedAt    time.Time      `json:"created_at"`
}

type AccessLog struct {
	ID         string    `json:"id"`
	UserID     string    `json:"user_id,omitempty"`
	Username   string    `json:"username"`
	AssetKey   string    `json:"asset_key"`
	AccessType string    `json:"access_type"`
	IP         string    `json:"ip"`
	UserAgent  string    `json:"user_agent"`
	StatusCode int       `json:"status_code"`
	CreatedAt  time.Time `json:"created_at"`
}

type LogFilter struct {
	UserID     string
	Action     string
	AssetKey   string
	AccessType string
	After      string
	Before     string
	Limit      int
	Offset     int
}

type AuditStore struct {
	DB *database.DB
}

func NewAuditStore(db *database.DB) *AuditStore {
	return &AuditStore{DB: db}
}

func (a *AuditStore) RecordAudit(ctx context.Context, entry AuditLog) {
	if a == nil || a.DB == nil {
		return
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return
	}
	if entry.Detail == nil {
		entry.Detail = map[string]any{}
	}
	detailJSON, _ := json.Marshal(entry.Detail)
	if entry.StatusCode == 0 {
		entry.StatusCode = 200
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var uid any
	if strings.TrimSpace(entry.UserID) != "" {
		uid = strings.TrimSpace(entry.UserID)
	}
	_, _ = a.DB.Exec(ctx,
		`INSERT INTO audit_logs(id, user_id, username, action, resource_type, resource_id, detail_json, ip, user_agent, status_code, created_at)
		 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		id, uid, entry.Username, entry.Action, entry.ResourceType, entry.ResourceID,
		string(detailJSON), entry.IP, clip(entry.UserAgent, 300), entry.StatusCode, now,
	)
}

func (a *AuditStore) RecordAccess(ctx context.Context, entry AccessLog) {
	if a == nil || a.DB == nil {
		return
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return
	}
	if entry.StatusCode == 0 {
		entry.StatusCode = 200
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var uid any
	if strings.TrimSpace(entry.UserID) != "" {
		uid = strings.TrimSpace(entry.UserID)
	}
	_, _ = a.DB.Exec(ctx,
		`INSERT INTO access_logs(id, user_id, username, asset_key, access_type, ip, user_agent, status_code, created_at)
		 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
		id, uid, entry.Username, entry.AssetKey, entry.AccessType, entry.IP, clip(entry.UserAgent, 300), entry.StatusCode, now,
	)
}

func (a *AuditStore) ListAuditLogs(ctx context.Context, f LogFilter) ([]AuditLog, int64, error) {
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 50
	}
	if f.Offset < 0 {
		f.Offset = 0
	}
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if strings.TrimSpace(f.UserID) != "" {
		where = append(where, "user_id="+arg(strings.TrimSpace(f.UserID)))
	}
	if strings.TrimSpace(f.Action) != "" {
		where = append(where, "action LIKE "+arg("%"+strings.TrimSpace(f.Action)+"%"))
	}
	if strings.TrimSpace(f.After) != "" {
		where = append(where, "created_at>="+arg(strings.TrimSpace(f.After)))
	}
	if strings.TrimSpace(f.Before) != "" {
		where = append(where, "created_at<="+arg(strings.TrimSpace(f.Before)))
	}
	whereSQL := strings.Join(where, " AND ")
	var total int64
	if err := a.DB.QueryRow(ctx, "SELECT COUNT(*) FROM audit_logs WHERE "+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	limP := arg(f.Limit)
	offP := arg(f.Offset)
	rows, err := a.DB.Query(ctx,
		fmt.Sprintf(`SELECT id, user_id, username, action, resource_type, resource_id, detail_json, ip, user_agent, status_code, created_at
		 FROM audit_logs WHERE %s ORDER BY created_at DESC LIMIT %s OFFSET %s`, whereSQL, limP, offP),
		args...,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []AuditLog{}
	for rows.Next() {
		var item AuditLog
		var uid sql.NullString
		var detailRaw, createdRaw string
		if err := rows.Scan(&item.ID, &uid, &item.Username, &item.Action, &item.ResourceType, &item.ResourceID, &detailRaw, &item.IP, &item.UserAgent, &item.StatusCode, &createdRaw); err != nil {
			return nil, 0, err
		}
		item.UserID = uid.String
		_ = json.Unmarshal([]byte(detailRaw), &item.Detail)
		if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
			item.CreatedAt = t
		}
		out = append(out, item)
	}
	return out, total, rows.Err()
}

func (a *AuditStore) ListAccessLogs(ctx context.Context, f LogFilter) ([]AccessLog, int64, error) {
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 50
	}
	if f.Offset < 0 {
		f.Offset = 0
	}
	where := []string{"1=1"}
	args := []any{}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if strings.TrimSpace(f.UserID) != "" {
		where = append(where, "user_id="+arg(strings.TrimSpace(f.UserID)))
	}
	if strings.TrimSpace(f.AssetKey) != "" {
		where = append(where, "asset_key LIKE "+arg("%"+strings.TrimSpace(f.AssetKey)+"%"))
	}
	if strings.TrimSpace(f.AccessType) != "" {
		where = append(where, "access_type="+arg(strings.TrimSpace(f.AccessType)))
	}
	if strings.TrimSpace(f.After) != "" {
		where = append(where, "created_at>="+arg(strings.TrimSpace(f.After)))
	}
	if strings.TrimSpace(f.Before) != "" {
		where = append(where, "created_at<="+arg(strings.TrimSpace(f.Before)))
	}
	whereSQL := strings.Join(where, " AND ")
	var total int64
	if err := a.DB.QueryRow(ctx, "SELECT COUNT(*) FROM access_logs WHERE "+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	limP := arg(f.Limit)
	offP := arg(f.Offset)
	rows, err := a.DB.Query(ctx,
		fmt.Sprintf(`SELECT id, user_id, username, asset_key, access_type, ip, user_agent, status_code, created_at
		 FROM access_logs WHERE %s ORDER BY created_at DESC LIMIT %s OFFSET %s`, whereSQL, limP, offP),
		args...,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []AccessLog{}
	for rows.Next() {
		var item AccessLog
		var uid sql.NullString
		var createdRaw string
		if err := rows.Scan(&item.ID, &uid, &item.Username, &item.AssetKey, &item.AccessType, &item.IP, &item.UserAgent, &item.StatusCode, &createdRaw); err != nil {
			return nil, 0, err
		}
		item.UserID = uid.String
		if t, err := time.Parse(time.RFC3339Nano, createdRaw); err == nil {
			item.CreatedAt = t
		}
		out = append(out, item)
	}
	return out, total, rows.Err()
}

func (a *AuditStore) Prune(ctx context.Context, olderThanDays int) (int64, int64, error) {
	if olderThanDays < 0 {
		olderThanDays = 30
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -olderThanDays).Format(time.RFC3339Nano)
	r1, err := a.DB.Exec(ctx, `DELETE FROM audit_logs WHERE created_at < $1`, cutoff)
	if err != nil {
		return 0, 0, err
	}
	r2, err := a.DB.Exec(ctx, `DELETE FROM access_logs WHERE created_at < $1`, cutoff)
	if err != nil {
		return database.RowsAffected(r1), 0, err
	}
	return database.RowsAffected(r1), database.RowsAffected(r2), nil
}

func AuditLogsToCSV(items []AuditLog) []byte {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	_ = w.Write([]string{"created_at", "username", "action", "resource_type", "resource_id", "ip", "status_code", "detail"})
	for _, it := range items {
		detail, _ := json.Marshal(it.Detail)
		_ = w.Write([]string{
			it.CreatedAt.UTC().Format(time.RFC3339),
			it.Username, it.Action, it.ResourceType, it.ResourceID, it.IP, strconv.Itoa(it.StatusCode), string(detail),
		})
	}
	w.Flush()
	return buf.Bytes()
}

func AccessLogsToCSV(items []AccessLog) []byte {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	_ = w.Write([]string{"created_at", "username", "asset_key", "access_type", "ip", "status_code", "user_agent"})
	for _, it := range items {
		_ = w.Write([]string{
			it.CreatedAt.UTC().Format(time.RFC3339),
			it.Username, it.AssetKey, it.AccessType, it.IP, strconv.Itoa(it.StatusCode), it.UserAgent,
		})
	}
	w.Flush()
	return buf.Bytes()
}

func clip(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}
