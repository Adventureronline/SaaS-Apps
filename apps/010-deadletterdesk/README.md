# DeadLetterDesk — Webhook Failure Monitor (App #10, N153)

**This webhook failed — is it safe to send it again, and did the replay actually land?**

A payment webhook times out at 2 a.m. Did the billing service process it and
answer too slowly (replaying = double charge), or did it never arrive (not
replaying = customer paid, nothing shipped)? DeadLetterDesk is the desk where
failed deliveries land.

## Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/deadletterdesk-v0.3.0/app-debug.apk)
- Windows: [DeadLetterDesk_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/deadletterdesk-v0.3.0/DeadLetterDesk_0.3.0_x64-setup.exe) (MSI also on the [release page](https://github.com/Adventureronline/SaaS-Apps/releases/tag/deadletterdesk-v0.3.0))

Version 0.3.0 (advance pass): Stripe/GitHub/Svix import presets,
Shopify/Slack/Twilio signature verification, redacted share exports, and
replay-honesty fixes (3xx attempts count toward the dead-letter shelf;
network/CORS errors are outcome-unknown, never low-risk).

Unsigned free builds — SmartScreen / unknown-apps warnings expected.

## What it does

- **Intake:** paste a failed delivery or bulk-import with preview. Stripe
  event/list, GitHub webhook-delivery and Svix message/attempt exports are
  auto-detected as presets (bad rows skipped and counted; provenance +
  checked-at stamped on each parcel). Provider API URLs are never used as
  the replay target — exports that omit the target import target-less and
  you edit it in place on the desk. Generic JSON/CSV still work; re-import
  dedupes (same target + payload).
- **Classification stamp:** retryable (429/408/425/5xx — receiver answered
  and refused) vs permanent (most 4xx, and 3xx redirects — never followed,
  never counted as landed) vs **unknown** (timeout, network/CORS error with
  no answer — may have landed, never relabelled "failed", never low-risk),
  with the why.
- **Duplicate-risk rating before replay:** timeout + no dedupe id = high;
  idempotency key, provider delivery id (GitHub/Shopify/Svix headers) or
  event id present = elevated; clean refusal = low.
- **Onboarding:** empty desk explains the 3-step shift; 6 labelled SAMPLE
  parcels (Stripe/GitHub/Shopify/Twilio/custom billing, timestamped relative
  to load, realistic payloads/headers) cover every stamp and risk level and
  replay safely to httpbin. Search + filters; samples are excluded from
  desk totals, labelled in every export, auto-cleared by your first real
  parcel, and clearable separately.
- **Real replay:** POSTs the exact stored payload from your device after a
  confirm dialog showing target + payload SHA-256 + risk. Attempt timeline
  with status/latency/response excerpt; 5 failed attempts → dead-letter
  shelf (3xx redirect attempts count — a receiver that keeps redirecting
  never accepted the payload). Parcels edit in place (target/payload/status)
  with attempts and provenance kept.
- **Signature desk:** verify Stripe (`t=…,v1=…`, 5-minute window, multiple
  `v1=` values during secret rotation accepted if any matches), GitHub
  (`sha256=…`), Shopify (base64 HMAC-SHA256 of the raw body), Slack (`v0=…`
  HMAC with timestamp tolerance) and Twilio (HMAC-SHA1 over URL + sorted
  params) locally. Secret typed per check, cleared after, never stored or
  exported; a tampered body or wrong secret fails every scheme.
- **Vault:** evidence CSV (formula-neutralized) and share JSON are
  **redacted before export** — secret-like keys (authorization, api_key,
  token, password, signature…) and values (`sk_live…`, `Bearer…`, private
  keys, JWTs) masked, SAMPLE parcels labelled. The private JSON backup is
  the full-fidelity restore path (payloads as-is — keep it safe, samples
  excluded); restore round-trips and skips bad/duplicate rows. Print.

## Honest limits

- **Not a public 24/7 receiver.** A local app cannot sit in front of
  production webhooks; it recovers deliveries you bring it. A hosted relay is
  a later, separate decision.
- No background retries while closed. CORS-blocked targets report
  outcome-unknown, not failed. Metadata/link-local targets blocked.
- Replay is a real send — production duplicates can double-charge. The app
  warns; the decision is yours.

## Proof

`npx vite-node scripts/live-proof.ts` — the app's own lib against live
httpbin endpoints, 2026-12-26, all 13 checks passed: echo 200 with exact
payload round-trip (ACAO `*`), live 503/500/429/408 → retryable, 422/401/404
→ permanent, 302 redirect (manual) → permanent not landed, real timeout →
unknown with risk elevated/high by dedupe id, GitHub docs HMAC vector, fresh
Stripe signature + secret-rotation header valid, stale/tampered rejected.
Server API live replay the same day: intake 503 parcel → replay delivered
200, second replay 409, high-risk timeout parcel unacked 409 → acked replay
to a live 429 endpoint recorded ready/retryable. Full output:
`docs/live-replay-proof.txt`. (`scripts/replay-proof.mjs` is the older
3-endpoint smoke check.)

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
- `POST /deliveries/{id}/verify` — Stripe/GitHub/Shopify/Slack/Twilio
  signature verification (Slack takes `timestamp`, Twilio takes optional
  `url`, defaulting to the target). Secret is per-request only: never
  stored, logged, or echoed.
- `POST /deliveries/{id}/replay` — real httpx send of the exact payload.
  High duplicate risk needs `acknowledge_duplicate_risk: true`
  (DO NOT DOUBLE-FRANK gate); SSRF guards block metadata/link-local and
  private/loopback targets (DNS resolved and checked) unless
  `allow_local: true`. Attempt timeline in SQLite; 5 failed replays →
  dead-letter state, 3xx attempts included. Network-error replays record
  outcome-unknown (may have landed), so duplicate risk is re-rated
  elevated/high, never low.
- `POST /deliveries/{id}/replay/queue` — enqueue on Redis; the worker
  (`python -m app.worker`) replays from the queue, re-checking delivered
  state and the duplicate-risk gate at send time (state can change after
  enqueue). An atomic DB claim stops API + worker double-sending one parcel;
  one bad job never kills the worker.
- Replay sends direct by default (an env proxy would bypass the SSRF DNS
  guard); `REPLAY_TRUST_ENV=1` opts into proxy env where a network requires
  one, accepting the weaker guard. Intake validates status range, payload
  size (256 KiB) and header count.

Run it:

```bash
cd server
docker compose up --build        # api :8000 + worker + redis
# or without Docker:
python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
QUEUE_BACKEND=fake .venv/bin/uvicorn app.main:app --port 8000
.venv/bin/python -m pytest -q    # 23 tests
```

API docs at `http://localhost:8000/docs`. Architecture:
`app/logic.py` (classify/risk/HMAC/SSRF, mirrors `src/lib.ts`) →
`app/db.py` (SQLite) → `app/replay.py` (guarded httpx send) →
`app/queue.py` + `app/worker.py` (Redis) → `app/main.py` (FastAPI).
