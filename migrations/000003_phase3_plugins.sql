-- +goose Up
-- Phase 3 schema: multi-language plugin registry, encrypted plugin configs, and scrape sync logs.

CREATE TABLE IF NOT EXISTS plugins (
    id VARCHAR(128) PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT 0,
    runtime VARCHAR(64) NOT NULL DEFAULT '',
    env_scope VARCHAR(128) NOT NULL DEFAULT 'shared',
    install_path TEXT NOT NULL DEFAULT '',
    config_ciphertext BYTEA,
    config_nonce BYTEA,
    last_status VARCHAR(32) NOT NULL DEFAULT 'stopped',
    last_error TEXT NOT NULL DEFAULT '',
    installed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS plugin_sync_logs (
    id VARCHAR(64) PRIMARY KEY,
    plugin_id VARCHAR(128) NOT NULL,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    target_input TEXT NOT NULL DEFAULT '',
    status VARCHAR(32) NOT NULL DEFAULT 'running',
    assets_created INTEGER NOT NULL DEFAULT 0,
    posts_created INTEGER NOT NULL DEFAULT 0,
    asset_keys_json JSONB NOT NULL DEFAULT '[]',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_plugin_sync_logs_plugin ON plugin_sync_logs(plugin_id, created_at);
CREATE INDEX IF NOT EXISTS idx_plugin_sync_logs_created ON plugin_sync_logs(created_at);
