# CostWatcher — API & Cloud Cost Watcher

App #34 in the SaaS-Apps series (Tier A finale).

**Simple version:** import your cloud bill or API usage export and CostWatcher
shows daily spend, budget burn with projected month-end, spike anomalies, top
movers, untagged spend, and unit-price jumps — before the bill shocks. Sample
data is labelled SAMPLE, excluded from every total, and auto-clears on your
first real import or entry. Importing the same bill twice never double-counts.

## What it does
- Import CSV/JSON: AWS/Azure/GCP/FOCUS columns (`BilledCost`, `ChargePeriodStart`,
  `ProviderName`…) and API-provider usage aliases (`model`, `tokens`, `amount`)
  recognised; bad rows skipped and counted; secret-named columns dropped.
- Daily/weekly spend trend, per currency (currencies are never summed without a
  real FX rate; optional Frankfurter/ECB fetch, no key, failure = unknown).
- Budgets per provider/service: burn %, alert threshold, projected month-end from
  daily run-rate with covered-days honesty (partial month never faked as full).
- Anomaly spikes vs trailing 14-day median (needs 5+ prior days), top movers
  (7d vs prior 7d), unit-cost change detection, untagged/unowned share.
- Edit-in-place, backup JSON with restore, report Markdown + CSV export
  (escaped, formula-guarded, sample labelled), budget-review .ics reminder.
- Zero AI calls, no embedded keys, nothing leaves the device except the
  optional FX fetch you trigger.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion (`server/`, PostgreSQL schema + SQLite fallback, Docker).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest -q
```

## Download
Release `costwatcher-v0.1.0`: Android `CostWatcher-v0.1.0-debug.apk`,
Windows `CostWatcher_0.1.0_x64-setup.exe` / `CostWatcher_0.1.0_x64_en-US.msi`.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
- Projection is a run-rate, not a forecast model; low covered days = low confidence.
- Anomaly detection needs history; a brand-new service reads unknown, not safe.
- FX conversion uses one spot rate for all dates (labelled with fetch date).
- Credits/negative rows net into totals as imported.
