-- +goose Up
-- Rename developer role to master and track mandatory first-login password change.

ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE users SET role = 'master' WHERE role = 'developer';
UPDATE invite_codes SET role = 'master' WHERE role = 'developer';
