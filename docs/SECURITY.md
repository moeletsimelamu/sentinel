# Sentinel — Security

> Status: final (Phase 10). Each phase added its controls below; Phase 10 closed the planned hardening items and reviewed the whole surface.
> Sentinel is an educational simulation using synthetic data. It holds no real customer, card or banking data.

## Reporting

This is a portfolio project. Please report security issues privately to the repository owner rather than opening a public issue.

## Controls implemented (Phase 2)

| Area | Control | Where |
|---|---|---|
| Passwords | Argon2id (pwdlib defaults), 12-char minimum, must not contain the email name, 128-char input cap | `core/security.py`, `auth/service.py` |
| User enumeration | Unknown email and wrong password return the same message; a dummy Argon2 verify equalises timing | `AuthService.login` |
| Brute force | Account locks for 15 min after 5 consecutive failures; `/auth/login` and `/auth/refresh` rate-limited (10/min per client IP) | `auth/service.py`, `core/rate_limit.py` |
| Access tokens | HS256 JWT, 15-min lifetime, `iss`/`aud`/`exp`/`type` validated, `alg=none` rejected. Held in memory by the client, never in a cookie | `core/security.py` |
| Refresh tokens | 48-byte random opaque token in an `HttpOnly; SameSite=Strict; Secure` cookie scoped to `/api/v1/auth`. Only a SHA-256 hash is stored. Rotated on every use; replaying a rotated token revokes the whole token family | `auth/service.py` |
| Session revocation | Logout, password change and deactivation revoke refresh tokens. The user is reloaded on every request, so deactivation and role changes apply immediately | `auth/dependencies.py` |
| Authorisation | Permission checks enforced server-side by `RequirePermission`. A test discovers every route, fails if a route has no permission (unless explicitly public), and checks the full route-by-role matrix | `tests/integration/test_permission_matrix.py` |
| Separation of duties | Admins cannot adjudicate alerts/cases; analysts cannot change rules, scoring or models; auditors are read-only; admins cannot demote or deactivate themselves | `core/permissions.py`, `users_service.py` |
| Concurrent edits | Optimistic locking (`version`) — stale writes get 409, never a silent overwrite | `users_service.py` |
| Audit trail | Every security event and admin change is written in the same transaction as the change. `UPDATE`, `DELETE` and `TRUNCATE` on `audit_log` are rejected by a database trigger. IP addresses are stored only as keyed hashes | migration `0001`, `audit/service.py` |
| Logging | JSON logs; keys containing password/token/secret/cookie/authorization/card data are redacted recursively; query strings are not logged | `core/logging.py`, `core/middleware.py` |
| Errors | One error envelope; validation errors never echo submitted values; no stack traces to clients | `core/errors.py` |
| HTTP headers | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, COOP | `core/middleware.py` |
| CORS | Explicit origin allowlist with credentials; no wildcard | `main.py` |
| Configuration | Secrets from environment only; `.env` git-ignored; app refuses to start in production with default/short JWT secret, default salt or insecure cookies; API docs disabled in production | `core/config.py` |
| Containers | Multi-stage image, non-root user, no dev dependencies; ports bound to `127.0.0.1` | `backend/Dockerfile`, `docker-compose.yml` |

## Controls implemented (Phase 3 — ingestion)

| Area | Control | Where |
|---|---|---|
| Card / personal data | Files with card, bank-credential, personal-data or protected-attribute columns are rejected whole; REST records with such fields are rejected and the values dropped. Text values that look like card numbers (13–19 digits, card prefix, valid Luhn) are rejected | `ingestion/validation.py`, `csv_reader.py` |
| Rejected-row storage | Only known fields are kept; `device_id` and card-like values are replaced with `[REDACTED]`; values truncated to 256 chars | `validation.redact_raw_row` |
| Ground-truth isolation | Label columns (`is_fraud`, `typology`, …) are ignored and never stored | `csv_reader.py` |
| Upload limits | Body read only after the permission check; `Content-Length` checked and the stream counted against `SENTINEL_IMPORT_MAX_BYTES` (413); row, column and cell-size limits; content type allow-list (415) | `ingestion/router.py`, `csv_reader.py` |
| Parsing | UTF-8 only, NUL bytes rejected, strict CSV quoting, header names normalised | `csv_reader.py` |
| Data minimisation | Raw uploads are deleted after processing; the batch keeps only the SHA-256. Device ids are stored as keyed hashes | `ingestion/service.py` |
| Duplicate safety | `UNIQUE (source_system, external_id)` + `ON CONFLICT DO NOTHING` — concurrent imports cannot double-insert | `transactions/service.py` |
| Immutability | `UPDATE`/`DELETE`/`TRUNCATE` on `transactions` rejected by trigger | migration `0002` |
| CSV export | Report cells starting with `= + - @` are prefixed with `'` (spreadsheet formula injection) | `ingestion/router.py` |
| Rate limiting | `POST /imports` and `POST /transactions` limited to 30/min per client | `core/rate_limit.py` |
| Job errors | Database errors are recorded as exception type + SQLSTATE only, because driver messages can echo row values | `jobs/service.describe_error` |
| Filenames | Display-only; path components and control characters stripped; never used to touch the filesystem | `ingestion/service.safe_filename` |
| Audit | `import.uploaded` (user), `import.completed` / `import.rejected` / `import.failed` (system or user) with counts — never row contents | `ingestion/service.py` |

## Controls implemented (Phase 4 — detection)

| Area | Control | Where |
|---|---|---|
| No code injection via configuration | Admins tune typed, bounded parameters (Pydantic, extra keys refused); rule logic exists only in reviewed code | `detection/rules.py`, `detection/engine.py` |
| Separation of duties | Only `rules:configure` (admins) can change rules; analysts can re-score (`detection:run`) but not tune detection; auditors read only | `rules/router.py`, `scoring/router.py` |
| Reproducibility | Rule versions, rule sets, assessments and rule hits are append-only (trigger); each assessment records the rule set, scoring config and feature values it used | migration `0003` |
| Concurrent edits | `expected_version` → 409 on stale edits; a transaction-level advisory lock serialises rule-set snapshots | `rules/service.py` |
| Audit | `rule.version_created` (before/after diff + reason) and `detection.run_requested` | `rules/service.py`, `scoring/service.py` |
| Wording | Explanations describe unusual activity; a test asserts none contain "fraud" | `tests/unit/test_rules.py` |

## Controls implemented (Phase 5 — synthetic data)

| Area | Control | Where |
|---|---|---|
| No personal data | The generator creates behavioural parameters only: no names, dates of birth, genders, ethnicities, nationalities or addresses (tested) | `ml/sentinel_ml/generate/simulate.py` |
| Ground-truth isolation | Labels and generator metadata live in separate files that are never ingested; the ingestion CSV and feature table contain no label columns (tested) | `ml/sentinel_ml/datasets/build.py` |
| Reproducibility | Dataset card records generator version, profile hash, seed and SHA-256 of every file; identical inputs reproduce identical bytes | `dataset_card.json` |
| Data in git | Generated datasets are git-ignored (`data/`); only the generator and seed are committed | `.gitignore` |

## Controls implemented (Phase 6 — models)

| Area | Control | Where |
|---|---|---|
| Untrusted pickles | Model artefacts (joblib = pickle) are never uploaded over HTTP. Registration is a CLI step that verifies the feature-schema hash, feature names and the artefact SHA-256 **without unpickling**; loading for inference (Phase 7) re-verifies the hash first | `modules/models/service.py`, `ml/sentinel_ml/train/artefacts.py` |
| Path confinement | Registration only accepts folders inside `SENTINEL_MODELS_DIR`; artefact paths may not escape their folder (tested) | `modules/models/service.py` |
| Read-only artefacts | `./models` is mounted read-only into the API and worker containers | `docker-compose.yml` |
| Immutable evaluation history | `model_evaluations` is append-only (trigger); at most one model can be `active` (partial unique index) | migration `0004` |
| Audit | `model.registered` with version, family, hash and training dataset | `modules/models/service.py` |
| No sensitive inputs | Model inputs exclude identifiers, labels, generator segment and protected attributes (tested in `ml` and backend) | `sentinel/features/model_input.py` |

## Controls implemented (Phase 7 — scoring and alerts)

| Area | Control | Where |
|---|---|---|
| Model loading | The artefact's SHA-256 must equal the hash **recorded at registration** (not just the manifest beside it), the feature schema must match and scikit-learn must be the training minor version — all checked before `joblib.load` | `sentinel/inference/loader.py` |
| Model activation | Admin-only (`models:activate`), reason required, artefact must load and verify before the switch; one active model (partial unique index); audited with the previous version | `modules/models/service.py` |
| Scoring configuration | Admin-only (`scoring:configure`), versioned, `expected_version` (409 if stale), validated weights and bands, audited before/after | `modules/scoring/service.py` |
| Separation of duties | Admins configure and assign but cannot claim, review or close alerts; only the assignee can review/close; only lead analysts reopen; auditors read only | `modules/alerts/service.py`, permission matrix test |
| No silent overwrites | Every alert mutation checks `version` (409 `stale_version`); illegal transitions return 409 `invalid_transition` | `modules/alerts/service.py` |
| Tamper-evident history | `alert_events` and `alert_transactions` are append-only (trigger); notes cannot be edited — corrections reference the original note | migration `0005` |
| Wording | Alerts are "flagged for review"; reasons and model explanations never say "fraud" (tested) | `sentinel/inference/labels.py` |

## Controls implemented (Phase 8 — investigations)

| Area | Control | Where |
|---|---|---|
| Four-eyes | Once escalated, a case can only be closed by the named second reviewer — checked in the service and by a database CHECK (`ck_cases_four_eyes`), so even a direct SQL update cannot close it as the assignee (tested) | `modules/cases/service.py`, migration `0006` |
| Separation of duties | Only analysts (`cases:work`) open and work cases; admins cannot; auditors read everything including notes and timelines but write nothing | permission matrix test |
| Object-level rules | Only the assignee starts/escalates/closes; only the reviewer returns or closes an escalated case; only participants add transactions or evidence | `modules/cases/service.py` |
| Tamper-evident records | Notes, evidence references, linked transactions and events are append-only (trigger); corrections supersede | migration `0006` |
| No document uploads | Evidence is a reference (id, ticket, file location), never a file; card-number-like values in references or descriptions are rejected | `modules/cases/service.py`, `ingestion/validation.contains_card_number` |
| Language | "Confirmed" appears only as a case outcome recorded by a human (`suspicious_activity_confirmed`), never in alerts or automated output (tested) | `modules/cases/models.py` |

## Controls implemented (Phase 9 — analyst console and monitoring)

| Area | Control | Where |
|---|---|---|
| Token handling | The access token lives only in memory (never `localStorage`/`sessionStorage`); a page reload restores the session through the HttpOnly, `SameSite=Strict` refresh cookie scoped to `/api/v1/auth`. Concurrent 401s share a single refresh, which also avoids the two-tab reuse problem within one tab | `frontend/src/api/client.ts` |
| First-party only | The console is served by nginx on the same origin as the API proxy; fonts are self-hosted (`@fontsource`), so there are no third-party requests. A strict Content-Security-Policy (`default-src 'self'`, no inline scripts, `frame-ancestors 'none'`) plus `nosniff`, `DENY` framing and `no-referrer` | `frontend/nginx/default.conf` |
| UI follows permissions, API enforces them | Navigation and actions are hidden by permission for clarity only; every request is still checked server-side (permission matrix test). Vitest and Playwright tests cover what each role sees | `frontend/src/App.tsx`, `e2e/smoke.spec.ts` |
| Minimal directory | Assigning and four-eyes review need a list of analysts; `GET /users/analysts` returns only id and name of active analysts (no email, role or login data) to anyone with `alerts:read` | `modules/auth/router.py` |
| Wording | Every score, contribution and alert view states that it indicates unusual activity, not wrongdoing; outcomes only appear on cases recorded by a person | `frontend/src/pages/*` |
| Monitoring | Drift runs need `detection:run`; reading drift and outcomes needs `models:read`. Snapshots contain aggregate PSI values only, no transaction data | `modules/monitoring` |
| Containers | The web image runs unprivileged nginx on 8080, published on `127.0.0.1` only | `frontend/Dockerfile`, `docker-compose.yml` |

## Controls implemented (Phase 10 — hardening)

| Area | Control | Where |
|---|---|---|
| Least-privilege database access | Migrations run as the table owner. The API and worker connect as `sentinel_api`, a login in the `sentinel_app` role, which has `SELECT/INSERT/UPDATE/DELETE` on working tables, only `SELECT/INSERT` on the 14 append-only tables, `SELECT` on `alembic_version`, and no DDL. Not owning the tables, it cannot drop the append-only triggers. A test checks every table's grants and that `UPDATE`, `DELETE`, `TRUNCATE`, `DROP TRIGGER` and `ALTER TABLE` fail for the runtime role | migration `0008`, `cli.py ensure-runtime-login`, `tests/integration/test_db_roles.py` |
| Request size | Non-CSV request bodies are capped at 4 MiB (`SENTINEL_REQUEST_MAX_BYTES`), checked from `Content-Length` and by counting streamed bytes, answered with a 413 in the standard error envelope. CSV uploads keep their own streamed 64 MiB limit | `core/middleware.py` |
| Rate limits verified | Tests now cover the refresh limit (10/min), REST ingestion and CSV upload limits (30/min) and the 429 envelope, alongside the existing login test | `tests/integration/test_rate_limits.py` |
| Dependency audit | `pip-audit` (backend, ML) and `npm audit` run in CI. Phase 10 findings: `pyarrow` 22.0.0 (PYSEC-2026-113, Arrow C++ IPC reader; not reachable from the Python bindings) upgraded to 23.0.1; Vitest 3 and its worker pool (dev-only; GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr, GHSA-82fw-gwwq-j7x9) upgraded to Vitest 5. Production npm dependencies had none | `.github/workflows/ci.yml` |
| Test client | `httpx` replaced by `httpx2`, which the Starlette test client now expects (removes the deprecation warning) | `backend/pyproject.toml` |
| CI secrets | The end-to-end job generates throwaway demo and database passwords per run; no credentials are stored in the repository or in CI settings | `.github/workflows/ci.yml` |

### Security review (Phase 10)

A pass over each entry point against the controls above:

- **Authentication and sessions**: unchanged since Phase 2 apart from the console sharing one in-flight refresh. No token is kept in browser storage; the refresh cookie is `HttpOnly`, `SameSite=Strict` and path-scoped.
- **Authorisation**: every route has exactly one permission and the role matrix is tested; route discovery fails the build if a route is unclassified. The only Phase 9 addition, `GET /users/analysts`, returns ids and names only.
- **Input handling**: CSV and JSON ingestion validate per row, reject card-like values and personal names, and are size- and rate-limited. Free-text fields (notes, evidence) are length-limited and checked for card numbers. All SQL goes through SQLAlchemy parameters; the dynamic DDL in `ensure-runtime-login` uses `psycopg.sql` identifiers and literals with a validated role name.
- **Output**: the console renders all API text through React (no `dangerouslySetInnerHTML`); the CSP blocks inline and third-party scripts.
- **Data at rest**: device ids and IPs are keyed hashes, passwords Argon2id, refresh tokens SHA-256; model artefacts are hash-verified before loading.
- **Supply chain**: lock files for Python (uv) and npm; CI audits both; container base images are official slim/alpine images.

## Known limitations

| Item | Plan |
|---|---|
| The migration (owner) account can still alter or drop anything, including the append-only triggers | Inherent to schema ownership. Only the one-shot migrate step has its password; in production a DBA would own provisioning |
| `ensure-runtime-login` needs an owner with `CREATEROLE` (the compose Postgres superuser) | In a managed database, create the login once by hand as described in DEPLOYMENT.md and skip the command |
| Rate limiting uses in-memory storage and the direct client IP | Fine for one API process. Behind a proxy, enable trusted proxy headers; for several processes, move limits to shared storage |
| Concurrent refreshes from two browser tabs can trip reuse detection and log the user out | Within one tab the console shares a single in-flight refresh (Phase 9). Across tabs it can still happen. Accepted: a grace window for the previous token would weaken replay detection, and the cost is one extra sign-in |
| No MFA | Out of scope for the simulation; documented as a production requirement |
| Demo accounts share one dev-only password from `.env.example` | Seed command refuses to run when `SENTINEL_ENV=production` |
| The body limit (4 MiB) can be smaller than the largest allowed REST batch if `SENTINEL_API_INGEST_MAX_RECORDS` is raised towards 10,000 | Raise `SENTINEL_REQUEST_MAX_BYTES` with it, or use CSV upload for large batches |
| Uploaded files sit in Postgres (`import_files`) until the worker processes them | Acceptable at simulation scale; deleted after processing |
| joblib/pickle artefacts can execute code when loaded | Only artefacts produced by `sentinel-ml`, registered with a verified hash, and re-verified at load time are ever loaded (Phase 7) |
| The CSP allows inline `style` attributes (`'unsafe-inline'` for styles only) because the chart library sets them | Scripts remain `'self'` only |
| Card-number detection can reject purely numeric 13–19-digit ids that happen to pass Luhn | Deliberately conservative; documented in DATA_DICTIONARY.md |

## Data protection

- No real personal data, card numbers (PAN/CVV) or bank credentials are collected. Ingestion rejects such fields and card-like values (see the Phase 3 table above).
- Device identifiers and IPs are stored as keyed hashes (HMAC-SHA256 with `SENTINEL_HASH_SALT`) because only equality checks are needed.
