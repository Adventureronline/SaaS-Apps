# FreshPipe — Pipeline Freshness Monitor

**Simple version:** is the data actually fresh, or did the pipeline silently stall?

App #27 in the SaaS-Apps series (Tier A, Pipeline Freshness Monitor). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls.**

## What it does
- Import real pipeline run history CSV/JSON (`pipeline, owner, interval_minutes, sla_minutes, timestamp, status, rows_written, downstream`; Airflow/dbt-ish aliases like `dag_id`, `execution_date`, `state` accepted) or record a run manually. Bad rows skipped + counted, never guessed.
- Per pipeline: freshness lag = now − last successful run, judged against its SLA — **FRESH** (≤75% of SLA), **AT RISK** (>75%), **STALE** (>SLA), **FAILED** (latest run failed, lag still shown), **NEVER RAN** (no success ever), **UNKNOWN** (missing/unparseable timestamp or no SLA — never shown fresh).
- Missed-runs estimate, silent-failure warning (latest success wrote 0 rows vs healthy history median), volume anomaly (<50% / >200% of prior median), future-timestamp clock-skew flag (never negative lag), downstream impact list for stale/failed pipelines, per-pipeline run sparkline.
- Export incident brief (Markdown) + CSV (formula-guarded). Sample data labelled SAMPLE with relative timestamps, replaced on first real import; empty state reads "not checked yet", never as a finding.

## Honest limits
FreshPipe judges the run history you give it — no Airflow/dbt/cloud connector in v1, no alerting daemon; it checks when you open it. Rows-written unknown stays unknown (never treated as 0). Volume anomaly needs ≥2 prior successful runs.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.freshpipe`), Tauri (Windows, `freshpipe_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose) mirroring the same freshness rules.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `freshpipe-v0.1.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
