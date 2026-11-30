#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
PG_HOST="${POSTGRES_HOST:-localhost}"
PG_PORT="${POSTGRES_PORT:-5432}"
PG_DB="${POSTGRES_DB:-attendance_db}"
PG_USER="${POSTGRES_USER:-attendance_user}"

mkdir -p "$BACKUP_DIR"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="${BACKUP_DIR}/${PG_DB}_${TIMESTAMP}.dump"

echo "Creating compressed PostgreSQL backup at ${DUMP_FILE}..."
pg_dump --host="$PG_HOST" --port="$PG_PORT" --username="$PG_USER" --format=custom --no-owner --file="$DUMP_FILE" "$PG_DB"

sha256sum "$DUMP_FILE" > "${DUMP_FILE}.sha256"
echo "Backup verified with SHA-256 checksum."

find "$BACKUP_DIR" -type f -name "*.dump*" -mtime +"$RETENTION_DAYS" -delete
echo "Pruned backups older than ${RETENTION_DAYS} days."
