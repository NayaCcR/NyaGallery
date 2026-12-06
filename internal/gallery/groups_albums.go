package gallery

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/nayaccr/nyagallery/internal/auth"
	appcrypto "github.com/nayaccr/nyagallery/internal/crypto"
	"github.com/nayaccr/nyagallery/internal/tags"
)

const AlbumShareTokenPrefix = "nyal_"

// ---------- Share Groups & Invites ----------

type ShareGroup struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	OwnerUserID string    `json:"owner_user_id"`
	OwnerName   string    `json:"owner_name,omitempty"`
	MyRole      string    `json:"my_role,omitempty"`
	MemberCount int       `json:"member_count"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type ShareGroupMember struct {
	GroupID     string    `json:"group_id"`
	UserID      string    `json:"user_id"`
	Username    string    `json:"username"`
	DisplayName string    `json:"display_name"`
	AvatarURL   string    `json:"avatar_url,omitempty"`
	Role        string    `json:"role"` // owner | admin | member
	CreatedAt   time.Time `json:"created_at"`
}

type ShareGroupInvite struct {
	ID              string     `json:"id"`
	GroupID         string     `json:"group_id"`
	GroupName       string     `json:"group_name,omitempty"`
	InviterUserID   string     `json:"inviter_user_id,omitempty"`
	InviterUsername string     `json:"inviter_username,omitempty"`
	InviteeUserID   string     `json:"invitee_user_id"`
	InviteeUsername string     `json:"invitee_username,omitempty"`
	Role            string     `json:"role"`
	Status          string     `json:"status"` // pending | accepted | declined | revoked
	CreatedAt       time.Time  `json:"created_at"`
	RespondedAt     *time.Time `json:"responded_at,omitempty"`
}

type ShareGroupDetail struct {
	Group   ShareGroup         `json:"group"`
	Members []ShareGroupMember `json:"members"`
	Invites []ShareGroupInvite `json:"invites"`
}

func (s *Service) userGroupRole(ctx context.Context, groupID, userID string) (string, error) {
	var role string
	err := s.DB.QueryRow(ctx, `SELECT role FROM share_group_members WHERE group_id=$1 AND user_id=$2`, groupID, userID).Scan(&role)
	if err != nil {
		return "", err
	}
	return role, nil
}

func (s *Service) CreateGroup(ctx context.Context, actor auth.User, name, description string) (ShareGroup, error) {
	cleanName := strings.TrimSpace(name)
	if cleanName == "" || len([]rune(cleanName)) > 120 {
		return ShareGroup{}, errors.New("group name must be 1-120 characters")
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return ShareGroup{}, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return ShareGroup{}, err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx,
		`INSERT INTO share_groups(id, name, description, owner_user_id, created_at, updated_at) VALUES($1, $2, $3, $4, $5, $6)`,
		id, cleanName, strings.TrimSpace(description), actor.ID, nowStr, nowStr,
	); err != nil {
		return ShareGroup{}, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO share_group_members(group_id, user_id, role, created_at) VALUES($1, $2, 'owner', $3)`,
		id, actor.ID, nowStr,
	); err != nil {
		return ShareGroup{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ShareGroup{}, err
	}
	return ShareGroup{
		ID:          id,
		Name:        cleanName,
		Description: strings.TrimSpace(description),
		OwnerUserID: actor.ID,
		OwnerName:   actor.Username,
		MyRole:      "owner",
		MemberCount: 1,
		CreatedAt:   now,
		UpdatedAt:   now,
	}, nil
}

func (s *Service) ListUserGroups(ctx context.Context, actor auth.User) ([]ShareGroup, error) {
	var q string
	var args []any
	if actor.HasPermission("admin") {
		q = `SELECT g.id, g.name, g.description, g.owner_user_id, COALESCE(u.username, ''),
		            COALESCE((SELECT m.role FROM share_group_members m WHERE m.group_id = g.id AND m.user_id = $1), 'admin'),
		            (SELECT COUNT(*) FROM share_group_members m2 WHERE m2.group_id = g.id),
		            g.created_at, g.updated_at
		     FROM share_groups g
		     LEFT JOIN users u ON u.id = g.owner_user_id
		     ORDER BY g.updated_at DESC`
		args = []any{actor.ID}
	} else {
		q = `SELECT g.id, g.name, g.description, g.owner_user_id, COALESCE(u.username, ''),
		            m.role,
		            (SELECT COUNT(*) FROM share_group_members m2 WHERE m2.group_id = g.id),
		            g.created_at, g.updated_at
		     FROM share_groups g
		     JOIN share_group_members m ON m.group_id = g.id AND m.user_id = $1
		     LEFT JOIN users u ON u.id = g.owner_user_id
		     ORDER BY g.updated_at DESC`
		args = []any{actor.ID}
	}
	rows, err := s.DB.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ShareGroup{}
	for rows.Next() {
		var g ShareGroup
		var creRaw, updRaw string
		if err := rows.Scan(&g.ID, &g.Name, &g.Description, &g.OwnerUserID, &g.OwnerName, &g.MyRole, &g.MemberCount, &creRaw, &updRaw); err != nil {
			return nil, err
		}
		if t := parseNullableTime(creRaw); t != nil {
			g.CreatedAt = *t
		}
		if t := parseNullableTime(updRaw); t != nil {
			g.UpdatedAt = *t
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *Service) GetGroupDetail(ctx context.Context, groupID string, actor auth.User) (ShareGroupDetail, error) {
	var g ShareGroup
	var creRaw, updRaw string
	err := s.DB.QueryRow(ctx,
		`SELECT g.id, g.name, g.description, g.owner_user_id, COALESCE(u.username, ''), g.created_at, g.updated_at
		 FROM share_groups g LEFT JOIN users u ON u.id = g.owner_user_id WHERE g.id=$1`,
		groupID,
	).Scan(&g.ID, &g.Name, &g.Description, &g.OwnerUserID, &g.OwnerName, &creRaw, &updRaw)
	if err != nil {
		return ShareGroupDetail{}, err
	}
	if t := parseNullableTime(creRaw); t != nil {
		g.CreatedAt = *t
	}
	if t := parseNullableTime(updRaw); t != nil {
		g.UpdatedAt = *t
	}
	myRole, rErr := s.userGroupRole(ctx, groupID, actor.ID)
	if rErr != nil {
		if !actor.HasPermission("admin") {
			return ShareGroupDetail{}, ErrForbidden
		}
		myRole = "admin"
	}
	g.MyRole = myRole

	mRows, err := s.DB.Query(ctx,
		`SELECT m.group_id, m.user_id, u.username, COALESCE(u.display_name, u.username), COALESCE(p.avatar_path, ''), m.role, m.created_at
		 FROM share_group_members m
		 JOIN users u ON u.id = m.user_id
		 LEFT JOIN user_profiles p ON p.user_id = m.user_id
		 WHERE m.group_id=$1
		 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.username ASC`,
		groupID,
	)
	if err != nil {
		return ShareGroupDetail{}, err
	}
	members := []ShareGroupMember{}
	for mRows.Next() {
		var m ShareGroupMember
		var avPath, mCre string
		if sErr := mRows.Scan(&m.GroupID, &m.UserID, &m.Username, &m.DisplayName, &avPath, &m.Role, &mCre); sErr == nil {
			if strings.TrimSpace(avPath) != "" {
				m.AvatarURL = "/api/v1/users/" + url.PathEscape(m.UserID) + "/avatar"
			}
			if t := parseNullableTime(mCre); t != nil {
				m.CreatedAt = *t
			}
			members = append(members, m)
		}
	}
	mRows.Close()
	g.MemberCount = len(members)

	invites := []ShareGroupInvite{}
	iRows, iErr := s.DB.Query(ctx,
		`SELECT i.id, i.group_id, COALESCE(i.inviter_user_id, ''), COALESCE(u1.username, ''),
		        i.invitee_user_id, COALESCE(u2.username, ''), i.role, i.status, i.created_at, i.responded_at
		 FROM share_group_invites i
		 LEFT JOIN users u1 ON u1.id = i.inviter_user_id
		 LEFT JOIN users u2 ON u2.id = i.invitee_user_id
		 WHERE i.group_id=$1 AND i.status='pending'
		 ORDER BY i.created_at DESC`,
		groupID,
	)
	if iErr == nil {
		for iRows.Next() {
			var inv ShareGroupInvite
			var iCre string
			var iResp sql.NullString
			if sErr := iRows.Scan(&inv.ID, &inv.GroupID, &inv.InviterUserID, &inv.InviterUsername,
				&inv.InviteeUserID, &inv.InviteeUsername, &inv.Role, &inv.Status, &iCre, &iResp); sErr == nil {
				if t := parseNullableTime(iCre); t != nil {
					inv.CreatedAt = *t
				}
				inv.RespondedAt = parseNullableTime(iResp.String)
				invites = append(invites, inv)
			}
		}
		iRows.Close()
	}
	return ShareGroupDetail{Group: g, Members: members, Invites: invites}, nil
}

func (s *Service) DeleteGroup(ctx context.Context, groupID string, actor auth.User) error {
	var ownerID string
	if err := s.DB.QueryRow(ctx, `SELECT owner_user_id FROM share_groups WHERE id=$1`, groupID).Scan(&ownerID); err != nil {
		return err
	}
	if ownerID != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	_, err := s.DB.Exec(ctx, `DELETE FROM share_groups WHERE id=$1`, groupID)
	return err
}

func (s *Service) InviteGroupMember(ctx context.Context, groupID string, actor auth.User, targetUsername, role string) (ShareGroupInvite, error) {
	myRole, rErr := s.userGroupRole(ctx, groupID, actor.ID)
	if (rErr != nil || (myRole != "owner" && myRole != "admin")) && !actor.HasPermission("admin") {
		return ShareGroupInvite{}, ErrForbidden
	}
	cleanRole := strings.ToLower(strings.TrimSpace(role))
	if cleanRole != "admin" {
		cleanRole = "member"
	}
	var groupName string
	if err := s.DB.QueryRow(ctx, `SELECT name FROM share_groups WHERE id=$1`, groupID).Scan(&groupName); err != nil {
		return ShareGroupInvite{}, err
	}
	var targetID, targetUname string
	if err := s.DB.QueryRow(ctx, `SELECT id, username FROM users WHERE LOWER(username)=LOWER($1) AND status='active'`, strings.TrimSpace(targetUsername)).Scan(&targetID, &targetUname); err != nil {
		return ShareGroupInvite{}, errors.New("target user not found")
	}
	if _, err := s.userGroupRole(ctx, groupID, targetID); err == nil {
		return ShareGroupInvite{}, errors.New("user is already a member of this group")
	}
	var existingPending string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM share_group_invites WHERE group_id=$1 AND invitee_user_id=$2 AND status='pending'`, groupID, targetID).Scan(&existingPending); err == nil && existingPending != "" {
		return ShareGroupInvite{}, errors.New("an invite is already pending for this user")
	}

	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return ShareGroupInvite{}, err
	}
	now := time.Now().UTC()
	_, err = s.DB.Exec(ctx,
		`INSERT INTO share_group_invites(id, group_id, inviter_user_id, invitee_user_id, role, status, created_at)
		 VALUES($1, $2, $3, $4, $5, 'pending', $6)`,
		id, groupID, actor.ID, targetID, cleanRole, now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return ShareGroupInvite{}, err
	}
	_ = s.PushNotification(ctx, targetID, "group_invite",
		fmt.Sprintf("收到群组「%s」的加入邀请", groupName),
		fmt.Sprintf("%s 邀请你以 %s 身份加入群组", actor.Username, cleanRole),
		"/albums",
	)
	return ShareGroupInvite{
		ID:              id,
		GroupID:         groupID,
		GroupName:       groupName,
		InviterUserID:   actor.ID,
		InviterUsername: actor.Username,
		InviteeUserID:   targetID,
		InviteeUsername: targetUname,
		Role:            cleanRole,
		Status:          "pending",
		CreatedAt:       now,
	}, nil
}

func (s *Service) ListMyGroupInvites(ctx context.Context, userID string) ([]ShareGroupInvite, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT i.id, i.group_id, g.name, COALESCE(i.inviter_user_id, ''), COALESCE(u1.username, ''),
		        i.invitee_user_id, i.role, i.status, i.created_at
		 FROM share_group_invites i
		 JOIN share_groups g ON g.id = i.group_id
		 LEFT JOIN users u1 ON u1.id = i.inviter_user_id
		 WHERE i.invitee_user_id=$1 AND i.status='pending'
		 ORDER BY i.created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ShareGroupInvite{}
	for rows.Next() {
		var inv ShareGroupInvite
		var cre string
		if err := rows.Scan(&inv.ID, &inv.GroupID, &inv.GroupName, &inv.InviterUserID, &inv.InviterUsername,
			&inv.InviteeUserID, &inv.Role, &inv.Status, &cre); err != nil {
			return nil, err
		}
		if t := parseNullableTime(cre); t != nil {
			inv.CreatedAt = *t
		}
		out = append(out, inv)
	}
	return out, rows.Err()
}

func (s *Service) RespondGroupInvite(ctx context.Context, inviteID string, actor auth.User, accept bool) error {
	var groupID, inviteeID, role, status string
	err := s.DB.QueryRow(ctx, `SELECT group_id, invitee_user_id, role, status FROM share_group_invites WHERE id=$1`, inviteID).Scan(&groupID, &inviteeID, &role, &status)
	if err != nil {
		return err
	}
	if inviteeID != actor.ID {
		return ErrForbidden
	}
	if status != "pending" {
		return errors.New("invite has already been handled")
	}
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	nextStatus := "declined"
	if accept {
		nextStatus = "accepted"
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE share_group_invites SET status=$1, responded_at=$2 WHERE id=$3`, nextStatus, nowStr, inviteID); err != nil {
		return err
	}
	if accept {
		if _, err := tx.Exec(ctx,
			`INSERT INTO share_group_members(group_id, user_id, role, created_at) VALUES($1, $2, $3, $4)
			 ON CONFLICT(group_id, user_id) DO UPDATE SET role=EXCLUDED.role`,
			groupID, actor.ID, role, nowStr,
		); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Service) UpdateGroupMemberRole(ctx context.Context, groupID, targetUserID, nextRole string, actor auth.User) error {
	myRole, rErr := s.userGroupRole(ctx, groupID, actor.ID)
	if (rErr != nil || (myRole != "owner" && myRole != "admin")) && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	targetRole, err := s.userGroupRole(ctx, groupID, targetUserID)
	if err != nil {
		return err
	}
	if targetRole == "owner" {
		return errors.New("cannot change role of group owner")
	}
	cleanRole := strings.ToLower(strings.TrimSpace(nextRole))
	if cleanRole != "admin" && cleanRole != "member" {
		return errors.New("role must be admin or member")
	}
	_, err = s.DB.Exec(ctx, `UPDATE share_group_members SET role=$1 WHERE group_id=$2 AND user_id=$3`, cleanRole, groupID, targetUserID)
	return err
}

func (s *Service) RemoveGroupMember(ctx context.Context, groupID, targetUserID string, actor auth.User) error {
	targetRole, err := s.userGroupRole(ctx, groupID, targetUserID)
	if err != nil {
		return err
	}
	if targetRole == "owner" {
		return errors.New("cannot remove group owner; delete the group instead")
	}
	if targetUserID != actor.ID && !actor.HasPermission("admin") {
		myRole, rErr := s.userGroupRole(ctx, groupID, actor.ID)
		if rErr != nil || (myRole != "owner" && myRole != "admin") {
			return ErrForbidden
		}
	}
	_, err = s.DB.Exec(ctx, `DELETE FROM share_group_members WHERE group_id=$1 AND user_id=$2`, groupID, targetUserID)
	return err
}

// ---------- Shared Albums & Group ACL ----------

type Album struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Description   string    `json:"description"`
	OwnerUserID   string    `json:"owner_user_id"`
	OwnerName     string    `json:"owner_name,omitempty"`
	CoverAssetKey string    `json:"cover_asset_key,omitempty"`
	CoverThumbURL string    `json:"cover_thumb_url,omitempty"`
	Visibility    string    `json:"visibility"` // private | public
	AssetCount    int       `json:"asset_count"`
	Permission    string    `json:"permission"` // owner | edit | upload | view
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

type AlbumACLItem struct {
	AlbumID    string `json:"album_id"`
	GroupID    string `json:"group_id"`
	GroupName  string `json:"group_name"`
	Permission string `json:"permission"` // view | edit | upload
}

type AlbumShareLinkItem struct {
	ID          string     `json:"id"`
	TokenPrefix string     `json:"token_prefix"`
	AlbumID     string     `json:"album_id"`
	CreatedBy   string     `json:"created_by,omitempty"`
	HasPassword bool       `json:"has_password"`
	MaxUses     int        `json:"max_uses"`
	AccessCount int        `json:"access_count"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
}

type AlbumDetail struct {
	Album      Album                `json:"album"`
	Assets     []AssetView          `json:"assets"`
	ACL        []AlbumACLItem       `json:"acl"`
	ShareLinks []AlbumShareLinkItem `json:"share_links"`
}

type AlbumShareResolved struct {
	Link   AlbumShareLinkItem `json:"link"`
	Album  Album              `json:"album"`
	Assets []AssetView        `json:"assets"`
}

func permRank(p string) int {
	switch p {
	case "owner":
		return 4
	case "edit":
		return 3
	case "upload":
		return 2
	case "view":
		return 1
	default:
		return 0
	}
}

func (s *Service) resolveAlbumPermission(ctx context.Context, albumID string, ownerID, visibility string, viewer *auth.User) string {
	if viewer != nil {
		if viewer.ID == ownerID || viewer.HasPermission("admin") {
			return "owner"
		}
		rows, err := s.DB.Query(ctx,
			`SELECT acl.permission
			 FROM album_group_acl acl
			 JOIN share_group_members m ON m.group_id = acl.group_id
			 WHERE acl.album_id=$1 AND m.user_id=$2`,
			albumID, viewer.ID,
		)
		best := ""
		if err == nil {
			for rows.Next() {
				var p string
				if rows.Scan(&p) == nil && permRank(p) > permRank(best) {
					best = p
				}
			}
			rows.Close()
		}
		if best != "" {
			return best
		}
	}
	if visibility == "public" {
		return "view"
	}
	return ""
}

func (s *Service) CreateAlbum(ctx context.Context, actor auth.User, name, description, visibility string) (Album, error) {
	cleanName := strings.TrimSpace(name)
	if cleanName == "" || len([]rune(cleanName)) > 120 {
		return Album{}, errors.New("album name must be 1-120 characters")
	}
	vis := strings.ToLower(strings.TrimSpace(visibility))
	if vis != "public" {
		vis = "private"
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return Album{}, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx,
		`INSERT INTO albums(id, name, description, owner_user_id, cover_asset_key, visibility, created_at, updated_at)
		 VALUES($1, $2, $3, $4, '', $5, $6, $7)`,
		id, cleanName, strings.TrimSpace(description), actor.ID, vis, nowStr, nowStr,
	)
	if err != nil {
		return Album{}, err
	}
	return Album{
		ID:          id,
		Name:        cleanName,
		Description: strings.TrimSpace(description),
		OwnerUserID: actor.ID,
		OwnerName:   actor.Username,
		Visibility:  vis,
		AssetCount:  0,
		Permission:  "owner",
		CreatedAt:   now,
		UpdatedAt:   now,
	}, nil
}

func (s *Service) ListAlbums(ctx context.Context, viewer *auth.User) ([]Album, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT a.id, a.name, a.description, a.owner_user_id, COALESCE(u.username, ''),
		        a.cover_asset_key, a.visibility,
		        (SELECT COUNT(*) FROM album_assets aa JOIN assets ast ON ast.asset_key=aa.asset_key
		          WHERE aa.album_id=a.id AND (ast.deletion_status IS NULL OR ast.deletion_status='')),
		        COALESCE((SELECT aa2.asset_key FROM album_assets aa2 JOIN assets ast2 ON ast2.asset_key=aa2.asset_key
		          WHERE aa2.album_id=a.id AND (ast2.deletion_status IS NULL OR ast2.deletion_status='')
		          ORDER BY aa2.sort_order ASC, aa2.added_at DESC LIMIT 1), ''),
		        a.created_at, a.updated_at
		 FROM albums a
		 LEFT JOIN users u ON u.id = a.owner_user_id
		 ORDER BY a.updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Album{}
	for rows.Next() {
		var al Album
		var firstKey, cre, upd string
		if err := rows.Scan(&al.ID, &al.Name, &al.Description, &al.OwnerUserID, &al.OwnerName,
			&al.CoverAssetKey, &al.Visibility, &al.AssetCount, &firstKey, &cre, &upd); err != nil {
			return nil, err
		}
		perm := s.resolveAlbumPermission(ctx, al.ID, al.OwnerUserID, al.Visibility, viewer)
		if perm == "" {
			continue
		}
		al.Permission = perm
		cover := al.CoverAssetKey
		if cover == "" {
			cover = firstKey
		}
		if cover != "" {
			al.CoverThumbURL = fmt.Sprintf("/api/v1/assets/%s/file?variant=thumb", url.PathEscape(cover))
		}
		if t := parseNullableTime(cre); t != nil {
			al.CreatedAt = *t
		}
		if t := parseNullableTime(upd); t != nil {
			al.UpdatedAt = *t
		}
		out = append(out, al)
	}
	return out, rows.Err()
}

func (s *Service) loadAlbumAssets(ctx context.Context, albumID string, viewer *auth.User, safeOnly bool) ([]AssetView, error) {
	rows, err := s.DB.Query(ctx,
		fmt.Sprintf(
			`SELECT %s FROM album_assets aa
			 JOIN assets a ON a.asset_key = aa.asset_key
			 WHERE aa.album_id=$1 AND (a.deletion_status IS NULL OR a.deletion_status='')
			 ORDER BY aa.sort_order ASC, aa.added_at DESC`,
			assetSelectColumns,
		),
		albumID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []AssetView{}
	keys := []string{}
	for rows.Next() {
		v, err := scanAssetRow(rows)
		if err != nil {
			return nil, err
		}
		if safeOnly && (v.AgeRating == "r18" || v.AgeRating == "r18g") {
			continue
		}
		if viewer != nil {
			if !viewer.Preferences.ShowR18 && v.AgeRating == "r18" {
				continue
			}
			if !viewer.Preferences.ShowR18G && v.AgeRating == "r18g" {
				continue
			}
		} else if !safeOnly && (v.AgeRating == "r18" || v.AgeRating == "r18g") {
			continue
		}
		items = append(items, v)
		keys = append(keys, v.AssetKey)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if tagMap, tErr := s.loadTagsForAssets(ctx, keys); tErr == nil {
		for i := range items {
			items[i].DerivedTags = tags.SortTagNames(tagMap[items[i].AssetKey])
		}
	}
	return items, nil
}

func (s *Service) GetAlbumDetail(ctx context.Context, albumID string, viewer *auth.User) (AlbumDetail, error) {
	var al Album
	var cre, upd string
	err := s.DB.QueryRow(ctx,
		`SELECT a.id, a.name, a.description, a.owner_user_id, COALESCE(u.username, ''), a.cover_asset_key, a.visibility, a.created_at, a.updated_at
		 FROM albums a LEFT JOIN users u ON u.id = a.owner_user_id WHERE a.id=$1`,
		albumID,
	).Scan(&al.ID, &al.Name, &al.Description, &al.OwnerUserID, &al.OwnerName, &al.CoverAssetKey, &al.Visibility, &cre, &upd)
	if err != nil {
		return AlbumDetail{}, err
	}
	perm := s.resolveAlbumPermission(ctx, al.ID, al.OwnerUserID, al.Visibility, viewer)
	if perm == "" {
		return AlbumDetail{}, ErrForbidden
	}
	al.Permission = perm
	if t := parseNullableTime(cre); t != nil {
		al.CreatedAt = *t
	}
	if t := parseNullableTime(upd); t != nil {
		al.UpdatedAt = *t
	}
	assets, err := s.loadAlbumAssets(ctx, albumID, viewer, false)
	if err != nil {
		return AlbumDetail{}, err
	}
	al.AssetCount = len(assets)
	cover := al.CoverAssetKey
	if cover == "" && len(assets) > 0 {
		cover = assets[0].AssetKey
	}
	if cover != "" {
		al.CoverThumbURL = fmt.Sprintf("/api/v1/assets/%s/file?variant=thumb", url.PathEscape(cover))
	}

	aclList := []AlbumACLItem{}
	shareLinks := []AlbumShareLinkItem{}
	if perm == "owner" {
		aRows, aErr := s.DB.Query(ctx,
			`SELECT acl.album_id, acl.group_id, g.name, acl.permission
			 FROM album_group_acl acl JOIN share_groups g ON g.id = acl.group_id
			 WHERE acl.album_id=$1 ORDER BY g.name ASC`,
			albumID,
		)
		if aErr == nil {
			for aRows.Next() {
				var it AlbumACLItem
				if aRows.Scan(&it.AlbumID, &it.GroupID, &it.GroupName, &it.Permission) == nil {
					aclList = append(aclList, it)
				}
			}
			aRows.Close()
		}
		lRows, lErr := s.DB.Query(ctx,
			`SELECT id, token_prefix, album_id, COALESCE(created_by, ''), password_hash, max_uses, access_count, expires_at, revoked_at, created_at
			 FROM album_share_links WHERE album_id=$1 ORDER BY created_at DESC`,
			albumID,
		)
		if lErr == nil {
			for lRows.Next() {
				var sl AlbumShareLinkItem
				var pwHash string
				var expRaw, revRaw, creRaw sql.NullString
				if lRows.Scan(&sl.ID, &sl.TokenPrefix, &sl.AlbumID, &sl.CreatedBy, &pwHash,
					&sl.MaxUses, &sl.AccessCount, &expRaw, &revRaw, &creRaw) == nil {
					sl.HasPassword = pwHash != ""
					sl.ExpiresAt = parseNullableTime(expRaw.String)
					sl.RevokedAt = parseNullableTime(revRaw.String)
					if t := parseNullableTime(creRaw.String); t != nil {
						sl.CreatedAt = *t
					}
					shareLinks = append(shareLinks, sl)
				}
			}
			lRows.Close()
		}
	}
	return AlbumDetail{Album: al, Assets: assets, ACL: aclList, ShareLinks: shareLinks}, nil
}

func (s *Service) UpdateAlbum(ctx context.Context, albumID string, actor auth.User, name, description, visibility, coverKey *string) (Album, error) {
	detail, err := s.GetAlbumDetail(ctx, albumID, &actor)
	if err != nil {
		return Album{}, err
	}
	if permRank(detail.Album.Permission) < permRank("edit") {
		return Album{}, ErrForbidden
	}
	al := detail.Album
	if name != nil && strings.TrimSpace(*name) != "" {
		al.Name = strings.TrimSpace(*name)
	}
	if description != nil {
		al.Description = strings.TrimSpace(*description)
	}
	if visibility != nil {
		v := strings.ToLower(strings.TrimSpace(*visibility))
		if v == "public" || v == "private" {
			al.Visibility = v
		}
	}
	if coverKey != nil {
		al.CoverAssetKey = strings.TrimSpace(*coverKey)
	}
	now := time.Now().UTC()
	_, err = s.DB.Exec(ctx,
		`UPDATE albums SET name=$1, description=$2, visibility=$3, cover_asset_key=$4, updated_at=$5 WHERE id=$6`,
		al.Name, al.Description, al.Visibility, al.CoverAssetKey, now.Format(time.RFC3339Nano), albumID,
	)
	if err != nil {
		return Album{}, err
	}
	al.UpdatedAt = now
	return al, nil
}

func (s *Service) DeleteAlbum(ctx context.Context, albumID string, actor auth.User) error {
	var ownerID string
	if err := s.DB.QueryRow(ctx, `SELECT owner_user_id FROM albums WHERE id=$1`, albumID).Scan(&ownerID); err != nil {
		return err
	}
	if ownerID != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	_, err := s.DB.Exec(ctx, `DELETE FROM albums WHERE id=$1`, albumID)
	return err
}

func (s *Service) AddAlbumAssets(ctx context.Context, albumID string, assetKeys []string, actor auth.User) (int, error) {
	detail, err := s.GetAlbumDetail(ctx, albumID, &actor)
	if err != nil {
		return 0, err
	}
	if permRank(detail.Album.Permission) < permRank("upload") {
		return 0, ErrForbidden
	}
	if len(assetKeys) > 500 {
		return 0, errors.New("at most 500 assets can be added per batch")
	}
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	added := 0
	for i, raw := range assetKeys {
		k := strings.TrimSpace(raw)
		if k == "" {
			continue
		}
		if _, err := s.GetAsset(ctx, k); err != nil {
			continue
		}
		res, err := s.DB.Exec(ctx,
			`INSERT INTO album_assets(album_id, asset_key, sort_order, added_at) VALUES($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
			albumID, k, detail.Album.AssetCount+i, nowStr,
		)
		if err == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				added++
			}
		}
	}
	_, _ = s.DB.Exec(ctx, `UPDATE albums SET updated_at=$1 WHERE id=$2`, nowStr, albumID)
	return added, nil
}

func (s *Service) RemoveAlbumAsset(ctx context.Context, albumID, assetKey string, actor auth.User) error {
	detail, err := s.GetAlbumDetail(ctx, albumID, &actor)
	if err != nil {
		return err
	}
	if permRank(detail.Album.Permission) < permRank("edit") {
		return ErrForbidden
	}
	_, err = s.DB.Exec(ctx, `DELETE FROM album_assets WHERE album_id=$1 AND asset_key=$2`, albumID, assetKey)
	return err
}

func (s *Service) SetAlbumGroupACL(ctx context.Context, albumID, groupID, permission string, actor auth.User) error {
	var ownerID string
	if err := s.DB.QueryRow(ctx, `SELECT owner_user_id FROM albums WHERE id=$1`, albumID).Scan(&ownerID); err != nil {
		return err
	}
	if ownerID != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	p := strings.ToLower(strings.TrimSpace(permission))
	if p != "view" && p != "edit" && p != "upload" {
		return errors.New("permission must be view, upload, or edit")
	}
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.DB.Exec(ctx,
		`INSERT INTO album_group_acl(album_id, group_id, permission, created_at) VALUES($1, $2, $3, $4)
		 ON CONFLICT(album_id, group_id) DO UPDATE SET permission=EXCLUDED.permission`,
		albumID, groupID, p, nowStr,
	)
	return err
}

func (s *Service) RemoveAlbumGroupACL(ctx context.Context, albumID, groupID string, actor auth.User) error {
	var ownerID string
	if err := s.DB.QueryRow(ctx, `SELECT owner_user_id FROM albums WHERE id=$1`, albumID).Scan(&ownerID); err != nil {
		return err
	}
	if ownerID != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	_, err := s.DB.Exec(ctx, `DELETE FROM album_group_acl WHERE album_id=$1 AND group_id=$2`, albumID, groupID)
	return err
}

func (s *Service) CreateAlbumShareLink(ctx context.Context, box *appcrypto.Box, albumID string, actor auth.User, password string, expireDays, maxUses int) (string, AlbumShareLinkItem, error) {
	var ownerID string
	if err := s.DB.QueryRow(ctx, `SELECT owner_user_id FROM albums WHERE id=$1`, albumID).Scan(&ownerID); err != nil {
		return "", AlbumShareLinkItem{}, err
	}
	if ownerID != actor.ID && !actor.HasPermission("admin") {
		return "", AlbumShareLinkItem{}, ErrForbidden
	}
	rawRand, err := appcrypto.RandomToken(20)
	if err != nil {
		return "", AlbumShareLinkItem{}, err
	}
	token := AlbumShareTokenPrefix + rawRand
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return "", AlbumShareLinkItem{}, err
	}
	prefix := token[:min(14, len(token))]
	var pwHash string
	if pw := strings.TrimSpace(password); pw != "" {
		pwHash, err = auth.HashPassword(pw)
		if err != nil {
			return "", AlbumShareLinkItem{}, err
		}
	}
	if maxUses < 0 {
		maxUses = 0
	}
	now := time.Now().UTC()
	var exp *time.Time
	if expireDays > 0 {
		t := now.AddDate(0, 0, expireDays)
		exp = &t
	}
	_, err = s.DB.Exec(ctx,
		`INSERT INTO album_share_links(id, token_hash, token_prefix, album_id, created_by, password_hash, max_uses, access_count, expires_at, created_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7, 0, $8, $9)`,
		id, box.Digest([]byte(token)), prefix, albumID, actor.ID, pwHash, maxUses, formatNullableTime(exp), now.Format(time.RFC3339Nano),
	)
	if err != nil {
		return "", AlbumShareLinkItem{}, err
	}
	return token, AlbumShareLinkItem{
		ID:          id,
		TokenPrefix: prefix,
		AlbumID:     albumID,
		CreatedBy:   actor.ID,
		HasPassword: pwHash != "",
		MaxUses:     maxUses,
		ExpiresAt:   exp,
		CreatedAt:   now,
	}, nil
}

func (s *Service) RevokeAlbumShareLink(ctx context.Context, id string, actor auth.User) error {
	var createdBy string
	if err := s.DB.QueryRow(ctx, `SELECT COALESCE(created_by, '') FROM album_share_links WHERE id=$1`, id).Scan(&createdBy); err != nil {
		return err
	}
	if createdBy != actor.ID && !actor.HasPermission("admin") {
		return ErrForbidden
	}
	_, err := s.DB.Exec(ctx, `UPDATE album_share_links SET revoked_at=$1 WHERE id=$2`, time.Now().UTC().Format(time.RFC3339Nano), id)
	return err
}

func (s *Service) ResolveAlbumShareLink(ctx context.Context, box *appcrypto.Box, token, password string, incrementCount bool) (AlbumShareResolved, error) {
	if strings.TrimSpace(token) == "" {
		return AlbumShareResolved{}, ErrShareInvalid
	}
	var sl AlbumShareLinkItem
	var pwHash string
	var expRaw, revRaw, creRaw sql.NullString
	err := s.DB.QueryRow(ctx,
		`SELECT id, token_prefix, album_id, COALESCE(created_by, ''), password_hash, max_uses, access_count, expires_at, revoked_at, created_at
		 FROM album_share_links WHERE token_hash=$1`,
		box.Digest([]byte(strings.TrimSpace(token))),
	).Scan(&sl.ID, &sl.TokenPrefix, &sl.AlbumID, &sl.CreatedBy, &pwHash,
		&sl.MaxUses, &sl.AccessCount, &expRaw, &revRaw, &creRaw)
	if err != nil {
		return AlbumShareResolved{}, ErrShareInvalid
	}
	sl.HasPassword = pwHash != ""
	sl.ExpiresAt = parseNullableTime(expRaw.String)
	sl.RevokedAt = parseNullableTime(revRaw.String)
	if t := parseNullableTime(creRaw.String); t != nil {
		sl.CreatedAt = *t
	}
	if sl.RevokedAt != nil || (sl.ExpiresAt != nil && time.Now().UTC().After(*sl.ExpiresAt)) {
		return AlbumShareResolved{}, ErrShareInvalid
	}
	if sl.MaxUses > 0 {
		if incrementCount && sl.AccessCount >= sl.MaxUses {
			return AlbumShareResolved{}, ErrShareInvalid
		}
		if !incrementCount && sl.AccessCount > sl.MaxUses {
			return AlbumShareResolved{}, ErrShareInvalid
		}
	}
	if pwHash != "" {
		if strings.TrimSpace(password) == "" {
			return AlbumShareResolved{}, ErrSharePasswordRequired
		}
		if !auth.VerifyPassword(pwHash, strings.TrimSpace(password)) {
			return AlbumShareResolved{}, ErrShareWrongPassword
		}
	}

	var al Album
	var cre, upd string
	if err := s.DB.QueryRow(ctx,
		`SELECT a.id, a.name, a.description, a.owner_user_id, COALESCE(u.username, ''), a.cover_asset_key, a.visibility, a.created_at, a.updated_at
		 FROM albums a LEFT JOIN users u ON u.id = a.owner_user_id WHERE a.id=$1`,
		sl.AlbumID,
	).Scan(&al.ID, &al.Name, &al.Description, &al.OwnerUserID, &al.OwnerName, &al.CoverAssetKey, &al.Visibility, &cre, &upd); err != nil {
		return AlbumShareResolved{}, ErrShareInvalid
	}
	if t := parseNullableTime(cre); t != nil {
		al.CreatedAt = *t
	}
	if t := parseNullableTime(upd); t != nil {
		al.UpdatedAt = *t
	}
	assets, err := s.loadAlbumAssets(ctx, al.ID, nil, true)
	if err != nil {
		return AlbumShareResolved{}, err
	}
	al.AssetCount = len(assets)
	if incrementCount {
		_, _ = s.DB.Exec(ctx, `UPDATE album_share_links SET access_count = access_count + 1 WHERE id=$1`, sl.ID)
		sl.AccessCount++
	}
	return AlbumShareResolved{Link: sl, Album: al, Assets: assets}, nil
}

// ---------- Personal Short Links / Share Links Overview & Short Link Editing ----------

func (s *Service) ListUserShortLinks(ctx context.Context, actor auth.User) ([]ShortLinkItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, slug, asset_key, COALESCE(created_by, ''), access_count, expires_at, revoked_at, created_at
		 FROM short_links WHERE created_by=$1 ORDER BY created_at DESC LIMIT 200`,
		actor.ID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ShortLinkItem{}
	for rows.Next() {
		var item ShortLinkItem
		var expRaw, revRaw, creRaw sql.NullString
		if err := rows.Scan(&item.ID, &item.Slug, &item.AssetKey, &item.CreatedBy, &item.AccessCount, &expRaw, &revRaw, &creRaw); err != nil {
			return nil, err
		}
		item.ExpiresAt = parseNullableTime(expRaw.String)
		item.RevokedAt = parseNullableTime(revRaw.String)
		if t := parseNullableTime(creRaw.String); t != nil {
			item.CreatedAt = *t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) UpdateShortLink(ctx context.Context, id string, actor auth.User, newSlug *string, expireDays *int) (ShortLinkItem, error) {
	var item ShortLinkItem
	var expRaw, revRaw, creRaw sql.NullString
	err := s.DB.QueryRow(ctx,
		`SELECT id, slug, asset_key, COALESCE(created_by, ''), access_count, expires_at, revoked_at, created_at
		 FROM short_links WHERE id=$1`,
		id,
	).Scan(&item.ID, &item.Slug, &item.AssetKey, &item.CreatedBy, &item.AccessCount, &expRaw, &revRaw, &creRaw)
	if err != nil {
		return ShortLinkItem{}, err
	}
	if item.CreatedBy != actor.ID && !actor.HasPermission("admin") {
		return ShortLinkItem{}, ErrForbidden
	}
	item.ExpiresAt = parseNullableTime(expRaw.String)
	item.RevokedAt = parseNullableTime(revRaw.String)
	if t := parseNullableTime(creRaw.String); t != nil {
		item.CreatedAt = *t
	}
	if newSlug != nil {
		slug := strings.TrimSpace(*newSlug)
		if !slugPattern.MatchString(slug) {
			return ShortLinkItem{}, errors.New("slug must be 2-64 characters of A-Z, a-z, 0-9, -, or _")
		}
		item.Slug = slug
	}
	if expireDays != nil {
		if *expireDays <= 0 {
			item.ExpiresAt = nil
		} else {
			t := time.Now().UTC().AddDate(0, 0, *expireDays)
			item.ExpiresAt = &t
		}
	}
	if _, err := s.DB.Exec(ctx, `UPDATE short_links SET slug=$1, expires_at=$2 WHERE id=$3`, item.Slug, formatNullableTime(item.ExpiresAt), id); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return ShortLinkItem{}, errors.New("short link slug already exists")
		}
		return ShortLinkItem{}, err
	}
	return item, nil
}

func (s *Service) ListUserShareLinks(ctx context.Context, actor auth.User) ([]ShareLinkItem, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, token_prefix, asset_key, COALESCE(created_by, ''), password_hash, max_uses, access_count, expires_at, revoked_at, created_at
		 FROM share_links WHERE created_by=$1 ORDER BY created_at DESC LIMIT 200`,
		actor.ID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ShareLinkItem{}
	for rows.Next() {
		var item ShareLinkItem
		var pwHash string
		var expRaw, revRaw, creRaw sql.NullString
		if err := rows.Scan(&item.ID, &item.TokenPrefix, &item.AssetKey, &item.CreatedBy, &pwHash,
			&item.MaxUses, &item.AccessCount, &expRaw, &revRaw, &creRaw); err != nil {
			return nil, err
		}
		item.HasPassword = pwHash != ""
		item.ExpiresAt = parseNullableTime(expRaw.String)
		item.RevokedAt = parseNullableTime(revRaw.String)
		if t := parseNullableTime(creRaw.String); t != nil {
			item.CreatedAt = *t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// ---------- Saved Timeline Views ----------

type TimelineView struct {
	ID          string    `json:"id"`
	UserID      string    `json:"user_id"`
	Name        string    `json:"name"`
	Query       string    `json:"query"`
	TimeField   string    `json:"time_field"`
	Granularity string    `json:"granularity"`
	AfterDate   string    `json:"after_date,omitempty"`
	BeforeDate  string    `json:"before_date,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
}

func (s *Service) ListTimelineViews(ctx context.Context, userID string) ([]TimelineView, error) {
	rows, err := s.DB.Query(ctx,
		`SELECT id, user_id, name, query, time_field, granularity, after_date, before_date, created_at
		 FROM timeline_views WHERE user_id=$1 ORDER BY created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TimelineView{}
	for rows.Next() {
		var v TimelineView
		var cre string
		if err := rows.Scan(&v.ID, &v.UserID, &v.Name, &v.Query, &v.TimeField, &v.Granularity, &v.AfterDate, &v.BeforeDate, &cre); err != nil {
			return nil, err
		}
		if t := parseNullableTime(cre); t != nil {
			v.CreatedAt = *t
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Service) SaveTimelineView(ctx context.Context, userID string, v TimelineView) (TimelineView, error) {
	name := strings.TrimSpace(v.Name)
	if name == "" || len([]rune(name)) > 100 {
		return TimelineView{}, errors.New("view name must be 1-100 characters")
	}
	gran := strings.ToLower(strings.TrimSpace(v.Granularity))
	if gran != "day" && gran != "month" && gran != "year" {
		gran = "day"
	}
	tf := strings.TrimSpace(v.TimeField)
	if tf == "" {
		tf = "ingested_at"
	}
	id, err := appcrypto.RandomToken(12)
	if err != nil {
		return TimelineView{}, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	_, err = s.DB.Exec(ctx,
		`INSERT INTO timeline_views(id, user_id, name, query, time_field, granularity, after_date, before_date, created_at, updated_at)
		 VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
		id, userID, name, strings.TrimSpace(v.Query), tf, gran, strings.TrimSpace(v.AfterDate), strings.TrimSpace(v.BeforeDate), nowStr, nowStr,
	)
	if err != nil {
		return TimelineView{}, err
	}
	return TimelineView{
		ID:          id,
		UserID:      userID,
		Name:        name,
		Query:       strings.TrimSpace(v.Query),
		TimeField:   tf,
		Granularity: gran,
		AfterDate:   strings.TrimSpace(v.AfterDate),
		BeforeDate:  strings.TrimSpace(v.BeforeDate),
		CreatedAt:   now,
	}, nil
}

func (s *Service) DeleteTimelineView(ctx context.Context, userID, id string) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM timeline_views WHERE id=$1 AND user_id=$2`, id, userID)
	return err
}
