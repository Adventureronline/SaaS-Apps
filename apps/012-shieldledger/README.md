# ShieldLedger — SMB Cybersecurity Posture Dashboard (App #12, O31)

Small business security posture score with evidence — what to fix first.

- 10 weighted controls (MFA, tested backups, patching, EDR, DMARC/SPF, password manager, training, leaver access, disk encryption, IR plan); yes=full, partial=half, no/unknown=0 — weights shown, no black box
- Gaps ranked by lost points, action plan with owner/due, trend snapshots, printable board report
- Evidence import CSV/JSON (e.g. exports from PatchLedger/SurfaceLedger), CSV export formula-neutralized, JSON backup
- Live DMARC check via Cloudflare DNS-over-HTTPS for your own domain
- Honest limit: transparent self-assessment aid, not compliance certification or audit

## Download
- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/shieldledger-v0.1.0/app-debug.apk)
- Windows: [ShieldLedger_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/shieldledger-v0.1.0/ShieldLedger_0.1.0_x64-setup.exe) (MSI on [release page](https://github.com/Adventureronline/SaaS-Apps/releases/tag/shieldledger-v0.1.0))
Unsigned builds — SmartScreen / unknown-apps warnings expected.

## Stack / architecture
React + TypeScript + Capacitor (Android `com.adventurer.shieldledger`) + Tauri/Rust (Windows) · **Python FastAPI backend** (`server/`: assessments, score/gaps, trend) · **PostgreSQL** schema (`server/schema.sql`, SQLite fallback local/tests) · **Docker Compose** (api + postgres) · GitHub Actions CI/CD.
Run backend: `cd server && docker compose up --build` → http://localhost:8000/docs
Tests: `npm test` (5) · `pytest server/tests` (4)
