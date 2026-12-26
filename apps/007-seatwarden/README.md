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

> The downloads above are the v0.1.0 release. The source in this folder is
> ahead of it (2026-12-26 advance pass below) and has not been re-released yet.

## What it does

- **Reconciliation engine:** unused seats (bought − assigned), ghost seats
  (inactive over a configurable 30/60/90 days, or no/invalid/future
  last-active date), seats held by leavers, duplicate tools in the same
  category, monthly/yearly waste per tool — every number traceable to your
  rows, no industry averages. Money is integer minor units end-to-end
  (annual/FX rounding at the per-seat step, cents shown when they exist),
  waste is capped at actual spend when more people are assigned than seats
  bought (flagged as over-assigned), and duplicate person rows count once.
- **Theatre seat map** per subscription: gold = active, hollow dashed =
  ghost, rose ✕ = leaver, outlined = unassigned (60-seat preview +N).
- **Two-CSV import with preview-before-apply:** billed (tool, seats, price,
  cycle, currency, renewal) and users (tool, person, email, last login,
  status). Tolerant headers ("Price per seat (USD)", "Email address"),
  thousands separators, currency symbols/names, dedupe by email *and* person
  (a fresher duplicate row updates the first; reclaimed people can rejoin),
  re-dedupe at apply time, orphan-tool and Excel-mangle warnings, unknown
  currency/invalid dates flagged instead of silently guessed. Dates
  day-first, ISO, or `15 Mar 2027`; impossible dates (31 Feb) are rejected.
- **Live currency conversion** via Frankfurter **v2** reference rates
  (no key; v1 is deprecated and kept only as fallback): USD/EUR/GBP/INR,
  home-currency setting, rate date and age always shown, rates older than
  4 days labelled STALE, manual override bound to the currency it was
  entered for. Annual prices normalized to monthly, labelled. Reclaim/cut
  actions refuse to record a ₹0 saving when no FX rate exists.
- **Renewal true-up:** days to renewal, notice-window deadline (flagged when
  passed), "cut X seats before this date to save Y/year" action list.
- **Savings ledger:** mark seats reclaimed / cut unassigned seats; realized
  yearly total with date and evidence. Finance CSV export (own + home
  currency, FX date, formula-injection neutralized), printable report,
  JSON backup/restore (shape-validated), renewal alerts.
- **Onboarding:** empty-state 3-step guide; labelled samples are fictional
  people across 5 tools / 4 currencies with dates relative to the day they
  are loaded (duplicate category, passed notice deadline, urgent renewal),
  with a clear-samples banner.

## Verified live (2026-12-26)

Frankfurter **v2** `api.frankfurter.dev/v2/rates?base=USD&quotes=INR,EUR,GBP`
— HTTP 200, CORS `*`, rate date **2026-12-26**: EUR 0.93534, GBP 0.78216,
INR 92.78 per USD. Real seat amounts at those rates: $15.00 → ₹1,391.70,
€6.50 → ₹644.76, £11.99 → ₹1,422.26, ₹650 → $7.01, $180 → €168.36.
v1 still answers (rate date 2026-12-24) but sends a `Deprecation` header
pointing at v2, so v2 is primary and v1 fallback. Proof:
`docs/live-fx-proof.txt`, reproduce `node scripts/fx-proof.mjs`.
Tests: 26/26 vitest (reconciliation incl. the 50-seat/$180 example,
over-assigned waste cap, integer minor units, ghost boundaries, FX
staleness + v2/v1 payload parsing at live values, CSV traps/dedupe,
relative-date samples, renewal/notice, savings).

## Honest limits

SeatWarden finds and prices waste from data you import — it does not connect
to vendors, read real usage, or cancel anything. Ghost status is only as good
as your last-active data. FX is a daily reference rate, not a transaction rate.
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
  -> live FX      Frankfurter v2 API (api.frankfurter.dev/v2/rates,
                  reference rates, CORS-open, no key; deprecated v1 as
                  fallback); rate date/age always shown, >4d = STALE
  -> local storage + Capacitor local notifications (Android)
```

Imported billing/user rows never leave the device; the FX request carries
only currency codes. No vendor connection, no usage telemetry, nothing is
cancelled automatically. Proof: `docs/live-fx-proof.txt`.
