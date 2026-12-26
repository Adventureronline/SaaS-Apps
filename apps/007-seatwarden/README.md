# SeatWarden — Subscription & Software Seat Auditor (App #007, O30)

**Which software seats are we paying for that nobody actually uses — and what
is that costing every month?** Import what you're billed for and who actually
uses it; SeatWarden reconciles the two and shows the exact reclaim list with
the money attached, before renewal day. Local-first Windows + Android app, no
login, no cloud.

## ⬇ Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/seatwarden-v0.1.0/app-debug.apk)
- Windows: [SeatWarden_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/seatwarden-v0.1.0/SeatWarden_0.1.0_x64-setup.exe) · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/seatwarden-v0.1.0/SeatWarden_0.1.0_x64_en-US.msi)
- Release: https://github.com/Adventureronline/SaaS-Apps/releases/tag/seatwarden-v0.1.0

Unsigned free-only installers: SmartScreen *More info → Run anyway* / Android
*Install anyway* warnings are expected.

## What it does

- **Reconciliation engine:** unused seats (bought − assigned), ghost seats
  (inactive over a configurable 30/60/90 days, or no last-active date), seats
  held by leavers, duplicate tools in the same category, monthly/yearly waste
  per tool — every number traceable to your rows, no industry averages.
- **Theatre seat map** per subscription: gold = active, hollow dashed =
  ghost, rose ✕ = leaver, outlined = unassigned (30-seat preview +N).
- **Two-CSV import with preview-before-apply:** billed (tool, seats, price,
  cycle, currency, renewal) and users (tool, person, email, last login,
  status). Tolerant headers, dedupe, Excel-mangle warnings, idempotent
  re-import. Dates day-first or ISO.
- **Live currency conversion** via Frankfurter (ECB reference rates, no key):
  USD/EUR/GBP/INR, home-currency setting, cached rate date always shown,
  offline = labelled stale, manual rate override. Annual prices normalized to
  monthly, labelled.
- **Renewal true-up:** days to renewal, notice-window deadline (flagged when
  passed), "cut X seats before this date to save Y/year" action list.
- **Savings ledger:** mark seats reclaimed / cut unassigned seats; realized
  yearly total with date and evidence. Finance CSV export (formula-injection
  neutralized), printable report, JSON backup/restore, renewal alerts.

## Verified live (2026-12-25)

Frankfurter `api.frankfurter.dev/v1/latest` — HTTP 200, CORS `*`, rate date
2026-12-24: USD→INR 92.89, EUR 0.93502, GBP 0.78278 (EUR/GBP/INR bases also
checked). Proof: `docs/live-fx-proof.txt`, reproduce `node scripts/fx-proof.mjs`.
Tests: 12/12 vitest (reconciliation incl. the 50-seat/$180 example, annual
normalization, FX cross-rates, CSV dedupe/preview, renewal/notice, savings).

## Honest limits

SeatWarden finds and prices waste from data you import — it does not connect
to vendors, read real usage, or cancel anything. Ghost status is only as good
as your last-active data. FX is ECB daily reference, not a transaction rate.
Savings are realized only when you actually cut the seat at the vendor.
Data stays on-device; only FX requests leave it (no data sent).

## Develop

React + TypeScript + Vite, Capacitor (Android), Tauri (Windows).
`npm test`, `npm run build`, `node scripts/make-icons.mjs`.

## Stack & architecture

**Stack:** React 19 + TypeScript + Vite (shared UI/domain code in `src/`,
pure logic in `src/lib.ts` with Vitest tests in `src/lib.test.ts`) ·
Capacitor 7 (Android shell + local notifications) · Tauri 2 / Rust
(Windows shell, `src-tauri/`) · GitHub Actions CI/CD
(`.github/workflows/build-seatwarden.yml`) building the APK + NSIS/MSI
installers attached to GitHub Releases. Local-first: records persist in
on-device local storage, JSON backup/restore moves data PC ↔ phone, no
account and no app server.

```text
src/App.tsx (Reconciliation / Seat Map / Renewals / Savings Ledger)
  -> src/lib.ts   unused/ghost/leaver reconciliation, waste math in minor
                  units, two-CSV import preview/dedupe, renewal windows
  -> live FX      Frankfurter API (api.frankfurter.dev, ECB reference
                  rates, CORS-open, no key); cached rate date always
                  shown, offline rates labelled stale
  -> local storage + Capacitor local notifications (Android)
```

Imported billing/user rows never leave the device; the FX request carries
only currency codes. No vendor connection, no usage telemetry, nothing is
cancelled automatically. Proof: `docs/live-fx-proof.txt`.
