# VendorGate — AI Vendor Risk Gate

**Simple version:** before signing an AI vendor, gate it — will it train on your data, how long does it keep it, is the evidence current, can you exit?

App #26 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls.**

## What it does
- Import vendor assessments CSV/JSON (aliases accepted; bad rows skipped + counted, never guessed) or add one vendor by form, with a live gate preview.
- Fields: vendor, product/model, data classes sent (personal/financial/health/source-code/internal/public), training use, retention days, subprocessors, SOC 2/ISO evidence expiry, DPA signed, region, exit/export plan, human review, criticality, evidence URL.
- **Verdict engine** — APPROVE / APPROVE WITH CONDITIONS / BLOCK / INSUFFICIENT EVIDENCE, every reason listed, **unknown never passes**:
  - Training = yes + sensitive data (personal/financial/health) → BLOCK. Training unknown + sensitive → INSUFFICIENT EVIDENCE. Training = yes with only public data does not block.
  - No DPA + sensitive data → BLOCK; DPA unknown + sensitive → INSUFFICIENT EVIDENCE.
  - Evidence expired → condition (BLOCK at high criticality); expiring soon → condition; no expiry recorded → INSUFFICIENT EVIDENCE.
  - Retention unknown → INSUFFICIENT EVIDENCE; over editable policy max (default 30d) → condition.
  - No exit plan at high criticality, unknown subprocessors/region/human review → conditions.
- Gate-lanes board with verdict stamps, side-by-side vendor compare, editable policy (max retention, evidence warning window).
- Export decision brief (HTML/Markdown) + assessments CSV — all text escaped, evidence links http/https only (`javascript:` omitted).
- Sample vendors labelled SAMPLE with relative dates, replaced on first real import. Empty gate reads as an empty checkpoint, not a finding.

## Honest limits
Verdicts are only as true as the answers you record — VendorGate gates declared facts, it does not audit the vendor or fetch their trust centre. It is a decision aid, not legal advice; a BLOCK/INSUFFICIENT result means "resolve this before signing", not a compliance certification.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.vendorgate`), Tauri (Windows, `vendorgate_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose) mirroring the verdict logic.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `vendorgate-v0.1.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
