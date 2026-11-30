#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-dump-file> [target-db-name]"
  exit 1
fi

DUMP_FILE="$1"
TARGET_DB="${2:-${POSTGRES_DB:-attendance_restore_verify}}"
PG_HOST="${POSTGRES_HOST:-localhost}"
PG_PORT="${POSTGRES_PORT:-5432}"
PG_USER="${POSTGRES_USER:-attendance_user}"

if [ -f "${DUMP_FILE}.sha256" ]; then
  sha256sum -c "${DUMP_FILE}.sha256"
fi

echo "Restoring ${DUMP_FILE} into ${TARGET_DB}..."
pg_restore --host="$PG_HOST" --port="$PG_PORT" --username="$PG_USER" --dbname="$TARGET_DB" --clean --if-exists --no-owner "$DUMP_FILE"
echo "Restore completed successfully."
