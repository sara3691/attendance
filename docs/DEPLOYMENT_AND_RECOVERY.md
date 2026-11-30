# Production Deployment, Backup & Recovery Guide

## 1. Pre-Deployment Security Checklist
- Set `DJANGO_SETTINGS_MODULE=config.settings.prod` and `DEBUG=False`.
- Provide a high-entropy `SECRET_KEY` (50+ random characters) via environment variables or secret manager; `prod.py` fails closed if the dev default is present.
- Configure PostgreSQL credentials (`POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_HOST`, `POSTGRES_PORT`) on a private network (never expose port `5432` publicly).
- Configure `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, and `CSRF_TRUSTED_ORIGINS` strictly to your HTTPS production domain(s).
- Terminate TLS 1.3 at your reverse proxy (Caddy/Nginx/Cloud Load Balancer) so `SECURE_SSL_REDIRECT`, `SESSION_COOKIE_SECURE`, `CSRF_COOKIE_SECURE`, and `HSTS` operate over HTTPS.
- Run dependency vulnerability checks regularly (`pip-audit` for Python, `npm audit` for Node) and Django's deployment check:
  ```bash
  python manage.py check --deploy --settings=config.settings.prod
  ```

## 2. Data Retention & Private Storage Policy
- **Uploaded Excel Workbooks (`PRIVATE_MEDIA_ROOT/imports/`):** Stored outside public web roots; retain raw import workbooks and generated error reports for **180 days** (or per institutional compliance policy), while preserving `ExcelImportJob` metadata and `file_sha256` permanently.
- **Audit Logs (`audit_log`) & Correction Logs:** Append-only; retain for at least **7 academic years** with database-level role restrictions preventing `UPDATE`/`DELETE` by application users in production.

## 3. PostgreSQL Backup & Verification
- **Scheduled Backup (`scripts/backup_postgres.sh` / `.ps1`):** Creates compressed `pg_dump --format=custom --no-owner` dumps with `.sha256` checksums and prunes dumps older than `RETENTION_DAYS` (default 30 days).
- **Restore Verification (`scripts/restore_postgres.sh` / `.ps1`):** Periodically verify backups by restoring into a scratch verification database (`attendance_restore_verify`) and running row-count/integrity spot checks before ever touching production.

## 4. Future Mobile (Capacitor) & Windows Desktop (Electron) Clients
- Both clients package the shared `frontend/` React build and communicate with the central `/api/v1/` backend.
- **Mobile (Capacitor):** Authenticate via `/api/v1/auth/token/` and store refresh tokens in OS Keychain/Keystore (never `localStorage`).
- **Windows Desktop (Electron):** Enable `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and expose only a minimal validated preload bridge.
