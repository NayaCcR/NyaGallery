package database

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	_ "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

type DB struct {
	*sql.DB
	Dialect string
}

type Tx struct {
	*sql.Tx
	dialect string
}

type Queryer interface {
	Exec(ctx context.Context, q string, args ...any) (sql.Result, error)
	Query(ctx context.Context, q string, args ...any) (*sql.Rows, error)
	QueryRow(ctx context.Context, q string, args ...any) *sql.Row
}

var ErrNoRows = sql.ErrNoRows
var placeholder = regexp.MustCompile(`\$[0-9]+`)

func Open(ctx context.Context, driver, dsn string, maxConns int32) (*DB, error) {
	driver, dsn = normalize(driver, dsn)
	if driver == "sqlite" {
		if err := prepareSQLitePath(dsn); err != nil {
			return nil, err
		}
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if driver == "sqlite" {
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	} else if maxConns > 0 {
		db.SetMaxOpenConns(int(maxConns))
	}
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	dialect := driver
	if dialect == "pgx" {
		dialect = "postgres"
	}
	wrapped := &DB{DB: db, Dialect: dialect}
	if dialect == "sqlite" {
		for _, pragma := range []string{
			"PRAGMA journal_mode=WAL",
			"PRAGMA foreign_keys=ON",
			"PRAGMA busy_timeout=5000",
			"PRAGMA synchronous=NORMAL",
		} {
			_, _ = db.ExecContext(ctx, pragma)
		}
	}
	return wrapped, nil
}

func normalize(driver, dsn string) (string, string) {
	driver = strings.ToLower(strings.TrimSpace(driver))
	if driver == "postgres" || driver == "postgresql" || driver == "pgx" {
		return "pgx", dsn
	}
	if driver == "mysql" {
		return "mysql", strings.TrimPrefix(dsn, "mysql://")
	}
	if driver == "sqlite" || driver == "sqlite3" || driver == "" {
		return "sqlite", strings.TrimPrefix(dsn, "sqlite://")
	}
	return driver, dsn
}

func prepareSQLitePath(dsn string) error {
	if dsn == "" || dsn == ":memory:" {
		return nil
	}
	path := strings.TrimPrefix(dsn, "file:")
	if index := strings.Index(path, "?"); index >= 0 {
		path = path[:index]
	}
	if path == "" || path == ":memory:" {
		return nil
	}
	dir := filepath.Dir(filepath.Clean(path))
	if dir == "." || dir == "" || dir == string(filepath.Separator) {
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("prepare sqlite directory: %w", err)
	}
	return nil
}

func bindArgs(q, dialect string, args []any) (string, []any) {
	if dialect == "postgres" {
		return q, args
	}
	orderedArgs := make([]any, 0, len(args))
	q = placeholder.ReplaceAllStringFunc(q, func(marker string) string {
		if len(args) > 0 {
			position, err := strconv.Atoi(marker[1:])
			if err == nil && position > 0 && position <= len(args) {
				orderedArgs = append(orderedArgs, args[position-1])
			}
		}
		return "?"
	})
	q = strings.ReplaceAll(q, "now()", "CURRENT_TIMESTAMP")
	q = strings.ReplaceAll(q, "::uuid", "")
	q = strings.ReplaceAll(q, "::text", "")
	q = strings.ReplaceAll(q, "::jsonb", "")
	q = strings.ReplaceAll(q, "::timestamptz", "")
	if dialect == "sqlite" {
		q = strings.ReplaceAll(q, " FOR UPDATE SKIP LOCKED", "")
		q = strings.ReplaceAll(q, "GREATEST(", "MAX(")
		q = strings.ReplaceAll(q, "gen_random_uuid()", "lower(hex(randomblob(16)))")
		q = strings.ReplaceAll(q, "CURRENT_TIMESTAMP - interval '5 minutes'", "datetime(CURRENT_TIMESTAMP,'-5 minutes')")
		q = strings.ReplaceAll(q, "CURRENT_TIMESTAMP-interval '5 minutes'", "datetime(CURRENT_TIMESTAMP,'-5 minutes')")
	}
	if dialect == "mysql" {
		q = strings.ReplaceAll(q, "gen_random_uuid()", "UUID()")
		q = strings.ReplaceAll(q, "CURRENT_TIMESTAMP - interval '5 minutes'", "DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 5 MINUTE)")
		q = strings.ReplaceAll(q, "CURRENT_TIMESTAMP-interval '5 minutes'", "DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 5 MINUTE)")
	}
	return q, orderedArgs
}

func TransformMigration(raw, dialect string) string {
	if dialect == "postgres" {
		return raw
	}
	raw = strings.ReplaceAll(raw, "CREATE EXTENSION IF NOT EXISTS pgcrypto;", "")
	if dialect == "sqlite" {
		raw = strings.ReplaceAll(raw, "gen_random_uuid()", "(lower(hex(randomblob(16))))")
		raw = strings.ReplaceAll(raw, "TIMESTAMPTZ", "TEXT")
		raw = strings.ReplaceAll(raw, "timestamptz", "text")
		raw = strings.ReplaceAll(raw, "JSONB", "TEXT")
		raw = strings.ReplaceAll(raw, "jsonb", "text")
		raw = strings.ReplaceAll(raw, "BYTEA", "BLOB")
		raw = strings.ReplaceAll(raw, "bytea", "blob")
		raw = strings.ReplaceAll(raw, "BOOLEAN", "INTEGER")
		raw = strings.ReplaceAll(raw, "boolean", "integer")
	}
	if dialect == "mysql" {
		raw = strings.ReplaceAll(raw, "gen_random_uuid()", "(UUID())")
		raw = strings.ReplaceAll(raw, "TIMESTAMPTZ", "DATETIME(6)")
		raw = strings.ReplaceAll(raw, "timestamptz", "datetime(6)")
		raw = strings.ReplaceAll(raw, "JSONB", "JSON")
		raw = strings.ReplaceAll(raw, "jsonb", "json")
		raw = strings.ReplaceAll(raw, "BYTEA", "VARBINARY(1024)")
		raw = strings.ReplaceAll(raw, "bytea", "varbinary(1024)")
	}
	return raw
}

func (db *DB) Exec(ctx context.Context, q string, args ...any) (sql.Result, error) {
	q, args = bindArgs(q, db.Dialect, args)
	return db.ExecContext(ctx, q, args...)
}

func (db *DB) Query(ctx context.Context, q string, args ...any) (*sql.Rows, error) {
	q, args = bindArgs(q, db.Dialect, args)
	return db.QueryContext(ctx, q, args...)
}

func (db *DB) QueryRow(ctx context.Context, q string, args ...any) *sql.Row {
	q, args = bindArgs(q, db.Dialect, args)
	return db.QueryRowContext(ctx, q, args...)
}

func (db *DB) Begin(ctx context.Context) (*Tx, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	return &Tx{Tx: tx, dialect: db.Dialect}, nil
}

func (tx *Tx) Exec(ctx context.Context, q string, args ...any) (sql.Result, error) {
	q, args = bindArgs(q, tx.dialect, args)
	return tx.ExecContext(ctx, q, args...)
}

func (tx *Tx) Query(ctx context.Context, q string, args ...any) (*sql.Rows, error) {
	q, args = bindArgs(q, tx.dialect, args)
	return tx.QueryContext(ctx, q, args...)
}

func (tx *Tx) QueryRow(ctx context.Context, q string, args ...any) *sql.Row {
	q, args = bindArgs(q, tx.dialect, args)
	return tx.QueryRowContext(ctx, q, args...)
}

func (tx *Tx) Rollback(context.Context) error { return tx.Tx.Rollback() }
func (tx *Tx) Commit(context.Context) error   { return tx.Tx.Commit() }
func (db *DB) Ping(ctx context.Context) error { return db.PingContext(ctx) }

func RowsAffected(result sql.Result) int64 {
	if result == nil {
		return 0
	}
	n, _ := result.RowsAffected()
	return n
}
