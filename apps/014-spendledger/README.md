# SpendScope — SaaS Subscription Intelligence (App #14, O101)

**Every SaaS tool your company pays for — where do they overlap, what renews next, who owns it, and where is spend heading?**

Example: Slack $750/mo (50 seats) and Teams $6,000/yr (50 seats) both do Chat; Notion and Confluence both do Docs/Wiki. SpendScope flags the overlap and prices the consolidation ceiling per-seat (cheapest per-seat rate × largest seat count — Chat: keep one for ≈$500/mo, save up to $750/mo), warns that Teams auto-renews in 18 days but its 60-day notice window already passed, and forecasts the annual-contract lumps month by month on their actual renewal dates.

Downloadable Windows + Android app, local-first, no login. Distinct from SeatWarden (App #7, seat-level waste): SpendScope is portfolio intelligence — category overlap/duplicate tools, vendor concentration (share + HHI), contract/notice terms, renewal radar, 12-month cash forecast, owner gaps.

> Renamed from SpendLedger to SpendScope in v0.2.0 (name checked 2026-12-26: `spendscope` unregistered on npm and PyPI; unrelated products elsewhere also use the name). The downloadable v0.1.0 build below still carries the previous name until the next release; the app folder path is unchanged for now.

## Download (v0.1.0, previous name)
- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/spendledger-v0.1.0/app-debug.apk
- Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/download/spendledger-v0.1.0/SpendLedger_0.1.0_x64-setup.exe
- Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/spendledger-v0.1.0
Unsigned free builds: Windows SmartScreen "More info → Run anyway"; Android allow install from browser.

## Features
- Terminal: monthly run-rate + annualized spend in home currency (USD/INR/EUR/GBP), overlap ceiling with keeper math shown, renewals ≤30d, findings, category + vendor bars, ticker (tools, overlaps, top vendor, HHI, FX status, sample count)
- Live FX via Frankfurter (ECB daily reference, no key), cached with date; status is labelled **live / STALE / SAMPLE RATES** — built-in approximations and failed refreshes are never passed off as live; unknown currencies excluded from totals, never guessed (`docs/live-fx-proof.txt`)
- Portfolio register: tool/vendor/category/owner/department/amount/currency/cycle/seats/renewal/notice days/contract end/auto-renew/criticality, per-seat cost on every card, relative renewal labels ("in 18d · 13 Jan 2027")
- Overlap math: per-seat consolidation ceiling (cheapest per-seat × largest seat count), priciest-tool fallback without seat data; duplicate rows and case-variant categories handled
- Forecast: 12-month cash view with 12-month total + peak month; annual/quarterly lumps on actual occurrence dates (a renewal already passed this month is not re-counted), non-auto-renew contracts stop at term end; renewal radar with notice-passed warnings
- Honest empty state (zero portfolio = zero totals with next steps, no fake "clean" claim); labelled SAMPLE portfolio with renewal dates relative to today, sample banner + one-click removal, samples never silently mixed into your totals
- CSV import (quoted fields, currency symbols), formula-safe quoted CSV export, JSON backup, printable report

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest `src/lib.test.ts`) · Capacitor 7 Android (`com.adventurer.spendscope`) · Tauri 2 / Rust Windows (`src-tauri/`, `spendscope_lib`) · **Python FastAPI companion** (`server/`: subs CRUD + `/intelligence` overlap/concentration/renewals/forecast/findings, sample-FX labelling) · **PostgreSQL** schema (`server/schema.sql`) with SQLite fallback · **Docker** compose (api+postgres) · GitHub Actions CI/CD building APK + NSIS/MSI.

```
App (local-first) ── intelligence() in lib.ts ── Frankfurter FX (live, cached, stale-labelled)
server/ FastAPI ── same logic ── PostgreSQL / SQLite ── Docker compose
```

## Honest limits
No vendor/bank/card connection in v1 — intelligence runs on data you enter/import. Overlap saving is a ceiling if you consolidate to one tool, not a guarantee. FX is ECB daily reference, not your card rate. Forecast is contract math, not price-rise prediction. Sample data labelled SAMPLE.
