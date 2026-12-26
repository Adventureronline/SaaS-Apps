# CloudBill — Cloud Cost Attribution (App #18, O102)

**Cloud bill arrives. Who owns every dollar?** Import the bill CSV, allocate by team/product/environment tags, price the untagged and idle waste, forecast next months.

Example: old-worker EC2 $420/mo, no tags, 3% utilisation — HIGH finding, stop it. ml-train dev $980/mo at 18% — rightsizing candidate.

Renamed from CostLedger in v0.2.0; saved bills/settings migrate automatically from the old `cl-*` storage keys to `cloudbill-*` on first launch.

## Features
- 3-step onboarding (export → import → fix the waste), explore-the-sample, or **Start blank**
- Labelled SAMPLE bill: 14 rows over the last 3 months (relative to today, so it never goes stale) — latest month itemised across AWS/GCP/Azure, earlier months as provider account totals; replaced on first import
- Import real bill exports, recognised by header signature: AWS CUR legacy (`lineItem/UnblendedCost`, `resourceTags/user:team`) and snake_case Data Exports, GCP BigQuery billing export (`service.description`, `invoice.month`, credits netted against pre-credit cost), Azure Cost Management (`CostInBillingCurrency`, `MeterCategory`, JSON `Tags`), FOCUS, or plain date,provider,service,resource,cost,currency,team,product,env,utilization,tags. Quoted fields (commas, `""` escapes, embedded newlines), BOM, `;`/tab delimiters, `$1,240.50`, decimal-comma and tiny exponent (`1.23E-4`) amounts handled; exact duplicates dropped (identical hourly CUR lines kept), invalid amounts/dates skipped, both counted in the import message
- Allocation bars by team / product / env / provider / service, latest month
- Findings sorted by severity then cost: untagged (missing team/product/env), idle <10%, low use <30%, expensive non-prod
- History + 6-month forecast (capped growth, labelled contract math)
- Live FX Frankfurter (USD base; home USD/INR/EUR/GBP/JPY, 29 bill currencies fetched): v2 primary, deprecated v1 as fallback (re-checked 2026-12-26 — v2 core rate date 2026-12-27 vs v1 2026-12-24); payloads validated (base/core currencies/real dates) before replacing cache, labelled with the oldest rate date in the set; bad rates are sanitised and currencies without a rate are excluded, never guessed. Live proof: `docs/live-fx-proof.txt`
- Row filter, export formula-guarded CSV, JSON backup, print report; SAMPLE rows badged

## Stack & architecture
React 19 + TypeScript + Vite · Capacitor 7 Android (`com.adventurer.cloudbill`) · Tauri 2/Rust Windows (`cloudbill_lib`) · GitHub Actions APK+NSIS/MSI
`server/` Python FastAPI (`/rows`, `/attribution`, `/health`) + PostgreSQL `schema.sql` (SQLite fallback) + Docker/compose (api+postgres). Run: `cd server && docker compose up --build`, docs http://localhost:8000/docs

## Downloads
Latest published release is still the pre-rename **v0.1.0** (installers carry
the CostLedger name; the CloudBill v0.2.0 source in this folder is not yet
released):
- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.1.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.1.0/CostLedger_0.1.0_x64-setup.exe
  · MSI: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.1.0/CostLedger_0.1.0_x64_en-US.msi
Unsigned free builds: Windows More info → Run anyway; Android install anyway.

## Honest limits
No live cloud account connection v1 — bill import only. Utilisation only as good as imported data. Forecast is capped-growth math, not a promise. Credits/refunds (negative lines) are skipped on import, not netted (GCP `credits_total` is netted). FX is daily reference rates, not intraday market rates.
