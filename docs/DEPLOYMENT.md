# Sentinel — Deployment

Sentinel is an educational simulation on synthetic data. This guide describes how its parts fit together when run outside a developer laptop, and what would have to change for any real use. It is not deployed anywhere, and nothing here should be read as advice to process real financial data with it.

## 1. Components

| Service | Image | Role | Exposed |
|---|---|---|---|
| `db` | `postgres:16-alpine` | All state, including the job queue | Internal only (compose binds `127.0.0.1:5438` for development) |
| `migrate` | `sentinel-backend` | One-shot: `alembic upgrade head` as the schema owner, then `sentinel.cli ensure-runtime-login` | No |
| `api` | `sentinel-backend` | FastAPI on port 8000, non-root | Through `web` only |
| `worker` | `sentinel-backend` | `python -m sentinel.worker`: imports, scoring, drift jobs | No |
| `web` | `sentinel-web` | Unprivileged nginx on 8080: the built console plus a proxy for `/api` | Yes (compose binds `127.0.0.1:8089`) |

Start order is enforced in `docker-compose.yml`: `db` healthy, then `migrate` must exit successfully, then `api` and `worker` start.

## 2. Configuration

All settings are environment variables prefixed `SENTINEL_` (see `backend/src/sentinel/core/config.py` and `.env.example`). Secrets are never baked into images.

| Variable | Required outside development | Notes |
|---|---|---|
| `SENTINEL_ENV` | `production` | Enables the startup checks below, disables API docs and refuses demo seeding |
| `SENTINEL_JWT_SECRET` | Yes, 32+ random characters | The app refuses to start with the default |
| `SENTINEL_HASH_SALT` | Yes, random | Keys the device-id and IP hashes. Changing it breaks equality with stored hashes |
| `SENTINEL_COOKIE_SECURE` | `true` | Refresh cookie is only sent over HTTPS |
| `SENTINEL_CORS_ORIGINS` | The console origin, if served from a different origin | Not needed when `web` proxies `/api` on the same origin |
| `SENTINEL_DATABASE_URL` | Yes | For `api` and `worker`: the runtime login. For `migrate`: the owner |
| `SENTINEL_RUNTIME_DB_USER` / `SENTINEL_RUNTIME_DB_PASSWORD` | Yes (migrate) | The login `ensure-runtime-login` creates or updates; password at least 16 characters |
| `SENTINEL_MODELS_DIR` | If models are used | Read-only mount of trained artefacts |
| `SENTINEL_LOGIN_RATE_LIMIT`, `SENTINEL_INGESTION_RATE_LIMIT` | Optional | Defaults `10/minute` and `30/minute` per client IP |
| `SENTINEL_REQUEST_MAX_BYTES`, `SENTINEL_IMPORT_MAX_BYTES` | Optional | 4 MiB JSON bodies, 64 MiB CSV uploads |

Generate secrets with `python -c "import secrets; print(secrets.token_urlsafe(48))"`.

## 3. Database accounts

Two accounts, so the running application cannot change its own history:

1. **Owner** (`sentinel` in compose): owns the schema and runs migrations. Only the `migrate` step has this password.
2. **Runtime login** (`sentinel_api`): member of the `sentinel_app` role created by migration `0008`. It can read and write working tables, only insert into append-only tables, and run no DDL.

In compose, `migrate` creates the runtime login automatically. On a managed database where the owner lacks `CREATEROLE`, create it once as an administrator and skip `ensure-runtime-login`:

```sql
CREATE ROLE sentinel_api WITH LOGIN PASSWORD '<generated>' IN ROLE sentinel_app;
```

## 4. Release procedure

1. Build images from a tagged commit with green CI: `docker compose build`.
2. Back up the database (`pg_dump -Fc`).
3. Run `migrate` and confirm it exits 0. Migrations are forward-only in practice; downgrades exist but append-only data may block them.
4. Restart `api` and `worker`. `GET /api/v1/health/ready` reports the database state and the migration version.
5. Register new model artefacts with `python -m sentinel.cli register-models` (hash and schema verified, nothing unpickled), then activate one from the Models page as an admin with a reason. Activation is audited.

## 5. Running beyond one machine

- **TLS**: terminate HTTPS in front of `web` (a load balancer or reverse proxy). Keep `SENTINEL_COOKIE_SECURE=true`.
- **Rate limits** are stored in memory per API process and keyed on the client IP. Behind a proxy, configure trusted forwarding headers; with more than one API process, move the limiter to shared storage such as Redis.
- **Workers** scale horizontally: jobs are claimed with `FOR UPDATE SKIP LOCKED`, so several workers never take the same job.
- **Backups**: the audit log, assessments and case records are the system of record; back them up with the rest of the database and test restores.
- **Proxy**: nginx re-resolves the `api` hostname through Docker's DNS (`127.0.0.11`) so recreating the API container does not break the console. Outside Docker, point `$api_upstream` in `frontend/nginx/default.conf` at the API and set a resolver for your network.
- **Logs** are JSON on stdout with secrets redacted; ship them to a log store. Request ids (`X-Request-ID`) link nginx, API and audit entries.

## 6. Not production-ready

Sentinel deliberately stops short of what a real financial-crime system needs:

- No multi-factor authentication or single sign-on.
- Synthetic data only; no data-protection impact assessment, retention schedule or regulatory reporting.
- Models are trained and evaluated on generated data; their figures say nothing about real-world detection.
- No high-availability database, disaster recovery plan or penetration test.
- Demo accounts and the seed command exist for review; the command refuses to run with `SENTINEL_ENV=production`.
