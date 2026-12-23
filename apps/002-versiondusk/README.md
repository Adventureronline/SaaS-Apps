# VersionDusk — API Deprecation Tracker

**Know before it breaks.** App #002 of the SaaS 200 campaign (idea N152, Tier A).
A downloadable, local-first sunset radar for Windows and Android: every API,
runtime, framework and SDK version you depend on, when it gets retired, what to
move to, and the migration checklist to get there — each warning traceable to a
source with a last-checked timestamp.

## Download & install

Direct downloads (v0.1.0, no sign-in needed):

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/versiondusk-v0.1.0/app-debug.apk)
- **Windows:** [VersionDusk_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/versiondusk-v0.1.0/VersionDusk_0.1.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/versiondusk-v0.1.0/VersionDusk_0.1.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/versiondusk-v0.1.0

Installers are unsigned (free-only campaign), so Windows SmartScreen / Android
"unknown apps" warnings are expected — *More info → Run anyway* / *Install anyway*.

## What it does

- **Dusk Board:** sunset-timeline arc plotting every dependency by retirement
  date, urgency bands (already sunset / ≤30d / ≤90d / ≤1y / calm / no date),
  exact countdowns, replacement and status on every card.
- **Import real input:** paste or open `package.json` (dependencies,
  devDependencies, `engines.node`), `requirements.txt`, or CSV — dry-run
  preview before anything is added, duplicates skipped.
- **Live EOL intelligence:** one-tap checks against the public
  [endoflife.date](https://endoflife.date) API (CORS-open, no key) for Node.js,
  Python, React, PostgreSQL and more, matched to the version you actually run.
  Dates are shown exactly as published; if a cycle has no published EOL date,
  VersionDusk says so instead of inventing one. Proof of live values:
  `docs/live-eol-proof.txt` (reproduce with `node scripts/eol-proof.mjs`).
- **Deprecation header probe:** fetch a real API URL and read its
  `Deprecation` (RFC 9745) / `Sunset` (RFC 8594) / `Link` headers; save the
  evidence against a tracked dependency with a last-checked timestamp.
- **Migration tracker:** per-dependency checklist, status
  (watching/migrating/done/ignored), owner, source URL, notes and history log.
- **Alerts:** local notifications 90 / 30 / 14 / 7 days before each sunset
  (Android; web fallback where permitted).
- **Vault:** JSON backup/restore, CSV export, sample clearing, privacy notes.
  Local-first, no login, no cloud, no analytics.

## Honest limits

- endoflife.date covers runtimes/frameworks/platforms, not every vendor API.
  For vendor APIs (Stripe, Twilio, …) add the sunset date manually with the
  vendor's notice as the source link, or probe the API's headers.
- Header probing is bounded by CORS: browsers only see headers the server
  exposes (`Access-Control-Expose-Headers`). A blocked/empty probe is reported
  as exactly that — it never proves an API is safe from deprecation.
- Unknown dates stay unknown. VersionDusk never fabricates precision.
- Sample records are opt-in, labelled SAMPLE, and clearable in Vault.

## Develop

```bash
npm install
npm test        # vitest: countdown math, import parsers, CSV, headers, EOL matching
npm run build   # tsc + vite production build
node scripts/eol-proof.mjs   # live endoflife.date proof
```

Android (Capacitor) and Windows (Tauri) shells share this codebase; installers
are built by GitHub Actions (`.github/workflows/build-versiondusk.yml`) on
manual dispatch or a `versiondusk-v*` release tag.
