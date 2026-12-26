# DeadLetterDesk — Webhook Failure Monitor (App #10, N153)

**This webhook failed — is it safe to send it again, and did the replay actually land?**

A payment webhook times out at 2 a.m. Did the billing service process it and
answer too slowly (replaying = double charge), or did it never arrive (not
replaying = customer paid, nothing shipped)? DeadLetterDesk is the desk where
failed deliveries land.

## Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/deadletterdesk-v0.1.0/app-debug.apk)
- Windows: [DeadLetterDesk_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/deadletterdesk-v0.1.0/DeadLetterDesk_0.1.0_x64-setup.exe) (MSI also on the [release page](https://github.com/Adventureronline/SaaS-Apps/releases/tag/deadletterdesk-v0.1.0))

Unsigned free builds — SmartScreen / unknown-apps warnings expected.

## What it does

- **Intake:** paste a failed delivery or bulk-import JSON/CSV with preview;
  duplicates (same target + payload) skipped.
- **Classification stamp:** retryable (429/5xx/network) vs permanent (most
  4xx) vs **unknown** (timeout — never relabelled "failed"), with the why.
- **Duplicate-risk rating before replay:** timeout + no idempotency key =
  high; idempotency/event id present = elevated; clean refusal = low.
- **Real replay:** POSTs the exact stored payload from your device after a
  confirm dialog showing target + payload SHA-256 + risk. Attempt timeline
  with status/latency/response excerpt; 5 failed attempts → dead-letter shelf.
- **Signature desk:** verify Stripe (`t=…,v1=…`, 5-minute window) and GitHub
  (`sha256=…`) HMAC-SHA256 locally. Secret typed per check, never stored.
- **Vault:** evidence CSV (formula-neutralized), JSON backup/restore, print.

## Honest limits

- **Not a public 24/7 receiver.** A local app cannot sit in front of
  production webhooks; it recovers deliveries you bring it. A hosted relay is
  a later, separate decision.
- No background retries while closed. CORS-blocked targets report
  outcome-unknown, not failed. Metadata/link-local targets blocked.
- Replay is a real send — production duplicates can double-charge. The app
  warns; the decision is yours.

## Proof

`node scripts/replay-proof.mjs` — live httpbin echo/status endpoints,
2026-12-26: POST 200 (399 ms, ACAO `*`), /status/500 → 500, /status/429 → 429.
See `docs/live-replay-proof.txt`. Signature logic tested against the GitHub
docs HMAC vector and a Stripe-style vector.

Local-first, no login. React + TypeScript, Capacitor (Android) + Tauri
(Windows). Design: dead-letter postroom — warm paper, ink stamps, sorting
shelves. Distinct from IntegrationPulse's oscilloscope.

## Stack

React + TypeScript (Capacitor Android, Tauri Windows) · **Python + FastAPI**
replay service (`server/`) · **SQLite** deliveries/attempts · **Redis**
replay queue + worker · **Docker** compose · httpx · pytest

## Backend service (`server/`)

Companion API mirroring the app's desk logic server-side:

- `POST /deliveries` — intake; classifies retryable/permanent/**unknown**,
  rates duplicate risk, dedupes same target+payload, redacts credential
  headers before storage.
- `POST /deliveries/{id}/verify` — Stripe/GitHub HMAC-SHA256 verification.
  Secret is per-request only: never stored, logged, or echoed.
- `POST /deliveries/{id}/replay` — real httpx send of the exact payload.
  High duplicate risk needs `acknowledge_duplicate_risk: true`
  (DO NOT DOUBLE-FRANK gate); SSRF guards block metadata/link-local and
  private/loopback targets (DNS resolved and checked) unless
  `allow_local: true`. Attempt timeline in SQLite; 5 failures →
  dead-letter state.
- `POST /deliveries/{id}/replay/queue` — enqueue on Redis; the worker
  (`python -m app.worker`) replays from the queue.

Run it:

```bash
cd server
docker compose up --build        # api :8000 + worker + redis
# or without Docker:
python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
QUEUE_BACKEND=fake .venv/bin/uvicorn app.main:app --port 8000
.venv/bin/python -m pytest -q    # 12 tests
```

API docs at `http://localhost:8000/docs`. Architecture:
`app/logic.py` (classify/risk/HMAC/SSRF, mirrors `src/lib.ts`) →
`app/db.py` (SQLite) → `app/replay.py` (guarded httpx send) →
`app/queue.py` + `app/worker.py` (Redis) → `app/main.py` (FastAPI).
