# FreshPipe — Pipeline Freshness Monitor

**Simple version:** is the data actually fresh, or did the pipeline silently stall?

App #27 in the SaaS-Apps series (Tier A, Pipeline Freshness Monitor). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls.**

## What it does
- **GitHub Actions live fetch (v0.2.0):** enter a public `owner/repo` (strictly validated, no key/login) and FreshPipe fetches the latest 50 workflow runs from `api.github.com`; each workflow becomes a pipeline, with source URL + checked-at shown. A refused/failed fetch (403 rate limit, 404/private, offline) reads **UNKNOWN** with a clear message — existing data is kept, never counted fresh or zero. No SLA is guessed: fetched pipelines read UNKNOWN (lag shown) until you set an SLA via Edit.
- Import real pipeline run history CSV/JSON (`pipeline, owner, interval_minutes, sla_minutes, timestamp, status, rows_written, downstream`; aliases like `dag_id`, `execution_date`, `state` accepted), **native dbt `run_results.json`** (timing `completed_at` / `execution_time` / `generated_at`, `rows_affected`) and **Airflow `{"dag_runs":[…]}`** (`end_date` preferred), or record a run manually. Epoch timestamps (seconds/ms) parse. Bad rows skipped + counted, never guessed.
- Per pipeline: freshness lag = now − last successful run, judged against its SLA — **FRESH** (≤75% of SLA), **AT RISK** (>75%), **STALE** (>SLA), **FAILED** (latest run failed, lag still shown), **NEVER RAN** (no success ever), **RUNNING** (run in progress, none succeeded yet), **UNKNOWN** (missing/unparseable timestamp, unknown status, or no SLA — never shown fresh). Pipeline config (SLA/owner) comes from the latest-timestamp row, not file order.
- Missed-runs estimate, silent-failure warning (latest success wrote 0 rows vs healthy history median), volume anomaly (<50% / >200% of prior median), future-timestamp clock-skew flag (never negative lag), downstream impact list for stale/failed pipelines, per-pipeline run sparkline.
- Re-import **dedupes/upserts** (pipeline+timestamp+status) instead of double-counting; edit SLA/owner/interval in place, delete a pipeline or a single run. Raw-run **backup export (.json) restores** by importing it back (round-trip tested; only whitelisted fields, secrets in a hostile file are dropped).
- Export incident brief (Markdown) + CSV (formula-guarded, with source/checked-at provenance). Sample data labelled SAMPLE everywhere — banner, card names, export filenames, CSV rows and brief — and purged on the first real import or successful live fetch; empty state reads "not checked yet", never as a finding.

## Honest limits
FreshPipe judges the run history you give it plus public GitHub Actions runs — no Airflow/dbt/cloud connector (native file import instead), no private-repo access (no key is used), no alerting daemon; it checks when you open it. Unauthenticated GitHub fetches are rate-limited by GitHub. Rows-written unknown stays unknown (never treated as 0). Volume anomaly needs ≥2 prior successful runs.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.freshpipe`), Tauri (Windows, `freshpipe_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose) mirroring the same freshness rules.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `freshpipe-v0.2.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
