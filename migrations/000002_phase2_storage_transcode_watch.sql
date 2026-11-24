-- +goose Up
-- Phase 2 schema: encrypted cloud storage strategies, ffmpeg transcode queue, and directory watch importer.

CREATE TABLE IF NOT EXISTS storage_strategies (
    name VARCHAR(64) PRIMARY KEY,
    backend_type VARCHAR(32) NOT NULL,
    config_ciphertext BYTEA NOT NULL,
    config_nonce BYTEA NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT 0,
    enabled BOOLEAN NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS transcode_jobs (
    id VARCHAR(64) PRIMARY KEY,
    asset_key VARCHAR(255) NOT NULL REFERENCES assets(asset_key) ON DELETE CASCADE,
    target_format VARCHAR(32) NOT NULL DEFAULT 'auto',
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    progress INTEGER NOT NULL DEFAULT 0,
    preview_path TEXT NOT NULL DEFAULT '',
    thumb_path TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_transcode_jobs_status ON transcode_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_transcode_jobs_asset ON transcode_jobs(asset_key, created_at);

CREATE TABLE IF NOT EXISTS watch_dirs (
    id VARCHAR(64) PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    conflict_policy VARCHAR(32) NOT NULL DEFAULT 'skip',
    default_artist VARCHAR(255) NOT NULL DEFAULT '',
    default_rating VARCHAR(32) NOT NULL DEFAULT 'safe',
    default_visibility VARCHAR(32) NOT NULL DEFAULT 'public',
    storage_strategy VARCHAR(64) NOT NULL DEFAULT 'local',
    enabled BOOLEAN NOT NULL DEFAULT 1,
    last_scan_at TIMESTAMPTZ,
    imported_count BIGINT NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
