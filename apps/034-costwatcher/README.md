# CostWatcher — API & Cloud Cost Watcher

App #34 in the SaaS-Apps series (Tier A finale). **v0.2.0 advance pass.**

**Simple version:** import your cloud bill or API usage export (with a preview
before anything is committed) and CostWatcher shows daily spend, budget burn
with projected month-end, spike/drop anomalies, top movers, untagged spend,
and unit-price jumps — before the bill shocks. Sample data is labelled
SAMPLE, excluded from every total/export/backup, and auto-clears (sample
budget too) on your first real import or entry. Importing the same bill twice
never double-counts; hourly/per-resource rows aggregate instead of vanishing.

## What it does
- Import presets with preview + column mapping + skip reasons: AWS CUR
  (`lineItem/*`), AWS Cost Explorer (JSON pivot + wide CSV), Azure
  (`BillingCurrencyCode`, `MeterCategory`…), GCP nested billing export
  (`service.description`, credits), FOCUS (`EffectiveCost` beats
  `BilledCost`, `ChargeCategory` credits/one-offs), OpenAI/Anthropic usage
  buckets (epoch dates; tokens × dated price table, labelled ESTIMATE;
  unknown model = skipped, never $0). Provider-less files use your default
  provider/currency pickers. EU semicolon CSV + locale numbers
  (`1.234,56`) recognised; secret-named columns dropped, secret values
  redacted, SAMPLE rows refused on import.
- Full-precision money internally (10000 × $0.004 = $40, not $0); rounding
  is display-only. Gross vs credits vs net per currency; currencies never
  summed without a real FX rate (Frankfurter v1, base-validated, rate+date
  stored; partial conversion keeps unknown currencies separate).
- Projection honesty: covered days = distinct days with data; a single
  monthly row is never run-rated ×31; stale data (>7 days) reads unknown;
  one-offs/credits excluded from the run-rate and flagged; future-dated rows
  excluded and counted. Budgets with no matching/stale data or a currency
  mismatch read **unknown**, never ok.
- Anomalies on calendar days (credits never lower the baseline): spikes,
  new spend, drop-to-zero, with price-vs-quantity effect split, linked rows,
  configurable ratio/min-excess, and acknowledge. Period compare (7d/30d/
  month vs previous), breakdown drill-down with search, budget edit,
  reconcile against a typed invoice total.
- Live list-price checks (Azure Retail Prices, OpenRouter models) labelled
  list ≠ billed; failure = unknown. Zero AI calls, no embedded keys.
- Edit-in-place with dedupe, undo, backup JSON with replace **and merge**
  restore, destructive actions confirm, report Markdown + CSV export
  (escaped, formula-guarded and re-importable, real entries only),
  budget-review .ics reminder.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion (`server/`, PostgreSQL schema + SQLite fallback, Docker). The
server mirrors the engine, rejects secret fields/values and NaN, and keeps
full precision.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest -q
```

## Download
Release `costwatcher-v0.2.0`: Android `CostWatcher-v0.2.0-debug.apk`,
Windows `CostWatcher_0.2.0_x64-setup.exe` / `CostWatcher_0.2.0_x64_en-US.msi`.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
- Projection is a run-rate, not a forecast model; missing days read as
  uncovered, stale data reads unknown rather than guessing.
- Token-cost estimates use a dated built-in price table; your negotiated
  rates may differ — estimates are always labelled.
- List prices (Azure/OpenRouter) are not your billed prices.
- FX conversion uses one spot rate for all dates (labelled with rate date).
- Anomaly detection needs history; a brand-new service reads unknown, not safe.
