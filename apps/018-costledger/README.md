# CostLedger — Cloud Cost Attribution (App #18, O102)

**Cloud bill arrives. Who owns every dollar?** Import the bill CSV, allocate by team/product/environment tags, price the untagged and idle waste, forecast next months.

Example: old-worker EC2 $420/mo, no tags, 3% utilisation — HIGH finding, stop it. ml-train dev $980/mo at 18% — rightsizing candidate.

## Features
- Import AWS/GCP/Azure-style bill CSV (date,provider,service,resource,cost,currency,team,product,env,utilization,tags); tags `team=core;env=prod` parsed
- Allocation bars by team / product / env / provider, latest month
- Findings: untagged (missing team/product/env), idle <10%, low use <30%, expensive non-prod
- History + 6-month forecast (capped growth, labelled contract math)
- Live FX Frankfurter/ECB, cached with date; unknown currencies excluded, never guessed
- Export formula-guarded CSV, JSON backup, print report; SAMPLE labelled

## Stack & architecture
React 19 + TypeScript + Vite · Capacitor 7 Android · Tauri 2/Rust Windows · GitHub Actions APK+NSIS/MSI
`server/` Python FastAPI (`/rows`, `/attribution`, `/health`) + PostgreSQL `schema.sql` (SQLite fallback) + Docker/compose (api+postgres). Run: `cd server && docker compose up --build`, docs http://localhost:8000/docs

## Downloads
- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.1.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.1.0/CostLedger_0.1.0_x64-setup.exe
Unsigned free builds: Windows More info → Run anyway; Android install anyway.

## Honest limits
No live cloud account connection v1 — bill import only. Utilisation only as good as imported data. Forecast is capped-growth math, not a promise.
