# Sentinel — Testing

How Sentinel is tested, how to run each suite, and what CI enforces. Results describe behaviour on synthetic data only.

## 1. Test layers

| Layer | Tool | Where | What it protects |
|---|---|---|---|
| Backend unit | pytest | `backend/tests/unit` | Pure logic with no database: validation rules, CSV reader, rule engine (hit, miss and boundary per rule), feature pipeline, model input vector, inference loader checks and explanations, PSI maths, security helpers, log redaction, request-size middleware |
| Backend integration | pytest + PostgreSQL | `backend/tests/integration` | API end to end against a real database: auth flow, route-by-role permission matrix, ingestion and duplicates, worker claim and retry, detection, scoring and alerts, cases and four-eyes, audit trail, model registry, monitoring and reporting, rate limits, database roles and schema |
| ML | pytest | `ml/tests` | Generator determinism, leakage-safe splits and features, metric functions against hand-computed cases, artefact manifests and hashes, a reproducible small experiment |
| Frontend component | Vitest + Testing Library (jsdom) | `frontend/src/**/*.test.tsx` | Severity and explanation components, API client refresh and errors, sign-in, navigation and page access by role, alert queue keyboard navigation, alert and case workflows including four-eyes rules |
| End to end | Playwright (Chromium) | `frontend/e2e` | One smoke path per role (admin, analyst, auditor) through the production build served by nginx against the real API and database |

## 2. Tests that guard the important properties

| Property | Test |
|---|---|
| Every route has exactly one permission, and each role gets exactly what it should | `tests/integration/test_permission_matrix.py` (discovers routes, so a new unprotected route fails the build) |
| History cannot be changed: append-only tables reject `UPDATE`, `DELETE`, `TRUNCATE` | trigger tests in `test_audit_log.py`, `test_ingestion.py`, `test_detection.py`, `test_alerts.py`, `test_cases.py`, `test_model_registry.py` |
| The runtime database role cannot write history or drop the triggers | `test_db_roles.py` |
| No future data leaks into features or splits | `ml/tests/test_splits_and_features.py`, `tests/unit/test_features.py` |
| Training and serving compute identical features | `tests/integration/test_feature_parity.py` |
| Fraud labels never enter the application | `test_ingestion.py` (label columns in an import are ignored and never stored), `ml/tests` (model inputs exclude label columns) |
| Escalated cases can only be closed by a second analyst | `test_cases.py` (service and database CHECK) and `workflows.test.tsx` (UI) |
| Stale edits return 409, illegal transitions are refused | `test_alerts.py`, `test_cases.py`, `test_users.py` |
| Model artefacts are verified before loading | `tests/unit/test_inference.py`, `test_model_registry.py` |
| Drift is computed correctly | `tests/unit/test_drift.py`, `test_monitoring.py` |
| Rate and size limits apply | `test_auth_flow.py` (login), `test_rate_limits.py`, `tests/unit/test_body_limit.py` |

## 3. Running the suites

All commands are from the repository root in PowerShell. The backend integration tests need the compose database (`docker compose up -d db`); they use the separate `sentinel_test` database and roll back after each test.

```powershell
cd backend; python -m uv sync --python 3.12; .\.venv\Scripts\python.exe -m pytest
```

Unit tests only (no database, a few seconds):

```powershell
cd backend; .\.venv\Scripts\python.exe -m pytest tests/unit
```

Static checks, exactly as CI runs them:

```powershell
cd backend; .\.venv\Scripts\python.exe -m ruff check .; .\.venv\Scripts\python.exe -m ruff format --check .; .\.venv\Scripts\python.exe -m mypy; .\.venv\Scripts\lint-imports.exe
```

ML:

```powershell
cd ml; python -m uv sync --python 3.12; .\.venv\Scripts\python.exe -m pytest
```

Frontend (type check, component tests with coverage, build):

```powershell
cd frontend; npm ci; npm run typecheck; npm run coverage; npm run build
```

End to end, against the running compose stack with demo users seeded (see the README quick start):

```powershell
cd frontend; $env:E2E_BASE_URL = "http://localhost:8089"; $env:SENTINEL_DEMO_PASSWORD = "Sentinel-Demo-2026!"; npm run e2e
```

Without `E2E_BASE_URL`, Playwright starts the Vite dev server on port 5173 instead. Use `localhost`, not `127.0.0.1`: the refresh cookie is `Secure`, and browsers only accept that over plain HTTP on `localhost`, so a page reload would sign you out. The sign-in rate limit is 10 per minute per client, so running the suite several times within a minute returns 429s; wait a minute between runs.

## 4. Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and on pull requests:

| Job | Steps |
|---|---|
| Backend | ruff lint and format check, mypy, import-linter, pytest with coverage against a PostgreSQL 16 service; coverage XML uploaded |
| ML | ruff, pytest |
| Frontend | type check, Vitest with coverage (lcov uploaded), production build |
| Dependency audit | `pip-audit` for backend and ML lock files, `npm audit` for the frontend |
| End to end | builds and starts the compose stack (database, migrations, API, nginx), seeds demo users with a password generated for the run, runs the Playwright smoke tests per role; traces and logs are kept on failure |
| Docker | compose file validation, backend and frontend image builds |

## 5. Latest results (Phase 10)

| Suite | Result |
|---|---|
| Backend | 682 passed; line coverage 96% |
| ML | 56 passed |
| Frontend component | 33 passed; line coverage 43% (pages are mostly covered by the end-to-end tests) |
| End to end | 3 passed (admin, analyst, auditor) |
| Dependency audit | no known vulnerabilities after the Phase 10 upgrades (see SECURITY.md) |

## 6. Clean-checkout walkthrough (Phase 10)

The 14 Definition of Done items (REQUIREMENTS.md §7) were walked through on a fresh copy of the repository, run as a separate compose project, following only the README. The ML pipeline used the `tiny` profile to keep it short; the API calls were the ones the console makes.

| # | Item | Result |
|---|---|---|
| 1 | Import synthetic transactions | 97,151 demo rows validated and stored in 70 s, scored in a further 39 s (target: 50,000 rows in under 60 s) |
| 2 | Inspect validation results | Malformed sample: 5 accepted, 9 rejected, 1 duplicate, with ten distinct reason codes including `sensitive_data_detected` |
| 3 | Run rule-based detection | Rule set v1 (12 rules) applied automatically after import |
| 4 | Run the ML pipeline | `sentinel-ml experiment --profile tiny` in 49 s; four models registered with verified hashes; random forest activated |
| 5 | Compare model results | Test PR-AUC on the tiny split: random forest 0.534, logistic regression 0.238, isolation forest 0.063, rules 0.025 |
| 6 | View flagged transactions | Alert queue ordered by priority |
| 7 | Understand why | Rule reasons in plain language plus model contributions |
| 8 | Create a case | Opened from an alert under review; the alert's transaction linked |
| 9 | Assign to an analyst | Reassigned to the lead analyst, who started work |
| 10 | Record findings and resolution | Note and evidence added; the assignee's own close of the escalated case refused (403 `not_reviewer`); the second reviewer recorded the outcome |
| 11 | Model and audit history | Seven audit entries for the case lifecycle; model activation audited; five stored evaluations per model |
| 12 | Reporting dashboards | Overview, monitoring overview and an on-demand drift snapshot |
| 13 | Run automated tests | From the clean copy: 265 backend unit tests, 33 component tests, 3 end-to-end tests passed |
| 14 | Follow setup instructions | Worked, after two fixes below |

API latency on the loaded database (through nginx, 20 requests each): list endpoints p95 15–30 ms, reporting overview p95 279 ms (target: list endpoints under 300 ms).

The walkthrough found two defects, both fixed in Phase 10:

- **Model registration failed on undefined metrics.** On a small dataset a split can have no fraud cases, so PR-AUC is NaN; the ML package wrote it as a bare `NaN`, which PostgreSQL `jsonb` rejects. Manifests and reports are now strict JSON (`null`), and the registry also reads `NaN` as null and refuses malformed JSON with a clear message.
- **The web proxy broke when the API container was recreated.** nginx resolved `api` once at startup; it now re-resolves through Docker's DNS.

The drift snapshot on this run showed a high score PSI because the tiny training set is not representative of the demo data; on the full model the score PSI is 0.013 (MODEL_CARD.md).

## 7. Known gaps

- Frontend component coverage is lowest on the data-heavy pages (models, rules, imports); those are exercised by the end-to-end smoke tests rather than component tests.
- The end-to-end tests are smoke paths on an empty database plus seeded users; the full alert and case lifecycle is tested at the API level, not through the browser.
- Performance and load are not tested beyond the demo dataset (about 97,000 transactions, imported and scored in under two minutes). The requirement's 250,000-transaction target was not loaded into the application; the 380,000-transaction `full` dataset is only used offline for training.
