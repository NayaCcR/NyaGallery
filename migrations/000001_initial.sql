-- +goose Up
-- Platform-neutral initial schema for NyaGallery Go Core.
-- Supports PostgreSQL, SQLite, and MySQL via internal/database TransformMigration.

CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'viewer',
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    display_name VARCHAR(128) NOT NULL DEFAULT '',
    preferences_json JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE,
    csrf_hash BYTEA NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS api_tokens (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL DEFAULT '',
    token_prefix VARCHAR(32) NOT NULL,
    token_hash BYTEA NOT NULL UNIQUE,
    scopes_json JSONB,
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens(user_id);

CREATE TABLE IF NOT EXISTS invite_codes (
    id VARCHAR(64) PRIMARY KEY,
    code_hash BYTEA NOT NULL UNIQUE,
    role VARCHAR(32) NOT NULL DEFAULT 'viewer',
    created_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    max_uses INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS assets (
    asset_key VARCHAR(255) PRIMARY KEY,
    source VARCHAR(64) NOT NULL,
    source_id VARCHAR(255) NOT NULL,
    page_index INTEGER,
    title TEXT NOT NULL DEFAULT '',
    artist_id VARCHAR(128) NOT NULL DEFAULT '',
    artist_name VARCHAR(255) NOT NULL DEFAULT '',
    original_url TEXT NOT NULL DEFAULT '',
    original_filename TEXT NOT NULL DEFAULT '',
    original_path TEXT NOT NULL,
    metadata_group_key VARCHAR(255) NOT NULL,
    storage_strategy VARCHAR(64) NOT NULL DEFAULT 'local',
    file_sha256 VARCHAR(64) NOT NULL,
    file_size BIGINT NOT NULL DEFAULT 0,
    mime_type VARCHAR(128) NOT NULL DEFAULT '',
    width INTEGER,
    height INTEGER,
    source_type VARCHAR(64),
    age_rating VARCHAR(32),
    is_ai_generated BOOLEAN,
    is_animated BOOLEAN,
    source_tags_json JSONB NOT NULL DEFAULT '[]',
    source_tag_details_json JSONB NOT NULL DEFAULT '[]',
    canonical_tags_json JSONB NOT NULL DEFAULT '[]',
    artwork_date VARCHAR(32),
    source_updated_date VARCHAR(32),
    published_at TIMESTAMPTZ,
    source_updated_at TIMESTAMPTZ,
    captured_at TIMESTAMPTZ,
    uploaded_at TIMESTAMPTZ,
    scraped_at TIMESTAMPTZ,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    uploader_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    uploader_username VARCHAR(64),
    visibility VARCHAR(32) NOT NULL DEFAULT 'public',
    deletion_status VARCHAR(32),
    deleted_at TIMESTAMPTZ,
    deleted_by_user_id VARCHAR(64),
    deleted_by_username VARCHAR(64),
    extra_json JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assets_source_id ON assets(source, source_id);
CREATE INDEX IF NOT EXISTS idx_assets_sha256 ON assets(file_sha256);
CREATE INDEX IF NOT EXISTS idx_assets_artist ON assets(artist_name);
CREATE INDEX IF NOT EXISTS idx_assets_group_key ON assets(metadata_group_key);
CREATE INDEX IF NOT EXISTS idx_assets_scraped_at ON assets(scraped_at);
CREATE INDEX IF NOT EXISTS idx_assets_uploaded_at ON assets(uploaded_at);
CREATE INDEX IF NOT EXISTS idx_assets_published_at ON assets(published_at);
CREATE INDEX IF NOT EXISTS idx_assets_captured_at ON assets(captured_at);
CREATE INDEX IF NOT EXISTS idx_assets_ingested_at ON assets(ingested_at);
CREATE INDEX IF NOT EXISTS idx_assets_rating_del ON assets(age_rating, deletion_status);

CREATE TABLE IF NOT EXISTS tag_categories (
    name VARCHAR(64) PRIMARY KEY,
    color VARCHAR(32) NOT NULL DEFAULT '#9ca3af',
    sort_order INTEGER NOT NULL DEFAULT 100,
    is_default BOOLEAN NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tags (
    name VARCHAR(255) PRIMARY KEY,
    category VARCHAR(64) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    labels_json JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tags_category ON tags(category);

CREATE TABLE IF NOT EXISTS tag_aliases (
    alias_normalized VARCHAR(255) PRIMARY KEY,
    alias VARCHAR(255) NOT NULL,
    tag_name VARCHAR(255) NOT NULL REFERENCES tags(name) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tag_aliases_tag ON tag_aliases(tag_name);

CREATE TABLE IF NOT EXISTS tag_implications (
    tag_name VARCHAR(255) NOT NULL REFERENCES tags(name) ON DELETE CASCADE,
    implied_tag_name VARCHAR(255) NOT NULL REFERENCES tags(name) ON DELETE CASCADE,
    PRIMARY KEY (tag_name, implied_tag_name)
);

CREATE TABLE IF NOT EXISTS tag_suggestions (
    tag_name VARCHAR(255) NOT NULL REFERENCES tags(name) ON DELETE CASCADE,
    suggested_tag_name VARCHAR(255) NOT NULL REFERENCES tags(name) ON DELETE CASCADE,
    PRIMARY KEY (tag_name, suggested_tag_name)
);

CREATE TABLE IF NOT EXISTS asset_tags (
    asset_key VARCHAR(255) NOT NULL REFERENCES assets(asset_key) ON DELETE CASCADE,
    tag_name VARCHAR(255) NOT NULL,
    is_derived BOOLEAN NOT NULL DEFAULT 0,
    PRIMARY KEY (asset_key, tag_name)
);
CREATE INDEX IF NOT EXISTS idx_asset_tags_tag_name ON asset_tags(tag_name, asset_key);

CREATE TABLE IF NOT EXISTS posts (
    post_key VARCHAR(255) PRIMARY KEY,
    source VARCHAR(64) NOT NULL,
    source_id VARCHAR(255) NOT NULL,
    author_key VARCHAR(255) NOT NULL,
    author_id VARCHAR(128) NOT NULL DEFAULT '',
    author_name VARCHAR(255) NOT NULL DEFAULT '',
    author_handle VARCHAR(255) NOT NULL DEFAULT '',
    author_avatar_url TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    content_warning TEXT NOT NULL DEFAULT '',
    posted_at TIMESTAMPTZ,
    scraped_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    source_url TEXT NOT NULL DEFAULT '',
    language VARCHAR(32),
    visibility VARCHAR(32) NOT NULL DEFAULT 'public',
    age_rating VARCHAR(32),
    tags_json JSONB NOT NULL DEFAULT '[]',
    canonical_tags_json JSONB NOT NULL DEFAULT '[]',
    attachments_json JSONB NOT NULL DEFAULT '[]',
    reply_to_url TEXT NOT NULL DEFAULT '',
    repost_of_url TEXT NOT NULL DEFAULT '',
    quote_of_url TEXT NOT NULL DEFAULT '',
    metrics_json JSONB NOT NULL DEFAULT '{}',
    extra_json JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_posts_source ON posts(source);
CREATE INDEX IF NOT EXISTS idx_posts_author_key ON posts(author_key);
CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts(posted_at);
CREATE INDEX IF NOT EXISTS idx_posts_scraped_at ON posts(scraped_at);

CREATE TABLE IF NOT EXISTS post_tags (
    post_key VARCHAR(255) NOT NULL REFERENCES posts(post_key) ON DELETE CASCADE,
    tag_name VARCHAR(255) NOT NULL,
    PRIMARY KEY (post_key, tag_name)
);
CREATE INDEX IF NOT EXISTS idx_post_tags_tag_name ON post_tags(tag_name, post_key);

CREATE TABLE IF NOT EXISTS entities (
    id VARCHAR(64) PRIMARY KEY,
    entity_type VARCHAR(64) NOT NULL,
    entity_id VARCHAR(255) NOT NULL,
    name VARCHAR(255) NOT NULL,
    metadata_json JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(entity_type);

CREATE TABLE IF NOT EXISTS entity_assets (
    entity_pk VARCHAR(64) NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    asset_key VARCHAR(255) NOT NULL REFERENCES assets(asset_key) ON DELETE CASCADE,
    PRIMARY KEY (entity_pk, asset_key)
);
CREATE INDEX IF NOT EXISTS idx_entity_assets_asset ON entity_assets(asset_key);

CREATE TABLE IF NOT EXISTS virtual_folders (
    name VARCHAR(128) PRIMARY KEY,
    folder_group VARCHAR(64) NOT NULL DEFAULT 'custom',
    query TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
    setting_key VARCHAR(128) PRIMARY KEY,
    value_json JSONB NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
