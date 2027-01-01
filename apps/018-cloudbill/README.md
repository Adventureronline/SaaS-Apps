# CloudBill — Cloud Cost Attribution (App #18, O102) · v0.3.0

**Cloud bill arrives. Who owns every dollar?** Import the bill CSV, allocate by team/product/environment tags, price the untagged and idle waste, forecast next months, track the savings.

Example: old-worker EC2 $420/mo, no tags, 3% utilisation — HIGH finding, stop it. ml-train dev $980/mo at 18% — rightsizing candidate.

Renamed from CostLedger; saved bills/settings migrate automatically from the old `cl-*` storage keys to `cloudbill-*` on first launch.

## Features
- 3-step onboarding (export → import → fix the waste), explore-the-sample, or **Start blank**
- Labelled SAMPLE bill: 14 rows over the last 3 months (relative to today, so it never goes stale) — latest month itemised across AWS/GCP/Azure, earlier months as provider account totals. The first real import **or manual record** clears it; sample and real rows are never mixed in totals, and CSV exports carry a `sample` label column that round-trips on re-import
- Import real bill exports, recognised by header signature: AWS CUR legacy (`lineItem/UnblendedCost`, `resourceTags/user:team`) and snake_case Data Exports, GCP BigQuery billing export (`service.description`, `invoice.month`, credits netted against pre-credit cost), Azure Cost Management (`CostInBillingCurrency`, `MeterCategory`, JSON `Tags`), FOCUS, or plain date,provider,service,resource,cost,currency,team,product,env,utilization,tags. Quoted fields (commas, `""` escapes, embedded newlines), BOM, `;`/tab delimiters, `$1,240.50`, decimal-comma and tiny exponent (`1.23E-4`) amounts handled; exact duplicates dropped (identical hourly CUR lines kept), invalid amounts/dates skipped, both counted in the import message. **Re-importing the same file dedupes — totals never double**
- Allocation bars by team / product / env / provider / service, latest month
- **Grouped findings** sorted by severity then monthly equivalent: line items are grouped by provider+service+resource first, so 240 hourly CUR rows for one idle VM are ONE finding priced over the covered period with a run-rate monthly equivalent — never 240 "/mo" findings. Untagged (missing team/product/env), idle <10%, low use <30% (cost-weighted utilisation, only claimed when every line carries it — unknown is never idle), expensive non-prod
- **Partial-month fix:** growth compares daily run-rates, never a partial month against a full one. Coverage: rows all dated the 1st are monthly totals covering the whole month; dated line items cover their first-to-last span. E.g. 10 days into Feb at $1,200 vs a full Jan at $3,100 is `(1200/10)/(3100/31)-1 = +20%`, not −61%. The projected full month is daily rate × days in month; the 6-month forecast grows that daily rate (capped −20%…+30%/mo) over each future month's real day count, with a confidence label. One month only → growth is **unknown** and the forecast is a flat run-rate, not a crash or a fake 0%
- **Month-over-month anomalies:** per-resource daily-rate spike vs the previous month (≥50% and ≥$50/mo run-rate increase). No prior-month data = status **unknown**, never "ok"
- **Savings tracker:** track any finding into an action with owner, status (open/done/dismissed), expected $/mo and realised $/mo entered on done (blank = unknown, counted separately); expected-vs-realised totals, edit-in-place, formula-guarded CSV export
- **Rightsizing price check (Azure, live):** no-key lookup against the Azure Retail Prices API (`https://prices.azure.com/api/retail/prices`, `armSkuName` + `armRegionName` + Consumption + primary meter), monthly estimate = hourly × 730h, every result stamped with source + checked-at. SKU/region/currency are allowlist-validated before they reach the OData filter. A failed/empty lookup is an **unknown** price — no saving is invented. AWS Price List is bulk-file / signed-API only, so it is deliberately not embedded and no AWS price is guessed
- Manual add + **edit-in-place** for bill records (editing a sample row adopts it as real and clears the rest; duplicate-creating edits are rejected)
- Live FX Frankfurter (USD base; home USD/INR/EUR/GBP/JPY, 29 bill currencies fetched): v2 primary, deprecated v1 as fallback; payloads validated (base/core currencies/real dates) before replacing cache, labelled with source + oldest rate date in the set. Until a live fetch succeeds the rates stay labelled **SAMPLE**; a failed fetch keeps the label and says freshness is unknown. Bad rates are sanitised and currencies without a rate are excluded, never guessed. Live proof: `docs/live-fx-proof.txt`
- Row filter, formula-guarded CSV export, **JSON backup + restore** (rows, savings actions, home currency, FX provenance; legacy bare-array backups still restore; hostile/invalid rows skipped and counted, sample rows dropped when a real bill is present), print report; SAMPLE rows badged

## Stack & architecture
React 19 + TypeScript + Vite · Capacitor 7 Android (`com.adventurer.cloudbill`) · Tauri 2/Rust Windows (`cloudbill_lib`) · GitHub Actions APK+NSIS/MSI
`server/` Python FastAPI (`/rows` CRUD with dedupe + edit, `/attribution` with partial-month coverage/grouped findings/anomalies/forecast, `/actions` savings tracker, `/export.csv` formula-guarded, `/rightsizing/azure-url` validated Azure query builder, `/health`) + PostgreSQL `schema.sql` (SQLite fallback) + Docker/compose (api+postgres). Run: `cd server && docker compose up --build`, docs http://localhost:8000/docs

## Downloads (v0.3.0)
Release tag `costledger-v0.3.0` — links activate when that release is published:
- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.3.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.3.0/CloudBill_0.3.0_x64-setup.exe
  · MSI: https://github.com/Adventureronline/SaaS-Apps/releases/download/costledger-v0.3.0/CloudBill_0.3.0_x64_en-US.msi
Unsigned free builds: Windows More info → Run anyway; Android install anyway.

## Honest limits
No live cloud account connection — bill import only (Azure retail prices are the one live price lookup; AWS prices are not fetched, see above). Utilisation only as good as imported data. Coverage is inferred from row dates: a month whose rows are all dated the 1st is read as a monthly total, dated rows as covering their first-to-last span — a partial export that starts mid-month therefore annualises from its span. Forecast is capped run-rate math, not a promise. Credits/refunds (negative lines) are skipped on import, not netted (GCP `credits_total` is netted). FX is daily reference rates, not intraday market rates. Azure retail prices are undiscounted list prices, not your negotiated rate.
