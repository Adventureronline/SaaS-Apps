# DocWarden — AI Compliance Document Manager

App #17 (O127) in the SaaS-Apps series. Simple version: every AI system
needs its compliance papers — policy, DPIA, model card, risk assessment,
transparency notice, human-oversight plan. DocWarden registers them and
shows what's missing, expired, unapproved, or missing evidence.

## Download

- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/docwarden-v0.3.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/docwarden-v0.3.0/DocWarden_0.3.0_x64-setup.exe
- Release: https://github.com/Adventureronline/SaaS-Apps/releases/tag/docwarden-v0.3.0

Unsigned builds: Windows SmartScreen "More info → Run anyway"; Android
allow install from browser. Free-only direct downloads, no store listing.

## Features

- Register: title, type (AI Policy / DPIA / Model Card / Risk Assessment /
  Data Processing Record / Incident Plan / Transparency Notice / Human
  Oversight Plan), AI system, owner, approver, status, framework, control,
  evidence link, expiry/review date, document version, supersedes link,
  system risk class, notes and live-pull provenance (source + checked-at).
  Documents are edited in place (id and version-chain position kept; an
  edit that breaks the approval gate returns the document to draft).
- Risk classification drives required documents (EU AI Act style):
  unacceptable/prohibited (no document set cures it), high (Model Card,
  DPIA, Risk Assessment, Transparency Notice, Human Oversight Plan,
  Incident Plan), limited (Model Card, Risk Assessment, Transparency
  Notice), minimal (Model Card, Transparency Notice), unknown
  (requirements unknown — never zero, never the full set). A minimal-risk
  chatbot is no longer penalised like a high-risk hiring system;
  conflicting classifications on one system read as unknown until
  resolved. An empty register or no classified systems shows coverage as
  **Not assessed**, never 0%.
- Version chain: a document version can supersede an older one
  (`supersedesId`); superseded documents leave current coverage/findings
  but stay visible as history, and removing the superseding document
  restores the older one. Self-supersede, cycles and dangling links are
  rejected in the app/API and stripped (counted) on import.
- EU AI Act timeline panel (Frameworks tab): dated milestones with
  days-from-today and past/today/upcoming — entry into force 2024-08-01,
  prohibited practices/AI literacy 2025-02-02, GPAI duties 2025-08-02,
  general application + Art. 50 transparency 2026-08-02, Annex III
  high-risk duties 2027-12-02 and Annex I 2028-08-02 (both deferred by
  the Digital Omnibus, Regulation (EU) 2026/1744). Labelled "verify
  against the official source" — a planning aid, not legal advice.
- Hugging Face model-card pull: enter a public model id and DocWarden
  fetches `https://huggingface.co/api/models/<id>` (no key), filing a
  draft Model Card with licence, task, tags and source + checked-at
  provenance. Ids are validated segment-by-segment and URL-encoded
  (schemes, `..`, query/fragment injection rejected); a 404 or network
  failure is reported as unknown and registers nothing — never fabricated.
- Gap engine: expired, expiring ≤30d, missing/invalid expiry date, not
  approved, approved-but-incomplete, no owner, no approver, no/invalid
  evidence link, unknown/conflicting/prohibited risk classification —
  plus missing required documents per classified AI system (drafts,
  expired, superseded and incomplete approvals don't count).
- Approval gate: a document cannot be approved without a title, AI system,
  named owner and approver (approver ≠ owner — no self-approval), a valid
  http(s) evidence link and a valid, in-date expiry (enforced in app and
  API, HTTP 409 with the blockers named). The gate also applies to imports
  and API creates: approved-but-incomplete rows are downgraded to draft and
  reported, never silently trusted. Loading your own saved register does
  **not** rewrite history — an approved document that expired while the app
  was closed stays "approved & expired" on the gap list.
- Framework mapping checklist with audited labels: EU AI Act
  (Regulation (EU) 2024/1689) Arts. 6, 9–15 high-risk requirements, 26, 27,
  50, 72/73; GDPR Arts. 5, 6, 25, 30, 32, 35 (DPIA — a GDPR duty, not an
  AI Act article), 36; NIST AI RMF 1.0 (AI 100-1) GOVERN/MAP/MEASURE/MANAGE;
  ISO/IEC 42001:2023 Clauses 5.2, 6.1.2, 6.1.4, 9, 10 and Annex A.2–A.10;
  Internal. Each framework card states what it is and that applicability
  depends on classification/role (EU AI Act), high-risk processing (GDPR
  DPIA), or risk-based selection (ISO Annex A is a reference set, not a
  mandatory checklist; NIST AI RMF is voluntary). Count per control covers
  approved, in-date, complete documents only; old short labels
  ("Human oversight", "Map", "Lifecycle controls"…) and bare references
  ("Art. 14") canonicalize to the audited labels on import/load.
- Evidence-link validation: http(s) only, real host, no embedded
  credentials, no spaces; warnings for plain http, placeholder/reserved
  domains (example.com, *.invalid…) and localhost. Links are checked for
  form, **not fetched** — a recorded link does not prove the document
  behind it exists or is current.
- Expiry logic: strict real calendar dates only (2026-02-31 rejected),
  missing/invalid dates are gaps rather than "far future", expires-today
  counts as in date, leap years/month lengths exact, and a review date
  >5 years out is flagged as a likely typo. Imports convert unambiguous
  variants (31/12/2027, 12/31/2027, 2027/06/30, 30-Jun-2027) to ISO;
  ambiguous dates (05/06/2027) are cleared and reported, never guessed.
  AI-system names group case/space-insensitively for coverage, and type
  aliases ("model card", "DPIA", "ROPA"…) canonicalize so required-doc
  coverage counts them.
- Onboarding: a 3-step getting-started panel on first run (classify +
  register → approve with proof → work the gap list) with Explore SAMPLE /
  Start blank / Clear SAMPLE data. Start blank is also in Data, behind a
  confirm step; clearing SAMPLE keeps your own documents.
- SAMPLE isolation: SAMPLE data never mixes into totals, coverage,
  findings or exports (the Archive shows a clearly labelled SAMPLE
  preview instead), and the first real document, import or Hugging Face
  pull auto-clears it. CSV/JSON exports contain real documents only;
  a mixed backup restores real rows only.
- SAMPLE register: 13 documents across 3 AI systems (limited-risk Support
  Copilot incl. a superseded model-card v2.2, high-risk Hiring Screener
  and Claims Triage Assistant), every title labelled SAMPLE,
  generated by `sampleDocs(now)` with expiry dates **relative to today** —
  expired, expiring ≤30d, healthy, draft, missing evidence/approver — so it
  shows the same realistic mix whenever it is loaded or restored instead of
  rotting into all-expired. Old fixed-date samples migrate automatically.
- Search + filters (AI system, status incl. expired/expiring/invalid-date/
  current/superseded, type, framework), sort by expiry/title/system,
  result counts, labelled controls and live-region status messages.
- CSV import with proper quoted-field parsing (`""` escapes, multiline
  cells, BOM/CRLF) and comma/semicolon/tab delimiter auto-detection
  (EU-Excel semicolons work), spreadsheet header variants ("Document
  Title", "AI System", "Expiry Date", "Approved By"…), deduplication
  within the file and against the register (same title/type/system/version
  dedupes; a new version coexists), invalid/ambiguous expiry dates
  cleared and counted in an import report; unsafe evidence links
  (javascript:/data:/file:) stripped on import/edit and never rendered or
  exported; formula-guarded, quoted CSV export of real documents only;
  JSON backup is a labelled wrapper (`app`/`version`/`exportedAt`) that
  round-trips through restore with the same dedupe/gate checks and a
  confirm step before it replaces the register; printable report.

## Honest limits

A document register and gap checklist — **not legal advice** and not a
compliance certification. Framework mapping is a starting checklist;
confirm obligations with qualified counsel. No document storage in v1
(evidence links only), local-first, no login.

## Stack & architecture

React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`,
Vitest `src/lib.test.ts`) · Capacitor 7 Android · Tauri 2 / Rust Windows
(`src-tauri/`, `docwarden_lib`) · GitHub Actions workflow building APK +
NSIS/MSI for Releases · local-first on-device storage, JSON backup
PC ↔ phone.

Companion server (`server/`): Python FastAPI at parity with the app —
same approval gate (incl. no self-approval), risk-driven gap/coverage
engine (unknown coverage is `null`, never 0), version-chain validation,
edit-in-place, unsafe-link stripping, audited framework labels and date
rules (`/documents`, `PUT /documents/{id}`,
`/documents/{id}/approve` 409 gate, `/gaps`, `/systems`, `/timeline`,
`/frameworks`, `/frameworks/notes`, `/health` reporting version 0.3.0;
duplicate title/type/system/version → 409, ambiguous expiry or bad
supersedes link → 422). PostgreSQL `schema.sql` + SQLite fallback,
Dockerfile + docker-compose (api + postgres). Run:
`cd server && docker compose up --build`, docs at http://localhost:8000/docs.
Tests: Vitest (`npm test`, 48) + pytest (`server/`, 10, relative dates).
