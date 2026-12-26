# AnswerLedger — App #15 (O36 Security Questionnaire Automation)

**Simple version:** a customer sends 200 security questions. AnswerLedger answers only from your human-approved answer bank, with evidence links and confidence — and shows gaps as gaps. It never invents an answer. No LLM.

Example: "Is data encrypted at rest?" matches the approved AES-256 answer (evidence + CISO approval + expiry). "Do you hold ISO 27001?" with no bank entry stays a gap for a human.

## Features
- Import questions: paste one per line or CSV `Section,Question`
- Keyword matching vs approved bank, confidence %, threshold 25%
- Expired answers are never matched; expiring ≤30d flagged; stale list
- Reviewer approve / mark gap; export filled questionnaire CSV (formula-guarded)
- Answer bank: topic, answer, evidence link, owner, approver (required), expiry, keywords
- JSON backup/restore, printable dossier, SAMPLE data labelled

## Download
- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/answerledger-v0.1.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/answerledger-v0.1.0/AnswerLedger_0.1.0_x64-setup.exe
- Release: https://github.com/Adventureronline/SaaS-Apps/releases/tag/answerledger-v0.1.0 (unsigned: SmartScreen "More info → Run anyway", Android install-anyway)

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) · Capacitor 7 Android (`com.adventurer.answerledger`) · Tauri 2 / Rust Windows (`answerledger_lib`) · GitHub Actions APK + NSIS/MSI · local-first, no login.
Companion service `server/`: Python FastAPI (`/answers`, `/questions`, `/match`, `/gaps`, `/stale`, approve gate) + PostgreSQL `schema.sql` / SQLite fallback + Docker Compose (api + postgres:16). Run: `cd server && docker compose up --build`, docs http://localhost:8000/docs

Honest limits: keyword matching, not semantic AI — confidence shown, human review required before sending. Evidence links are recorded, not fetched/verified.
