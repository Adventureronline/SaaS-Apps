# RenewWatch — Certificate & Secret Expiration Monitor

App #001 of the SaaS 200 campaign (idea O37, Tier A). A downloadable,
local-first expiration ledger for Windows and Android: TLS certificates,
secret/API-key rotation dates, domains and licences — tracked before they
lapse, with exact dates and exact days remaining. **Secret values are never
stored** — names, owners and dates only, and the app actively refuses input
that looks like a pasted key or private-key block.

## Who it is for

Solo builders, small teams and IT owners who keep expiry dates in spreadsheets
and get bitten by silent lapses: an expired certificate, a forgotten API-key
rotation, a domain that did not auto-renew.

## Download & install

**Direct downloads (v0.3.0, no sign-in needed):**

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/renewwatch-v0.3.0/app-debug.apk)
- **Windows:** [RenewWatch_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/renewwatch-v0.3.0/RenewWatch_0.3.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/renewwatch-v0.3.0/RenewWatch_0.3.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/renewwatch-v0.3.0
Installers are built by GitHub Actions and attached to GitHub Releases
(tag `renewwatch-v*`):

- **Android:** download `app-debug.apk` from the release, open it, allow
  "install unknown apps" for your browser/file manager when Android asks.
- **Windows:** download the NSIS installer (`RenewWatch_*.exe`) or MSI and run
  it. It is unsigned (free-only campaign), so SmartScreen may warn — choose
  *More info → Run anyway*.

## Features

- **Horizon triage:** urgency bands (Expired / 0–7d / 8–30d / 31–90d / Over 90d) as
  filters, owner chips, renewal queue soonest-first, Escapement Horizon Gauge
  (90-day notched ruler) on every record.
- **Inventory ledger:** search, type filter, sort; dense ticket list.
- **Inspector:** exact ISO expiry (your local calendar date — an item
  expiring today where you are reads "today", even if UTC has rolled over)
  + exact days, renewal checklist, edit in place, Mark Renewed (rolls the
  date by the record's cycle), audit log, live-source + checked-at provenance.
- **Live Probe:** type a real hostname — nothing is checked until you press
  Run probe (no port scan, no login attempts). Domain registration expiry
  from the registry via RDAP (IANA bootstrap, registrable domain incl.
  `co.uk`-style suffixes) and the latest-expiring currently-valid TLS
  certificate from the Cert Spotter CT logs, fully paginated (busy domains
  have hundreds of logged certs; page 1 alone is stale) with exact/wildcard
  coverage stated, as a diagnostic ticket you can turn into — or update — a
  record in one tap. **Probe all** re-checks every stored TLS/domain host
  and diffs each result against the stored date (changed / unchanged / new /
  unknown — a failed fetch is unknown and never overwrites a stored date);
  changed dates apply in one tap with source + checked-at recorded, and a
  single re-probe also diffs against your previous probe. Verified live 2026-12-26 (see
  `docs/live-probe-proof.txt`): google.com domain 2028-09-14 / cert
  2027-03-21, youtube.com 2027-02-15 / 2027-03-21, ganibook.com
  2027-10-07 / 2027-03-19, `en.wikipedia.org` cert 2027-03-08 via wildcard
  `*.wikipedia.org`.
- **100-day certificate readiness:** from 2027-03-15, newly issued public
  TLS certificates may live at most 100 days. RenewWatch flags certificates
  whose renewal cycle or current lifetime will not fit that cap (with the
  reason in plain words), reports "unknown" — never "ready" — when no issued
  date is recorded, and shows at-risk/unknown/ready totals on Horizon.
- **Data & Vault:** CSV import with dry-run preview, secret-row blocking and
  re-import dedupe (same type + name updates in place, never duplicates),
  CSV export, **.ics calendar export** (one all-day event per expiry, alarms
  at your thresholds), validated JSON backup/restore round-trip
  (malformed/duplicate/secret-looking records refused), notification
  thresholds, privacy + honest-limits panels. Exports contain real records
  only; secret-like values are redacted and unsafe (`javascript:`) links and
  spreadsheet formulas are blocked.
- **SAMPLE company:** opt-in fictional scenario (Harbour & Pine Foods,
  9 records across every urgency band) with dates computed relative to today
  so it never goes stale — always labelled SAMPLE, excluded from totals,
  exports, backups and notifications, clearable in one tap, and **purged
  automatically** when you add, import or live-check your first real record.
- **Notifications:** scheduled local notifications on Android at each record's
  thresholds; web fallback where the platform allows.
- Distinct "Tactile Maintenance Log" design (see `docs/DESIGN.md`), page
  transitions, reduced-motion respected, desktop sidebar + mobile bottom-nav.

## Privacy

Offline-first, zero telemetry, no account, no RenewWatch server. Records live
in the app's local storage on your device. The only network calls are the
live probe's public RDAP / CT-log lookups for hostnames you type.

## Honest limits

- CT-log evidence shows the latest certificate **issued and publicly logged**
  for a hostname — strong evidence, not proof of what the server presents
  right now. A direct TLS handshake check needs a small serverless endpoint;
  that is the planned next slice (see `docs/DESIGN.md` / roadmap).
- Some domain registries do not send CORS headers, rate-limit (429, e.g.
  Nominet `.uk` on a shared network) or block automated reads (403, e.g.
  `.org` RDAP) — that part then reports **unknown with the registry named**,
  never a guessed date; the certificate result is unaffected.
- Secret/API-key rotation dates have no public live source by design: you log
  the name and date, RenewWatch never sees the value.
- Public CT/RDAP APIs are rate-limited; heavy probing can hit 429s.
- Windows installer is unsigned; Android APK is debug-signed for direct
  install (not Play Store). iOS is not built (needs paid Apple account).

## Develop

```bash
npm install
npm test          # vitest unit tests (date/urgency/renewal/CSV/secret detection)
npm run build     # typecheck + production build
npm run dev       # local UI preview
node scripts/probe-proof.mjs   # live-probe endpoint proof on real domains
npm run icons     # regenerate Tauri/Android icons from public/icon.svg
npx cap sync android           # sync web build into the Android project
```


## Roadmap

1. Serverless TLS-handshake checker (presented-certificate proof) as an
   optional switch-on endpoint.
2. Cloud sync/accounts only if Adventurer confirms the app and wants it.
3. Play Store / signed Windows builds if the campaign goes commercial.

## Stack & architecture

**Stack:** React 19 + TypeScript + Vite (shared UI/domain code in `src/`,
pure logic in `src/lib.ts` with Vitest tests in `src/lib.test.ts`) ·
Capacitor 7 (Android shell + local notifications) · Tauri 2 / Rust
(Windows shell, `src-tauri/`) · GitHub Actions CI/CD
(`.github/workflows/build-renewwatch.yml`) building the APK + NSIS/MSI
installers attached to GitHub Releases. Local-first: records persist in
on-device local storage, JSON backup/restore moves data PC ↔ phone, no
account and no app server.

```text
src/App.tsx (Horizon / Inventory / Inspector / Data & Vault)
  -> src/lib.ts   urgency bands, renewal cycles, CSV, secret-paste detection
  -> src/live.ts  Live Probe (only network path, user-typed hostname)
       -> RDAP via IANA bootstrap (data.iana.org/rdap/dns.json)
       -> Cert Spotter CT-log API (api.certspotter.com) latest logged cert
  -> local storage + Capacitor local notifications (Android)
```

Live sources are public, keyless and read-only; a CORS-blocked or
rate-limited answer is reported as unknown, never guessed. Secret values
are refused at input and never stored — metadata only.
