# SpendLedger — SaaS Subscription Intelligence (App #14, O101)

**Every SaaS tool your company pays for — where do they overlap, what renews next, who owns it, and where is spend heading?**

Example: Slack $750/mo and Teams $6,000/yr both do Chat; Notion and Confluence both do Docs/Wiki. SpendLedger flags the overlap, prices the consolidation ceiling, warns that Teams auto-renews in 18 days but its 60-day notice window already passed, and forecasts the annual-contract lumps month by month.

Downloadable Windows + Android app, local-first, no login. Distinct from SeatWarden (App #7, seat-level waste): SpendLedger is portfolio intelligence — category overlap/duplicate tools, vendor concentration (share + HHI), contract/notice terms, renewal radar, 12-month cash forecast, owner gaps.

## Download
- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/spendledger-v0.1.0/app-debug.apk
- Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/download/spendledger-v0.1.0/SpendLedger_0.1.0_x64-setup.exe
- Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/spendledger-v0.1.0
Unsigned free builds: Windows SmartScreen "More info → Run anyway"; Android allow install from browser.

## Features
- Terminal: monthly run-rate + annualized spend in home currency (USD/INR/EUR/GBP), overlap ceiling, renewals ≤30d, findings, category + vendor bars, ticker (tools, overlaps, top vendor, HHI)
- Live FX via Frankfurter (ECB daily reference, no key), cached with date, stale labelled; unknown currencies excluded from totals, never guessed (`docs/live-fx-proof.txt`)
- Portfolio register: tool/vendor/category/owner/department/amount/currency/cycle/seats/renewal/notice days/contract end/auto-renew/criticality
- Forecast: 12-month cash view, annual/quarterly lumps in renewal month + renewal radar with notice-passed warnings
- CSV import, formula-safe CSV export, JSON backup, printable report, labelled SAMPLE portfolio

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest `src/lib.test.ts`) · Capacitor 7 Android (`com.adventurer.spendledger`) · Tauri 2 / Rust Windows (`src-tauri/`, `spendledger_lib`) · **Python FastAPI companion** (`server/`: subs CRUD + `/intelligence` overlap/concentration/findings) · **PostgreSQL** schema (`server/schema.sql`) with SQLite fallback · **Docker** compose (api+postgres) · GitHub Actions CI/CD building APK + NSIS/MSI.

```
App (local-first) ── intelligence() in lib.ts ── Frankfurter FX (live, cached)
server/ FastAPI ── same logic ── PostgreSQL / SQLite ── Docker compose
```

## Honest limits
No vendor/bank/card connection in v1 — intelligence runs on data you enter/import. Overlap saving is a ceiling if you consolidate to the priciest tool in the category, not a guarantee. FX is ECB daily reference, not your card rate. Forecast is contract math, not price-rise prediction. Sample data labelled SAMPLE.
