# KitVault — IT Asset Management

App #006 of the SaaS 200 campaign (O32 IT Asset Management Platform).
Downloadable Windows + Android app, local-first, no login. **v0.3.0**

**Simple version:** a company owns 200 laptops, phones and monitors — who has
what, whose warranty is expiring, what is lost or due for refresh? When an
employee leaves, KitVault prints exactly what must come back. Walk the office
with your phone, scan each label, and KitVault tells you what is missing.

## ⬇ Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/kitledger-v0.3.0/app-debug.apk)
- Windows: [KitVault_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/kitledger-v0.3.0/KitVault_0.3.0_x64-setup.exe) · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/kitledger-v0.3.0/KitVault_0.3.0_x64_en-US.msi)
- Release: https://github.com/Adventureronline/SaaS-Apps/releases/tag/kitledger-v0.3.0

Unsigned installers (free-only): SmartScreen / unknown-apps warnings expected.

> The release tag keeps the original `kitledger-v…` prefix (the build
> workflow triggers on it); the app itself is KitVault. On-device data and
> already-printed `KITLEDGER:` QR labels keep working (storage migrates
> automatically, legacy labels are still accepted everywhere a tag is read).

## Features

- Asset register: auto tag ID, device name, type, make/model, serial, MAC,
  assignee, department, location, status (in-use/in-stock/in-repair/lost/
  retired/disposed), condition, purchase date/cost, warranty end, expected
  return, append-only history with self-declared actor label. Edit any asset
  in place; provenance (source + checked-at) is shown on every record.
- **Tag numbers are never reused.** Allocation is always one past the highest
  number ever used — retired and deleted numbers stay burned (the ever-used
  list persists on-device, survives "clear everything", and travels inside
  JSON backups), so an old printed label can never point at a different
  device. Manually reusing a burned tag is blocked with an explanation.
- Check-out / check-in / repair / retire (with reason, never hard-deleted),
  overdue-return flags, per-person view and printable offboarding checklist
  (returned / missing / waived).
- **Stocktake mode:** start a session (expected list snapshots every real,
  non-retired asset), then scan labels with the in-app camera
  (`BarcodeDetector` + `getUserMedia` where the device/browser supports it —
  no native plugin) or type/paste tag, serial or MAC. Live seen /
  not-yet-seen / unexpected lists (unknown, sample, or retired kit is
  flagged with a reason; duplicate scans are ignored). The session is saved
  on-device, so you can leave and resume. Finishing stamps seen assets with
  stocktake provenance, flags missing kit for verification (status is never
  auto-changed to lost), and exports a printable/CSV summary.
- **Import presets:** Microsoft Intune (Device name, Serial number,
  User/Primary user UPN, Model, Manufacturer, Wi-Fi MAC…), Jamf (Computer
  Name, Serial Number, Username/Real Name, Asset Tag, Department,
  Building/Room…) and Snipe-IT (Asset Tag, Name, Serial, Assigned To,
  Category, Status Label, Purchase Cost, Warranty…) exports are detected
  from their headers and mapped automatically; the preview names the
  detected source. Category/status synonyms are understood (Laptops →
  laptop, Deployed → in-use, Ready to Deploy → in-stock, Archived →
  retired), Snipe-IT warranty month counts convert only when a purchase
  date is known, and enrollment/check-in dates are never treated as
  purchase dates.
- CSV import with preview: tag/serial/MAC conflict blocking, placeholder
  serials ("To be filled by O.E.M.") never auto-match or overwrite a real
  serial, in-file duplicates kept-first, Excel-mangled serial warnings,
  blank = unchanged (a partial sheet only changes the columns it has),
  unknown type/status and non-ISO dates warned and ignored, idempotent
  re-import (matched by tag, serial, MAC, or device name). Every imported
  asset records its source + checked-at time.
- Lifecycle: age, warranty countdown, straight-line book value estimate
  (laptop/desktop 36mo, phone/tablet 24, monitor 60, server/network 72,
  5% salvage floor — estimate, not accounting/tax advice), refresh-review
  list with reasons, fleet book value. Unknown cost/warranty stays
  unknown — a fleet with no known values shows "unknown", never 0, and a
  partial total says how many assets it could not include.
- Printable QR asset labels (`KITVAULT:<tag>`, tag only, no personal data;
  legacy `KITLEDGER:` labels still accepted in search and stocktake).
- Live MAC vendor lookup: Wireshark manuf registry (IEEE OUI, 59,220
  prefixes incl. 18,682 masked /28+/36 sub-blocks, CORS-enabled, no key,
  updated daily, browser-cached 4h) matched locally, with source +
  checked-at shown. Randomized, multicast, broadcast and all-zero
  addresses are classified and explained instead of being looked up;
  privately-registered prefixes say so. Audited live 2026-12-26 (see
  `docs/live-mac-proof.txt`, `node scripts/mac-proof.mjs`).
  Note: api.macvendors.com / api.maclookup.app send no CORS header, so
  browsers block them in-app — verified 2026-12-24, hence the registry path.
- CSV export (formula-injection neutralized, sample column labelled,
  source/checked-at columns included), JSON backup/restore round-trip
  (assets, settings, actor, ever-used tags; malformed/duplicate rows
  skipped and counted, never crash the register), printable register,
  warranty/return alerts, opt-in labelled samples whose dates are computed
  relative to today. **Samples never mix into totals, alerts, stocktake or
  label print sheets, are labelled in every export, and are cleared
  automatically by your first real asset, import, or live MAC check.**

## Honest limits

- Local-first single device; no sync, no multi-user, no login. Move data
  with JSON backup.
- History is append-only in-app but **not tamper-proof**; actor names are
  self-declared, not verified identity.
- Camera scanning depends on platform support for `BarcodeDetector` +
  `getUserMedia` (good on Chrome/Android, absent in some browsers/WebViews).
  Where unsupported — or permission is denied — KitVault says so plainly
  and manual tag/serial/MAC entry always works. No heavy native scanner
  plugin is bundled.
- Stocktake "missing" means *not scanned*, not proven lost; a human
  verifies before changing any status.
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
Capacitor 7 (Android shell + local notifications + camera permission for
stocktake scanning) · Tauri 2 / Rust (Windows shell, `src-tauri/`) ·
GitHub Actions CI/CD (`.github/workflows/build-kitledger.yml`) building the
APK + NSIS/MSI installers attached to GitHub Releases. Local-first: records
persist in on-device local storage, JSON backup/restore moves data
PC ↔ phone, no account and no app server.

```text
src/App.tsx (Register / People / Labels / Stocktake / Import / Vault)
  -> src/lib.ts   custody state, depreciation/refresh rules, CSV import
                  presets (Intune/Jamf/Snipe-IT) + conflict/placeholder
                  handling, stocktake engine, ever-used tag allocation,
                  sample purge, backup round-trip, MAC parsing
  -> qrcode       printable QR labels (tag ID only, no personal data)
  -> camera       BarcodeDetector + getUserMedia where available,
                  honest fallback + manual entry always
  -> live lookup  Wireshark manuf registry (IEEE OUI prefixes,
                  wireshark.org, CORS-enabled, no key) fetched once and
                  matched locally; randomized MACs detected and refused
  -> local storage + Capacitor local notifications (Android)
```

The MAC registry is the only network call, and only the 3-byte OUI prefix
is matched against the downloaded registry — full MACs are not sent to a
lookup API. Proof: `docs/live-mac-proof.txt`.
