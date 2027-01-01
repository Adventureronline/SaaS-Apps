# VendorGate — AI Vendor Risk Gate

**Simple version:** before signing an AI vendor, gate it — will it train on your data, how long does it keep it, is the evidence current, can you exit?

App #26 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls.**

## What it does
- Import vendor assessments CSV/JSON (aliases accepted; bad rows skipped + counted, never guessed) or add one vendor by form, with a live gate preview. Re-importing the same vendor + product **updates in place** (dedupe/upsert, stable identity — never double-counted). **Edit / re-assess** any vendor in place from its card.
- Fields: vendor, product/model, data classes sent (personal/financial/health/source-code/internal/public), training use, retention days, subprocessors, SOC 2/ISO evidence expiry, DPA signed, region, exit/export plan, human review, criticality, evidence URL.
- **Verdict engine** — APPROVE / APPROVE WITH CONDITIONS / BLOCK / INSUFFICIENT EVIDENCE, every reason listed, **unknown never passes**:
  - Training = yes + sensitive data (personal/financial/health) → BLOCK. Training unknown + sensitive → INSUFFICIENT EVIDENCE. Training = yes with only public data does not block.
  - No DPA + sensitive data → BLOCK; DPA unknown + sensitive → INSUFFICIENT EVIDENCE.
  - Evidence expired → condition (BLOCK at high criticality); expiring soon → condition; missing **or invalid** expiry date (garbage, 2027-02-31) → INSUFFICIENT EVIDENCE — evidence currency unknown, never "current".
  - An unrecognised data class keeps the row, flagged UNKNOWN (never assumed public/safe). Every "no"/"unknown" answer carries an explicit reason; empty data classes never reads as "only public data".
  - Retention unknown → INSUFFICIENT EVIDENCE; over editable policy max (default 30d) → condition.
  - No exit plan at high criticality, unknown subprocessors/region/human review → conditions.
- Gate-lanes board with verdict stamps, side-by-side vendor compare, editable policy (max retention, evidence warning window).
- **Sign-off snapshot** per vendor: assessed-by + date + verdict frozen; a **drift warning** fires when the live verdict no longer matches the sign-off (answers changed, policy changed, or evidence expired since).
- Export decision brief (HTML/Markdown), assessments CSV, evidence-expiry reminders (.ics), and a full **backup JSON** (rows + policy + sign-offs) that restores round-trip via import — all text escaped, evidence links http/https only (`javascript:` omitted).
- Sample vendors labelled SAMPLE with relative dates, purged on first real import/add/edit/sign-off, and labelled SAMPLE in every export. Empty gate reads as an empty checkpoint, not a finding.

## Honest limits
Verdicts are only as true as the answers you record — VendorGate gates declared facts, it does not audit the vendor or fetch their trust centre. It is a decision aid, not legal advice; a BLOCK/INSUFFICIENT result means "resolve this before signing", not a compliance certification.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.vendorgate`), Tauri (Windows, `vendorgate_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose) mirroring the verdict logic.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `vendorgate-v0.2.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
