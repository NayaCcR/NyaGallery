package database

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

func Migrate(ctx context.Context, db *DB, directory string) error {
	return MigrateFS(ctx, db, os.DirFS(directory), ".")
}

func MigrateFS(ctx context.Context, db *DB, fsys fs.FS, root string) error {
	create := `CREATE TABLE IF NOT EXISTS nyagallery_schema_migrations (
		version VARCHAR(255) PRIMARY KEY,
		applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
	)`
	if db.Dialect == "postgres" {
		create = `CREATE TABLE IF NOT EXISTS nyagallery_schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
		)`
	} else if db.Dialect == "mysql" {
		create = `CREATE TABLE IF NOT EXISTS nyagallery_schema_migrations (
			version VARCHAR(255) PRIMARY KEY,
			applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
		)`
	}
	if _, err := db.Exec(ctx, create); err != nil {
		return fmt.Errorf("create migrations table: %w", err)
	}

	targetDir := root
	dialectDir := filepath.ToSlash(filepath.Join(root, db.Dialect))
	if entries, err := fs.ReadDir(fsys, dialectDir); err == nil {
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(e.Name(), ".sql") {
				targetDir = dialectDir
				break
			}
		}
	}

	entries, err := fs.ReadDir(fsys, targetDir)
	if err != nil {
		return fmt.Errorf("read migrations dir %s: %w", targetDir, err)
	}

	var files []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			files = append(files, entry.Name())
		}
	}
	sort.Strings(files)

	var appliedCount int
	_ = db.QueryRow(ctx, `SELECT COUNT(*) FROM nyagallery_schema_migrations`).Scan(&appliedCount)
	if appliedCount == 0 {
		if err := ensureCleanV2Target(ctx, db); err != nil {
			return err
		}
	}

	for _, version := range files {
		var found string
		applied := db.QueryRow(ctx, `SELECT version FROM nyagallery_schema_migrations WHERE version=$1`, version).Scan(&found) == nil
		if applied {
			continue
		}
		raw, err := fs.ReadFile(fsys, filepath.ToSlash(filepath.Join(targetDir, version)))
		if err != nil {
			return fmt.Errorf("read migration %s: %w", version, err)
		}
		sqlText := string(raw)
		if index := strings.Index(sqlText, "-- +goose Down"); index >= 0 {
			sqlText = sqlText[:index]
		}
		sqlText = strings.ReplaceAll(sqlText, "-- +goose Up", "")
		sqlText = TransformMigration(sqlText, db.Dialect)

		tx, err := db.Begin(ctx)
		if err != nil {
			return err
		}
		for _, stmt := range splitSQLStatements(sqlText) {
			if _, err = tx.Exec(ctx, stmt); err != nil {
				_ = tx.Rollback(ctx)
				return fmt.Errorf("apply %s: %w\nstatement: %s", version, err, stmt)
			}
		}
		if _, err = tx.Exec(ctx, `INSERT INTO nyagallery_schema_migrations(version) VALUES($1)`, version); err != nil {
			_ = tx.Rollback(ctx)
			return fmt.Errorf("record migration %s: %w", version, err)
		}
		if err = tx.Commit(ctx); err != nil {
			return fmt.Errorf("commit migration %s: %w", version, err)
		}
	}
	return nil
}

func splitSQLStatements(script string) []string {
	var statements []string
	var buf strings.Builder
	inSingle := false
	inDouble := false
	inLineComment := false
	for i := 0; i < len(script); i++ {
		ch := script[i]
		if inLineComment {
			if ch == '\n' {
				inLineComment = false
				buf.WriteByte(ch)
			}
			continue
		}
		if !inSingle && !inDouble && ch == '-' && i+1 < len(script) && script[i+1] == '-' {
			inLineComment = true
			i++
			continue
		}
		if ch == '\'' && !inDouble {
			inSingle = !inSingle
		} else if ch == '"' && !inSingle {
			inDouble = !inDouble
		}
		if ch == ';' && !inSingle && !inDouble {
			trimmed := strings.TrimSpace(buf.String())
			if trimmed != "" {
				statements = append(statements, trimmed)
			}
			buf.Reset()
			continue
		}
		buf.WriteByte(ch)
	}
	if trimmed := strings.TrimSpace(buf.String()); trimmed != "" {
		statements = append(statements, trimmed)
	}
	return statements
}

func HasLegacySchema(ctx context.Context, db *DB) bool {
	var appliedCount int
	if err := db.QueryRow(ctx, `SELECT COUNT(*) FROM nyagallery_schema_migrations`).Scan(&appliedCount); err == nil && appliedCount > 0 {
		return false
	}
	// If assets exists without metadata_group_key, this is a pre-Go legacy database.
	rows, err := db.Query(ctx, `SELECT * FROM assets WHERE 1=0`)
	if err != nil {
		return false
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return false
	}
	for _, col := range cols {
		if strings.EqualFold(col, "metadata_group_key") {
			return false
		}
	}
	return true
}

func ensureCleanV2Target(ctx context.Context, db *DB) error {
	if HasLegacySchema(ctx, db) {
		return fmt.Errorf("target database contains a legacy schema (e.g. old Python nyagallery.db); please specify a fresh database file/name such as ./storage/nyagallery-v2.db")
	}
	return nil
}
