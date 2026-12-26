# KitVault — IT Asset Management

App #006 of the SaaS 200 campaign (O32 IT Asset Management Platform).
Downloadable Windows + Android app, local-first, no login.

**Simple version:** a company owns 200 laptops, phones and monitors — who has
what, whose warranty is expiring, what is lost or due for refresh? When an
employee leaves, KitVault prints exactly what must come back.

## ⬇ Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/kitledger-v0.1.0/app-debug.apk)
- Windows: [KitLedger_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/kitledger-v0.1.0/KitLedger_0.1.0_x64-setup.exe) · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/kitledger-v0.1.0/KitLedger_0.1.0_x64_en-US.msi)
- Release: https://github.com/Adventureronline/SaaS-Apps/releases/tag/kitledger-v0.1.0

Unsigned installers (free-only): SmartScreen / unknown-apps warnings expected.

> Renamed KitLedger → KitVault. The download links above are still the
> previous `kitledger-v0.1.0` release until the next KitVault release is cut;
> your on-device data and already-printed `KITLEDGER:` QR labels keep working
> (storage migrates automatically, legacy labels are still accepted in search).

## Features

- Asset register: auto tag ID, type, make/model, serial, MAC, assignee,
  department, location, status (in-use/in-stock/in-repair/lost/retired/
  disposed), condition, purchase date/cost, warranty end, expected return,
  append-only history with self-declared actor label.
- Check-out / check-in / repair / retire (with reason, never hard-deleted),
  overdue-return flags, per-person view and printable offboarding checklist
  (returned / missing / waived).
- Lifecycle: age, warranty countdown, straight-line book value estimate
  (laptop/desktop 36mo, phone/tablet 24, monitor 60, server/network 72,
  5% salvage floor — estimate, not accounting/tax advice), refresh-review
  list with reasons, fleet book value. Unknown cost/warranty stays unknown.
- CSV spreadsheet import with preview: tag/serial conflict blocking,
  placeholder serials ("To be filled by O.E.M.") never auto-match or overwrite
  a real serial, in-file duplicates kept-first, Excel-mangled serial
  warnings, blank = unchanged (a partial sheet only changes the columns it
  has), unknown type/status and non-ISO dates warned and ignored,
  idempotent re-import.
- Printable QR asset labels (`KITVAULT:<tag>`, tag only, no personal data;
  legacy `KITLEDGER:` labels still accepted when pasted into search).
- Live MAC vendor lookup: Wireshark manuf registry (IEEE OUI, 59,220
  prefixes incl. 18,682 masked /28+/36 sub-blocks, CORS-enabled, no key,
  updated daily, browser-cached 4h) matched locally. Randomized,
  multicast, broadcast and all-zero addresses are classified and explained
  instead of being looked up; privately-registered prefixes say so.
  Audited live 2026-12-26 against Apple/Dell/Cisco/VMware/Raspberry Pi/
  Microsoft/Samsung/Intel/HP/Lenovo(ODM)/Ubiquiti/Google/Amazon and masked
  sub-block addresses — all resolved correctly (see proof file).
  Proof: `docs/live-mac-proof.txt` (`node scripts/mac-proof.mjs`).
  Note: api.macvendors.com / api.maclookup.app send no CORS header, so
  browsers block them in-app — verified 2026-12-24, hence the registry path.
- CSV export (formula-injection neutralized), JSON backup/restore (malformed
  rows skipped, never crash the register), printable register,
  warranty/return alerts, opt-in labelled samples whose dates are computed
  relative to today (overdue return, expiring warranty, refresh review —
  always a live-looking mix, never stale fixed dates).

## Honest limits

- Local-first single device; no sync, no multi-user, no login. Move data
  with JSON backup.
- History is append-only in-app but **not tamper-proof**; actor names are
  self-declared, not verified identity.
- No in-app camera barcode scanning in v1 — labels scan with any phone
  camera, then search the tag. Manual entry always works.
- MAC lookup says "prefix registered to" — registry owner may differ from
  the device brand; randomized MACs have no vendor.
- Depreciation/refresh are review prompts and estimates, not accounting,
  tax, or health verdicts.

## Develop

```bash
npm ci && npm test && npm run build
```

## Stack & architecture

**Stack:** React 19 + TypeScript + Vite (shared UI/domain code in `src/`,
pure logic in `src/lib.ts` with Vitest tests in `src/lib.test.ts`) ·
Capacitor 7 (Android shell + local notifications) · Tauri 2 / Rust
(Windows shell, `src-tauri/`) · GitHub Actions CI/CD
(`.github/workflows/build-kitledger.yml`) building the APK + NSIS/MSI
installers attached to GitHub Releases. Local-first: records persist in
on-device local storage, JSON backup/restore moves data PC ↔ phone, no
account and no app server.

```text
src/App.tsx (Register / People & Offboarding / Lifecycle / Labels)
  -> src/lib.ts   custody state, depreciation/refresh rules, CSV import
                  conflict + placeholder-serial handling, MAC parsing
  -> qrcode       printable QR labels (tag ID only, no personal data)
  -> live lookup  Wireshark manuf registry (IEEE OUI prefixes,
                  wireshark.org, CORS-enabled, no key) fetched once and
                  matched locally; randomized MACs detected and refused
  -> local storage + Capacitor local notifications (Android)
```

The MAC registry is the only network call, and only the 3-byte OUI prefix
is matched against the downloaded registry — full MACs are not sent to a
lookup API. Proof: `docs/live-mac-proof.txt`.
