export type State = "inbox" | "ready" | "delivered" | "dead-letter" | "discarded";
export interface Attempt { at: string; status: number | null; latencyMs: number | null; note: string; }
export interface Delivery {
  id: string; source: string; eventType: string; targetUrl: string; payload: string;
  headers: Record<string, string>; lastStatus: number | null; lastError: string;
  state: State; attempts: Attempt[]; createdAt: string; sample?: boolean;
}
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const nowIso = () => new Date().toISOString();
export const validStatus = (n: unknown): number | null =>
  typeof n === "number" && Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;

export function classify(d: Pick<Delivery, "lastStatus" | "lastError">): { kind: "retryable" | "permanent" | "unknown"; why: string } {
  const e = (d.lastError || "").toLowerCase();
  const s = d.lastStatus;
  if (s === 429) return { kind: "retryable", why: "429 rate-limited — receiver answered and asked you to slow down. Safe to retry after a pause." };
  if (s === 408 || s === 425) return { kind: "retryable", why: `${s} ${s === 408 ? "request timeout" : "too early"} — receiver asked for a later retry, it did not refuse the payload.` };
  if (s !== null && s >= 500) return { kind: "retryable", why: `${s} server error — receiver answered and refused. Replay may succeed once it recovers.` };
  if (s !== null && s >= 400) return { kind: "permanent", why: `${s} client error — replaying unchanged will almost certainly fail identically. Fix payload/auth/URL first.` };
  if (s !== null && s >= 300) return { kind: "permanent", why: `${s} redirect — the payload was not accepted at this URL and redirects are not followed. Fix the target URL first.` };
  if (s !== null && s >= 200) return { kind: "permanent", why: `${s} success — this already landed. Do not replay.` };
  if (/timeout|timed out|etimedout|abort/.test(e)) return { kind: "unknown", why: "Timeout — receiver may have processed it and answered too slowly. Never relabel this 'failed'." };
  if (/network|dns|fetch|connection|econn|socket|name_not_resolved|unreachable/.test(e)) return { kind: "retryable", why: "Network error before an answer — likely never arrived, but not proven." };
  return { kind: "unknown", why: "No status and no clear error — outcome unknown. Treat as possibly delivered." };
}

export function duplicateRisk(d: Delivery): { level: "low" | "elevated" | "high"; why: string; idempotencyKey: string | null } {
  const key = findIdempotencyKey(d);
  const c = classify(d);
  if (d.state === "delivered" || (d.lastStatus !== null && d.lastStatus >= 200 && d.lastStatus < 300))
    return { level: "high", why: "Already delivered — replay is a duplicate by definition.", idempotencyKey: key };
  if (c.kind === "unknown")
    return { level: key ? "elevated" : "high", why: key ? `Outcome unknown, but a dedupe id (${key}) is present — a correct receiver dedupes on it.` : "Outcome unknown and no idempotency/delivery id found — receiver may already have processed this. Replay can double-charge/double-ship.", idempotencyKey: key };
  if (c.kind === "permanent") return { level: "low", why: "Receiver refused it; duplicate risk low, but replay unchanged will fail again.", idempotencyKey: key };
  return { level: "low", why: "Receiver answered and refused (or never got it) — replay duplicate risk is low.", idempotencyKey: key };
}

const DEDUPE_HEADERS = /idempotency|x-github-delivery|x-shopify-webhook-id|svix-id|webhook-id|x-request-id/i;
export function findIdempotencyKey(d: Pick<Delivery, "headers" | "payload">): string | null {
  for (const [k, v] of Object.entries(d.headers || {})) if (DEDUPE_HEADERS.test(k) && v) return String(v);
  try {
    const o = JSON.parse(d.payload);
    for (const k of ["idempotency_key", "idempotencyKey", "event_id", "delivery_id", "id"]) {
      const v = o?.[k];
      if ((typeof v === "string" && v) || typeof v === "number") return String(v);
    }
  } catch { /* not json */ }
  return null;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const timingSafeEq = (a: string, b: string) => a.length === b.length && [...a].reduce((acc, ch, i) => acc | (ch.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

export async function verifyGitHub(payload: string, signatureHeader: string, secret: string): Promise<boolean> {
  if (!secret || !signatureHeader.trim()) return false;
  const expected = "sha256=" + (await hmacHex(secret, payload));
  return timingSafeEq(expected, signatureHeader.trim().toLowerCase());
}
export async function verifyStripe(payload: string, signatureHeader: string, secret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): Promise<{ ok: boolean; why: string }> {
  // Stripe may send several v1 values during secret rotation — any match is valid.
  let t = 0; const v1s: string[] = [];
  for (const piece of signatureHeader.split(",")) {
    const i = piece.indexOf("="); if (i < 0) continue;
    const k = piece.slice(0, i).trim(), v = piece.slice(i + 1).trim();
    if (k === "t" && !t) t = Number(v);
    if (k === "v1" && v) v1s.push(v);
  }
  if (!t || !v1s.length) return { ok: false, why: "Header missing t= or v1=." };
  if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, why: `Timestamp outside ${toleranceSec}s window — possible replay attack or clock skew.` };
  const expected = await hmacHex(secret, `${t}.${payload}`);
  return v1s.some((v) => timingSafeEq(expected, v.toLowerCase()))
    ? { ok: true, why: "Signature valid and timestamp fresh." }
    : { ok: false, why: "Signature does not match payload + secret." };
}

const METADATA = new Set(["169.254.169.254", "100.100.100.200", "fd00:ec2::254", "metadata.google.internal", "metadata.google"]);
export function guardTarget(url: string): string | null {
  let u: URL; try { u = new URL(url); } catch { return "Not a valid URL."; }
  if (!/^https?:$/.test(u.protocol)) return "Only http/https targets.";
  if (u.username || u.password) return "Credentials in URL are refused.";
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  // URL normalizes ::ffff:169.254.169.254 to ::ffff:a9fe:a9fe — decode both forms.
  let unwrapped = h.startsWith("::ffff:") ? h.slice(7) : h;
  const hexMapped = unwrapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (h.startsWith("::ffff:") && hexMapped) {
    const a = parseInt(hexMapped[1], 16), b = parseInt(hexMapped[2], 16);
    unwrapped = `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  if (METADATA.has(h) || METADATA.has(unwrapped) || h.startsWith("169.254.") || h.startsWith("fe80:") || unwrapped.startsWith("169.254."))
    return "Link-local / cloud-metadata targets are blocked.";
  if (h === "0.0.0.0" || h === "::") return "Unspecified address targets are blocked.";
  return null;
}
export const isLocalTarget = (url: string) => {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return h === "localhost" || h.endsWith(".local") || h === "::1" ||
      /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h);
  } catch { return false; }
};

const cleanHeaders = (h: unknown): Record<string, string> =>
  h && typeof h === "object" && !Array.isArray(h)
    ? Object.fromEntries(Object.entries(h as Record<string, unknown>).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))
    : {};

export function parseImport(text: string): { rows: Partial<Delivery>[]; error?: string } {
  const t = text.trim(); if (!t) return { rows: [], error: "Nothing to import." };
  try {
    const o = JSON.parse(t);
    const arr = (Array.isArray(o) ? o : [o]).filter((r) => r && typeof r === "object" && !Array.isArray(r));
    if (!arr.length) return { rows: [], error: "JSON parsed, but no delivery objects found." };
    return { rows: arr.map((r: any) => ({
      source: String(r.source ?? r.provider ?? "import"), eventType: String(r.eventType ?? r.event_type ?? r.type ?? r.event ?? "webhook"),
      targetUrl: String(r.targetUrl ?? r.target_url ?? r.url ?? r.destination ?? ""), payload: typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload ?? r.body ?? r),
      headers: cleanHeaders(r.headers),
      lastStatus: validStatus(r.lastStatus ?? r.last_status ?? r.status),
      lastError: String(r.lastError ?? r.last_error ?? r.error ?? ""),
    })) };
  } catch { /* fall to CSV */ }
  const lines = t.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { rows: [], error: "Not JSON and not CSV with a header row." };
  const head = splitCsv(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (names: string[]) => head.findIndex((h) => names.includes(h));
  const rows = lines.slice(1).map((line) => {
    const c = splitCsv(line); const get = (names: string[]) => { const i = idx(names); return i >= 0 ? c[i] ?? "" : ""; };
    const st = get(["laststatus", "last_status", "status", "statuscode"]);
    return { source: get(["source", "provider"]) || "csv", eventType: get(["eventtype", "event_type", "type", "event"]) || "webhook",
      targetUrl: get(["targeturl", "target_url", "url", "destination"]), payload: get(["payload", "body"]) || "{}",
      headers: {}, lastStatus: st ? validStatus(Number(st)) : null, lastError: get(["lasterror", "last_error", "error"]) };
  });
  return { rows };
}
export function splitCsv(line: string): string[] {
  const out: string[] = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; }
  out.push(cur); return out;
}
export const dedupeKey = (d: Pick<Delivery, "targetUrl" | "payload">) => d.targetUrl + "\n" + d.payload;
export const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
export function toCsv(rows: Delivery[]): string {
  const head = "id,source,eventType,targetUrl,state,classification,duplicateRisk,lastStatus,attempts,createdAt";
  return [head, ...rows.map((d) => [d.id, d.source, d.eventType, d.targetUrl, d.state, classify(d).kind, duplicateRisk(d).level, d.lastStatus ?? "", d.attempts.length, d.createdAt].map(csvCell).join(","))].join("\n");
}
export const backoffSec = (attempt: number) => Math.min(3600, 30 * 2 ** Math.max(0, attempt - 1));
export const failedAttempts = (d: Delivery) => d.attempts.filter((a) => a.status === null || a.status >= 400).length;

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "";
  const abs = Math.abs(diff), suffix = diff >= 0 ? "ago" : "from now";
  const mins = Math.round(abs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ${suffix}`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ${suffix}`;
  return `${Math.round(hrs / 24)}d ${suffix}`;
}

/** Validate/normalize anything from localStorage or a backup file; drops junk rows. */
export function normalizeDeliveries(raw: unknown): Delivery[] {
  if (!Array.isArray(raw)) return [];
  const states: State[] = ["inbox", "ready", "delivered", "dead-letter", "discarded"];
  return raw.filter((r: any) => r && typeof r === "object" && typeof r.targetUrl === "string" && typeof r.payload === "string")
    .map((r: any) => ({
      id: String(r.id || uid()), source: String(r.source || "manual"), eventType: String(r.eventType || "webhook"),
      targetUrl: r.targetUrl, payload: r.payload, headers: cleanHeaders(r.headers),
      lastStatus: validStatus(r.lastStatus), lastError: String(r.lastError || ""),
      state: states.includes(r.state) ? r.state : "inbox",
      attempts: Array.isArray(r.attempts) ? r.attempts.filter((a: any) => a && typeof a === "object").map((a: any) => ({
        at: String(a.at || nowIso()), status: validStatus(a.status),
        latencyMs: typeof a.latencyMs === "number" ? a.latencyMs : null, note: String(a.note || ""),
      })) : [],
      createdAt: String(r.createdAt || nowIso()), sample: !!r.sample,
    }));
}

/** Realistic SAMPLE parcels, timestamped relative to load time so the desk
 *  always reads like this morning's failures. Targets are httpbin so a sample
 *  replay is safe to try; payloads/headers mirror the real providers. */
export function samples(now = Date.now()): Delivery[] {
  const ago = (mins: number) => new Date(now - mins * 60000).toISOString();
  const sec = (mins: number) => Math.floor((now - mins * 60000) / 1000);
  const mk = (p: Partial<Delivery>): Delivery => ({
    id: uid(), source: "Stripe", eventType: "payment_intent.succeeded",
    targetUrl: "https://httpbin.org/post", payload: "{}", headers: { "Content-Type": "application/json" },
    lastStatus: 503, lastError: "", state: "inbox", attempts: [], createdAt: ago(47), sample: true, ...p,
  });
  return [
    mk({
      payload: JSON.stringify({ id: "evt_1Q8xK2LmNoPqRsTuVwXyZ", object: "event", type: "payment_intent.succeeded", created: sec(47), livemode: false, data: { object: { id: "pi_3Q8xK2LmNoPqRsTu", amount: 12999, amount_received: 12999, currency: "usd", customer: "cus_Q7aBcDeFgHiJkL", status: "succeeded", metadata: { order_id: "ord_8841" } } } }, null, 2),
      headers: { "Content-Type": "application/json", "Stripe-Signature": "t=1735000000,v1=sample_signature_not_a_secret" },
      attempts: [
        { at: ago(47), status: 503, latencyMs: 812, note: "SAMPLE original failure — billing service restarting" },
        { at: ago(32), status: 503, latencyMs: 640, note: "SAMPLE provider retry 1" },
        { at: ago(12), status: 503, latencyMs: 905, note: "SAMPLE provider retry 2" },
      ],
    }),
    mk({
      source: "GitHub", eventType: "push", createdAt: ago(23), lastStatus: null, lastError: "timeout after 10s",
      payload: JSON.stringify({ ref: "refs/heads/main", before: "7f3a9c1e2b4d5a6f8091a2b3c4d5e6f708192a3b", after: "9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b09", repository: { full_name: "northwind/shop-api", private: true }, pusher: { name: "priya-dev" }, commits: [{ id: "9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b09", message: "fix: checkout totals rounding", author: { name: "Priya" } }] }, null, 2),
      headers: { "Content-Type": "application/json", "X-GitHub-Event": "push", "X-GitHub-Delivery": "8f14e45f-ea0d-4b3a-9c2d-1a2b3c4d5e6f" },
      attempts: [{ at: ago(23), status: null, latencyMs: 10000, note: "SAMPLE timeout — outcome unknown, delivery id present" }],
    }),
    mk({
      source: "Custom billing", eventType: "invoice.paid", createdAt: ago(8), lastStatus: null, lastError: "timeout after 15s",
      payload: JSON.stringify({ type: "invoice.paid", invoice_number: "INV-2026-1042", customer_email: "ops@client.example", total_minor: 499900, currency: "INR" }, null, 2),
      headers: { "Content-Type": "application/json" },
      attempts: [{ at: ago(8), status: null, latencyMs: 15000, note: "SAMPLE timeout, NO dedupe id — double-charge risk" }],
    }),
    mk({
      source: "Shopify", eventType: "orders/create", createdAt: ago(95), lastStatus: 422,
      targetUrl: "https://httpbin.org/status/422",
      payload: JSON.stringify({ id: 6123456789012, order_number: 1042, total_price: "2499.00", currency: "INR", financial_status: "paid", fulfillment_status: null, line_items: [{ title: "Mechanical keyboard", quantity: 1, price: "2499.00" }] }, null, 2),
      headers: { "Content-Type": "application/json", "X-Shopify-Topic": "orders/create", "X-Shopify-Webhook-Id": "a1b2c3d4-1111-4222-8333-444455556666" },
      attempts: [{ at: ago(95), status: 422, latencyMs: 240, note: "SAMPLE permanent refusal — warehouse rejected SKU mapping" }],
    }),
    mk({
      source: "Twilio", eventType: "message.status", createdAt: ago(5), lastStatus: 429,
      targetUrl: "https://httpbin.org/status/429",
      payload: JSON.stringify({ MessageSid: "SM9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d", MessageStatus: "delivered", To: "+919876543210", From: "+14155552671" }, null, 2),
      headers: { "Content-Type": "application/json", "X-Twilio-Signature": "sample_signature_not_a_secret" },
      attempts: [{ at: ago(5), status: 429, latencyMs: 180, note: "SAMPLE rate-limited — wait, then replay" }],
    }),
    mk({
      source: "Stripe", eventType: "invoice.payment_succeeded", createdAt: ago(180), lastStatus: 200, state: "delivered",
      payload: JSON.stringify({ id: "evt_1Q7wJ1KlMnOpQrStUvWxYz", object: "event", type: "invoice.payment_succeeded", created: sec(180), livemode: false, data: { object: { id: "in_1Q7wJ1KlMnOpQrSt", amount_paid: 4999, currency: "usd", customer: "cus_Q6zYxWvUtSrQpOn", status: "paid" } } }, null, 2),
      headers: { "Content-Type": "application/json", "Stripe-Signature": "t=1734990000,v1=sample_signature_not_a_secret" },
      attempts: [
        { at: ago(182), status: 500, latencyMs: 733, note: "SAMPLE original failure" },
        { at: ago(180), status: 200, latencyMs: 391, note: "SAMPLE replay landed — do not send again" },
      ],
    }),
  ];
}
