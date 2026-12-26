# ShieldScore — SMB Cybersecurity Posture Dashboard (App #12, O31)

Small business security posture score with evidence — what to fix first.

- 10 weighted controls (MFA, tested backups, patching, EDR, DMARC/SPF, password manager, training, leaver access, disk encryption, IR plan); weights sum to 100, yes=full, partial=half, no/unknown=0 — weights shown, no black box
- Opens on clearly-labelled SAMPLE data (fictional 42-person firm, due dates relative to today so it never goes stale) with a one-tap "Start fresh" empty state where every control is unknown
- Gaps ranked by lost points, category breakdown, overdue flags, action plan with owner/due, trend snapshots (same-day snapshot replaces, never duplicates), printable board report
- Evidence import CSV/JSON matched by control id or exact name (quoted CSV supported; unrecognised status wording is left unchanged, never guessed), CSV export formula-neutralized, JSON backup
- Live DMARC + SPF check via Cloudflare DNS-over-HTTPS for your own domain — a failed lookup is marked **unknown**, never reported as missing; `p=none` counts as partial (monitoring only), DMARC is inherited from the parent domain for subdomains, multiple records and `pct<100` are flagged
- Honest limit: transparent self-assessment aid, not compliance certification or audit

## Download
ShieldScore installers are attached to the next release under the new name (renamed from the previous v0.1.0 build). Unsigned builds — SmartScreen / unknown-apps warnings expected.

## Stack / architecture
React + TypeScript + Capacitor (Android `com.adventurer.shieldscore`) + Tauri/Rust (Windows, `shieldscore_lib`) · **Python FastAPI backend** (`server/`: assessments, score/gaps, trend — same scoring math as the app, duplicates/invalid statuses rejected) · **PostgreSQL** schema (`server/schema.sql`, SQLite fallback local/tests) · **Docker Compose** (api + postgres) · GitHub Actions CI/CD.
Run backend: `cd server && docker compose up --build` → http://localhost:8000/docs
Tests: `npm test` (18) · `pytest server/tests` (7) · `npm run build`
