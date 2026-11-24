-- +goose Up
-- Phase 6 schema: share groups, group invites, shared albums with group ACL & public links,
-- saved timeline views, and persistent batch import jobs.

CREATE TABLE IF NOT EXISTS share_groups (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_share_groups_owner ON share_groups(owner_user_id);

CREATE TABLE IF NOT EXISTS share_group_members (
    group_id VARCHAR(64) NOT NULL REFERENCES share_groups(id) ON DELETE CASCADE,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(24) NOT NULL DEFAULT 'member',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_share_group_members_user ON share_group_members(user_id);

CREATE TABLE IF NOT EXISTS share_group_invites (
    id VARCHAR(64) PRIMARY KEY,
    group_id VARCHAR(64) NOT NULL REFERENCES share_groups(id) ON DELETE CASCADE,
    inviter_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    invitee_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(24) NOT NULL DEFAULT 'member',
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_share_group_invites_invitee ON share_group_invites(invitee_user_id, status);
CREATE INDEX IF NOT EXISTS idx_share_group_invites_group ON share_group_invites(group_id);

CREATE TABLE IF NOT EXISTS albums (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cover_asset_key VARCHAR(255) NOT NULL DEFAULT '',
    visibility VARCHAR(24) NOT NULL DEFAULT 'private',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_albums_owner ON albums(owner_user_id);

CREATE TABLE IF NOT EXISTS album_assets (
    album_id VARCHAR(64) NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    asset_key VARCHAR(255) NOT NULL REFERENCES assets(asset_key) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    added_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (album_id, asset_key)
);
CREATE INDEX IF NOT EXISTS idx_album_assets_album ON album_assets(album_id, sort_order);

CREATE TABLE IF NOT EXISTS album_group_acl (
    album_id VARCHAR(64) NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    group_id VARCHAR(64) NOT NULL REFERENCES share_groups(id) ON DELETE CASCADE,
    permission VARCHAR(24) NOT NULL DEFAULT 'view',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (album_id, group_id)
);
CREATE INDEX IF NOT EXISTS idx_album_group_acl_group ON album_group_acl(group_id);

CREATE TABLE IF NOT EXISTS album_share_links (
    id VARCHAR(64) PRIMARY KEY,
    token_hash VARCHAR(128) NOT NULL UNIQUE,
    token_prefix VARCHAR(32) NOT NULL DEFAULT '',
    album_id VARCHAR(64) NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    created_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    password_hash TEXT NOT NULL DEFAULT '',
    max_uses INTEGER NOT NULL DEFAULT 0,
    access_count INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_album_share_links_album ON album_share_links(album_id, created_at);

CREATE TABLE IF NOT EXISTS timeline_views (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    query TEXT NOT NULL DEFAULT '',
    time_field VARCHAR(32) NOT NULL DEFAULT 'ingested_at',
    granularity VARCHAR(16) NOT NULL DEFAULT 'day',
    after_date VARCHAR(64) NOT NULL DEFAULT '',
    before_date VARCHAR(64) NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_timeline_views_user ON timeline_views(user_id, created_at);

CREATE TABLE IF NOT EXISTS import_jobs (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    source_type VARCHAR(32) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    config_json TEXT NOT NULL DEFAULT '{}',
    total_items INTEGER NOT NULL DEFAULT 0,
    processed_items INTEGER NOT NULL DEFAULT 0,
    imported_items INTEGER NOT NULL DEFAULT 0,
    skipped_items INTEGER NOT NULL DEFAULT 0,
    failed_items INTEGER NOT NULL DEFAULT 0,
    checkpoint INTEGER NOT NULL DEFAULT 0,
    error_message TEXT NOT NULL DEFAULT '',
    failed_items_json TEXT NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_import_jobs_status ON import_jobs(status, created_at);
