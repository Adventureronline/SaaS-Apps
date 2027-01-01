# PerimeterMap — External Attack Surface Monitor (App #11, O33)

> Renamed PerimeterMap (formerly SurfaceLedger, briefly SurfaceMap) in the v0.2 deep-fix pass. Folder, app identifier and v0.1 release history keep the old name for upgrade-in-place.


**What does the internet see of your company — forgotten subdomains, expiring
certs, weak email DNS, new assets since last check?**

A marketing microsite from 2023 still points at a deleted cloud app. Anyone can
claim that name and serve content on your subdomain. PerimeterMap charts your
external surface passively and diffs it scan to scan, so new and vanished
assets surface before attackers find them.

## Download

Renamed from SurfaceLedger to PerimeterMap (2026-12-26). The downloadable
builds below are still the previous v0.1.0 release under the old name/tag;
a PerimeterMap-named release has not been cut yet.

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/surfaceledger-v0.3.0/PerimeterMap-v0.3.0-debug.apk)
- Windows: [SurfaceLedger_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/surfaceledger-v0.3.0/PerimeterMap_0.3.0_x64-setup.exe) (MSI also on the [release page](https://github.com/Adventureronline/SaaS-Apps/releases/tag/surfaceledger-v0.3.0))

Unsigned free builds — SmartScreen / unknown-apps warnings expected
(*More info → Run anyway* / *Install anyway*).

## How it works

Add a root domain you own or are authorized to monitor (attestation required),
then **Scan live now (passive)**. Until that first scan completes the
domain shows **“Not scanned yet”** for SPF/DMARC/CAA/NS/MX/expiry/assets —
unknown, never “missing” — and it is excluded from the risk score and
findings. A failed scan saves no partial results and says so. From this device only, using public sources:

- **Certificate Transparency** (Cert Spotter primary, paginated up to
  400 issuances with complete/capped label; crt.sh fallback) — subdomain
  inventory with first/last seen, wildcard flags, latest cert expiry.
- **DNS-over-HTTPS** (Cloudflare) — A/AAAA/MX/TXT/NS/CAA, SPF + DMARC parsing,
  per-host A/CNAME (first 60 hosts, labelled).
- **RDAP** — domain expiry + registrar.

Findings use transparent, suppressible rules: high = dangling CNAME confirmed
NXDOMAIN / cert expired or ≤7d / domain ≤30d; medium = cert ≤30d / missing
SPF or DMARC / disappeared; low = DMARC p=none / missing CAA; info = new
subdomain / missing once / wildcard. Risk = high×25 + medium×10 + low×3 +
info×1, capped 100.

Diff is the core: snapshots per scan, new/removed hosts, and a 2-miss grace
before an asset is called gone (single misses are labelled, not alarmed).
Owner/status/notes per asset, CSV import/export (formula-neutralized), JSON
backup/restore, printable report, high-finding alerts while the app is open.

## Honest limits

- **Passive only.** No port scanning, exploitation, or probing your hosts.
- CT logs are historical: a host in CT may be long dead, and hosts that never
  had a public cert are invisible. First/last seen is shown for that reason.
- Dangling-CNAME is a heuristic with a confidence label — NXDOMAIN alone is
  not proof a cloud resource is claimable. Verify with the provider.
- Cert expiry is the latest *issued* cert in CT, not necessarily the one served.
- RDAP may be blocked/slow for some registries (e.g. .in timed out in the
  2026-12-26 audit); expiry then shows unknown, never faked. A failed DNS
  check likewise shows unknown, never a missing-record finding.
- Very large domains hit the 400-issuance CT cap (google.com: 445 hosts,
  labelled capped) — older hosts may be beyond it and diffs can churn.
  Live audit: `docs/live-audit-2026-12-26.txt`.
- No background monitoring in v1; alerts fire while the app is open.
- SAMPLE map data is labelled SAMPLE everywhere and never presented as a
  real scan of your domain.
- Local-first, no login. Data stays on this device; JSON moves PC ↔ phone.

## Verified

- Tests: 16/16 vitest (domain, SPF/DMARC, dangling tiers, diff + 2-miss grace,
  expiry severity, risk score, CT extract, CSV roundtrip/formula guard,
  not-scanned state excluded from risk, SAMPLE labelling, null MX,
  multiple SPF/DMARC invalid, split-string SPF, CAA display).
- Live proof: `docs/live-surface-proof.txt` (`node scripts/surface-proof.mjs`),
  2026-12-26 — example.com 12 issuances/3 hosts, SPF `-all`, DMARC `p=reject`,
  expiry 2027-08-13; github.com 77 issuances/58 hosts, DMARC `p=quarantine`,
  CAA present, expiry 2028-10-09. Cert Spotter + Cloudflare DoH + RDAP all
  CORS `*`; crt.sh returned 502 that day, hence fallback status.

## Stack + architecture

**Stack:** TypeScript + React (app UI) · Capacitor (Android) · Tauri + Rust
(Windows) · **Python + FastAPI + PostgreSQL** (`server/` scanner service,
Docker Compose, SQLite fallback) · GitHub Actions CI/CD.

```
App (PC/mobile, local-first) ── passive scan from device ──► CT logs / DoH / RDAP
server/ (FastAPI)            ── same passive scan as API ─► CT logs / DoH / RDAP
                             └─► PostgreSQL snapshots + findings + 2-miss diff
```

The server companion (`server/README.md`) runs the identical severity rules
as an API: `POST /scans` (attestation required), snapshot history, and
added/removed diffs stored in PostgreSQL. Tests: 6/6 pytest with mocked
network fixtures; live proof `docs/live-server-proof.txt` (example.com
3 hosts, github.com 58 hosts, 2026-12-26). Run it with
`cd server && docker compose up --build`.

Design: cartography map room — parchment, contour rings, compass rose,
deep navy + copper, asset pins. Distinct from DeadLetterDesk postroom and
IntegrationPulse oscilloscope. Reduced-motion respected.

## Advance v0.3.0
- Shodan InternetDB (passive, no key) per resolved IP: open ports + known CVEs with source + checked-at; lookup failure/404 = unknown, never "clean". Risky ports and CVEs become findings. Note InternetDB coverage/terms: passive scan data, may be stale.
- DKIM (common-selector probe; none found = unknown, selector may differ), CAA, MTA-STS and TLS-RPT checks via DNS-over-HTTPS; failed lookups read unknown, not missing.
- co.uk/co.in and other second-level suffixes parse to the correct registrable domain; www is no longer silently stripped — charting www.example.com scans that host, add the apex separately.
- SAMPLE data excluded from risk score and purged on first real domain/import/scan; exports label SAMPLE. Edit domain owner and asset owner/status/notes in place; backup restore round-trip with dedupe.
