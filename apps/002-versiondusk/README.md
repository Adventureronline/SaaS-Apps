# VersionDusk — API Deprecation Tracker

**Know before it breaks.** App #002 of the SaaS 200 campaign (idea N152, Tier A).
A downloadable, local-first sunset radar for Windows and Android: every API,
runtime, framework and SDK version you depend on, when it gets retired, what to
move to, and the migration checklist to get there — each warning traceable to a
source with a last-checked timestamp.

## Download & install

Direct downloads (v0.3.0, no sign-in needed):

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/versiondusk-v0.3.0/app-debug.apk)
- **Windows:** [VersionDusk_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/versiondusk-v0.3.0/VersionDusk_0.3.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/versiondusk-v0.3.0/VersionDusk_0.3.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/versiondusk-v0.3.0

Installers are unsigned (free-only campaign), so Windows SmartScreen / Android
"unknown apps" warnings are expected — *More info → Run anyway* / *Install anyway*.

## What it does

- **Dusk Board:** sunset-timeline arc plotting every dependency by retirement
  date (labels de-collided, keyboard-openable), a summary strip (active /
  urgent / undated / next deadline), urgency bands (already sunset / ≤30d /
  ≤90d / ≤1y / calm / no date), exact countdowns, deprecated date, migration
  progress, stale-check flags, replacement and status on every card.
- **Onboarding:** empty board explains the job in three steps (import → check
  live → migrate) with import / samples / manual-track entry points; a ledger
  whose records are all done/ignored shows a calm-sky state, not the
  first-run hero. Labelled samples are a realistic stack (Django 4.2.7,
  Node.js 22.11.0, Python 3.11.9, PostgreSQL 15.8, Redis 7.2.4, React 18.3.1…)
  spanning every band, with illustrative dates relative to today — explicitly
  not official deadlines — and never duplicate on repeat clicks.
- **Import real input:** paste or open a lockfile — `package-lock.json`,
  `yarn.lock` (v1 + Berry), `go.mod`, `Cargo.lock`, `composer.lock`
  (auto-detected, exact installed versions, deduped, malformed entries
  skipped and counted) — or `package.json` (dependencies, devDependencies,
  `engines.node`), `requirements.txt`, or CSV. The preview is a re-import
  diff: new / upgraded-or-downgraded (old → new) / no-longer-present /
  unchanged. Version changes update in place (checklist and owner kept,
  the old sunset date resets to unknown until a live check); removals only
  happen on opt-in and only for records previously imported from the same
  file. Re-importing the same file never duplicates.
- **Live EOL intelligence:** one-tap per-dependency checks and
  **Check all live** bulk enrichment against the public
  [endoflife.date](https://endoflife.date) API (CORS-open, no key), matched to
  the version you actually run. Coverage was audited live on 2026-12-26
  against current versions — Node.js 24/22/20, Python 3.14/3.13/3.11,
  React 19/18, Next.js 16, Angular 20, Vue 3.5, Express 5, Django 5.2/4.2,
  PostgreSQL 17/15, MySQL 8.4, MongoDB 8.0, Redis 8.2, PHP 8.4, Go 1.25,
  .NET 9, Kubernetes 1.34, Ubuntu 24.04 all resolve to the correct cycle and
  published EOL date (or an honest "not published" for React/Vue/Express).
  Products endoflife.date does not track (TypeScript, Vite, Webpack, Flask,
  plain "Java", lodash, axios…) are labelled "No live EOL source" up front
  instead of failing after a tap; Java asks for the distribution (Oracle JDK /
  Temurin / Corretto are tracked). Dates are shown exactly as published,
  including `eol: true` = already end-of-life with no exact date. Proof of
  live values: `docs/live-eol-proof.txt` (reproduce with
  `node scripts/eol-proof.mjs`). Bulk checks group by product (one request
  per product, sequential with a polite pause, progress + stop); a failed
  fetch leaves those records unknown — never "safe" — and the run
  continues. Cycle matching never falls back below a product's real cycle
  granularity (Python 3.99 does not inherit a stray "3" EOL): an absent
  release line reads unknown instead of a wrong date. Every live result
  shows its source and checked-at date.
- **Deprecation header probe:** fetch a real API URL and read its
  `Deprecation` (RFC 9745) / `Sunset` (RFC 8594) / `Link` headers; save the
  evidence against a tracked dependency with a last-checked timestamp.
- **Migration tracker:** per-dependency checklist, status
  (watching/migrating/done/ignored), owner, source URL, notes and history log.
- **Alerts:** local notifications 90 / 30 / 14 / 7 days before each sunset.
  Android holds them in the background; on Windows/web they are a plan that
  only fires while the app is open, and the app says so. Turning alerts off
  cancels pending Android reminders.
- **Vault:** JSON backup/restore (round-trip tested: checklists, history,
  origin and last-checked stamps survive; invalid/duplicate records are
  skipped and counted), CSV export, sample clearing, privacy notes.
  Exports strip unsafe (`javascript:`/`data:`) links, embedded credentials
  and secret-looking URL parameters, and guard spreadsheet formula
  injection. Local-first, no login, no cloud, no analytics.

## Honest limits

- endoflife.date covers runtimes/frameworks/platforms, not every vendor API
  or library. Client libraries that share a server's name (npm `redis`,
  `mongodb` drivers) can match server cycles — check the version meaning
  before trusting a match; driver versions usually match no cycle and stay
  unknown.
  For vendor APIs (Stripe, Twilio, …) add the sunset date manually with the
  vendor's notice as the source link, or probe the API's headers.
- Header probing is bounded by CORS: browsers only see headers the server
  exposes (`Access-Control-Expose-Headers`). A blocked/empty probe is reported
  as exactly that — it never proves an API is safe from deprecation.
- Unknown dates stay unknown. VersionDusk never fabricates precision.
- Sample records are opt-in, labelled SAMPLE (including in CSV/JSON
  export), with illustrative relative dates, and are excluded from board
  totals, the timeline and alerts. The first real import, manual add or
  live check auto-clears them; adopting one ("Make it mine" in the editor,
  or live-checking it) keeps that record as real.
- Importers never invent versions: `workspace:*`, git/file specs, `latest`,
  direct-URL requirements and environment markers yield "version not pinned",
  and impossible dates (2027-02-30) are rejected rather than rolled over.
  Corrupted storage / backup records are repaired or skipped, never crash.

## Develop

```bash
npm install
npm test        # vitest: countdowns, lockfile/import parsers + diff, CSV/backup safety, headers, EOL matching, enrich-all
npm run build   # tsc + vite production build
node scripts/eol-proof.mjs   # live endoflife.date proof
```

Android (Capacitor) and Windows (Tauri) shells share this codebase; installers
are built by GitHub Actions (`.github/workflows/build-versiondusk.yml`) on
manual dispatch or a `versiondusk-v*` release tag.

## Stack & architecture

**Stack:** React 19 + TypeScript + Vite (shared UI/domain code in `src/`,
pure logic in `src/lib.ts` with Vitest tests in `src/lib.test.ts`) ·
Capacitor 7 (Android shell + local notifications) · Tauri 2 / Rust
(Windows shell, `src-tauri/`) · GitHub Actions CI/CD
(`.github/workflows/build-versiondusk.yml`) building the APK + NSIS/MSI
installers attached to GitHub Releases. Local-first: records persist in
on-device local storage, JSON backup/restore moves data PC ↔ phone, no
account and no app server.

```text
src/App.tsx (Dusk Board / Ledger / Import / Vault)
  -> src/lib.ts   countdowns, package.json/requirements.txt/CSV parsers,
                  Deprecation/Sunset header parsing, EOL cycle matching
  -> src/live.ts  live checks (only network path)
       -> endoflife.date API (public, CORS-open, no key)
       -> user-supplied API URL probe: Deprecation (RFC 9745),
          Sunset (RFC 8594) and Link response headers
  -> local storage + Capacitor local notifications (Android)
```

Every warning carries its source and last-checked timestamp; an
unpublished or CORS-hidden date stays unknown instead of being invented.
