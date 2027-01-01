# ShieldScore — SMB Cybersecurity Posture Dashboard (App #12, O31) · v0.3.0

Small business security posture score with evidence — what to fix first.

- 10 weighted controls (MFA, tested backups, patching, EDR, DMARC/SPF, password manager, training, leaver access, disk encryption, IR plan); weights sum to 100, yes=full, partial=half, no=0 — weights shown, no black box
- **Blank / all-unknown = "not assessed" (score null), never 0/"Exposed"**; unknown is neither a pass nor a fail, and assessed-vs-unknown weight is shown. An all-"no" assessment legitimately scores 0/"Exposed"
- **Evidence staleness**: each control carries an evidence date. Dated within 12 months = fresh (full points); older = stale, needs re-verify (contribution halved, labelled); missing/invalid/future date = freshness unknown, not fresh (halved until dated). Rule shown in the UI
- **Framework mapping (indicative only)**: every control is mapped to a Cyber Essentials theme and a NIST CSF 2.0 category, shown in the UI, board report and CSV export. This is a generic mapping aid — not Cyber Essentials or NIST CSF certification, and ShieldScore confers neither
- Opens on clearly-labelled SAMPLE data (fictional 42-person firm, dates relative to today); the **first real edit, import or live check auto-clears SAMPLE** before anything merges, sample rows are labelled in exports/backups, and snapshots are refused on sample or unassessed data
- Gaps ranked by lost points (unknown shown as "up to X pts unassessed"), category breakdown ("—" = not assessed), overdue/stale flags, action plan with owner/due, trend snapshots (same-day replaces, never duplicates), printable board report
- Evidence import CSV/JSON matched by control id or exact name (quoted CSV, `evidence_date` honoured, duplicate rows dedupe last-wins so re-import never double-counts; unrecognised status wording left unchanged, never guessed). CSV export is formula-neutralised with obvious secrets redacted; JSON backup restores controls + snapshots round-trip
- **Live auto-evidence** for your domain: DMARC/SPF, CAA, MTA-STS and DNSSEC via Cloudflare DNS-over-HTTPS, plus TLS/security-headers via an HTTPS fetch where CORS allows. Results arrive as a **suggestion with source + checked-at provenance that you confirm or dismiss** — they never overwrite a human attestation silently. Any failed lookup/fetch is **unknown**, never missing/failed; unreadable headers are not claimed missing. `p=none` is partial (monitoring only), DMARC inherits from the parent domain, multiple records and `pct<100` are flagged
- Honest limit: transparent self-assessment aid, not compliance certification or audit. Headers/TLS checks are bounded by browser CORS — a site that blocks cross-origin reads reads unknown, not insecure

## Download
ShieldScore v0.3.0 installers (APK + Windows setup/MSI) are attached to the v0.3.0 release. Unsigned builds — SmartScreen / unknown-apps warnings expected.

## Stack / architecture
React + TypeScript + Capacitor (Android `com.adventurer.shieldscore`) + Tauri/Rust (Windows, `shieldscore_lib`) · **Python FastAPI backend** (`server/`: assessments, score/gaps, trend — same scoring, staleness and not-assessed rules as the app, duplicates/invalid statuses rejected) · **PostgreSQL** schema (`server/schema.sql`, SQLite fallback local/tests) · **Docker Compose** (api + postgres) · GitHub Actions CI/CD.
Run backend: `cd server && docker compose up --build` → http://localhost:8000/docs
Tests: `npm test` (34) · `pytest server/tests` (10) · `npm run build`
