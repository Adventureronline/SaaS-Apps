export type State = "inbox" | "ready" | "delivered" | "dead-letter" | "discarded";
export interface Attempt { at: string; status: number | null; latencyMs: number | null; note: string; }
export interface Delivery {
  id: string; source: string; eventType: string; targetUrl: string; payload: string;
  headers: Record<string, string>; lastStatus: number | null; lastError: string;
  state: State; attempts: Attempt[]; createdAt: string; sample?: boolean;
  /** Where this parcel came from (import preset / manual / SAMPLE seed) and when it was brought in / last checked. */
  provenance?: string; checkedAt?: string;
}
export const APP_VERSION = "0.3.0";
export const DEAD_LETTER_THRESHOLD = 5;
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
  if (/network|dns|fetch|connection|econn|socket|name_not_resolved|unreachable|cors|reset|broken pipe/.test(e)) return { kind: "unknown", why: "Network/CORS error with no answer — the request may have landed and the reply was lost, or it may never have arrived. Outcome unknown, never 'failed' and never low-risk." };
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
  return { level: "low", why: "Receiver answered and refused — replay duplicate risk is low.", idempotencyKey: key };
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
async function hmacBytes(secret: string, msg: string, hash: "SHA-256" | "SHA-1"): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
}
async function hmacHex(secret: string, msg: string): Promise<string> {
  return [...await hmacBytes(secret, msg, "SHA-256")].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmacBase64(secret: string, msg: string, hash: "SHA-256" | "SHA-1"): Promise<string> {
  const bytes = await hmacBytes(secret, msg, hash);
  let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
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

export interface SigResult { ok: boolean; why: string }
/** Shopify: X-Shopify-Hmac-Sha256 = base64(HMAC-SHA256(raw body, app secret)). */
export async function verifyShopify(payload: string, signatureHeader: string, secret: string): Promise<SigResult> {
  if (!secret || !signatureHeader.trim()) return { ok: false, why: "Missing secret or X-Shopify-Hmac-Sha256 header." };
  const expected = await hmacBase64(secret, payload, "SHA-256");
  return timingSafeEq(expected, signatureHeader.trim())
    ? { ok: true, why: "Shopify base64 HMAC-SHA256 matches the exact raw body." }
    : { ok: false, why: "Shopify signature does not match payload + secret — tampered body or wrong secret." };
}
/** Slack: X-Slack-Signature = v0=hex(HMAC-SHA256("v0:{timestamp}:{raw body}", signing secret)),
 *  with X-Slack-Request-Timestamp inside a 5-minute window. */
export async function verifySlack(payload: string, signatureHeader: string, timestamp: string | number, secret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): Promise<SigResult> {
  const t = Number(timestamp);
  if (!secret || !signatureHeader.trim()) return { ok: false, why: "Missing secret or X-Slack-Signature header." };
  if (!Number.isFinite(t) || t <= 0) return { ok: false, why: "Missing/invalid X-Slack-Request-Timestamp." };
  if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, why: `Slack timestamp outside ${toleranceSec}s window — possible replay attack or clock skew.` };
  const expected = "v0=" + (await hmacHex(secret, `v0:${t}:${payload}`));
  return timingSafeEq(expected, signatureHeader.trim().toLowerCase())
    ? { ok: true, why: "Slack v0 signature valid and timestamp fresh." }
    : { ok: false, why: "Slack signature does not match payload + timestamp + secret — tampered body or wrong secret." };
}
/** Twilio: X-Twilio-Signature = base64(HMAC-SHA1(url + sorted param name/value pairs, auth token)).
 *  Params may be a record, a form-encoded string, or a JSON object string of params. */
export async function verifyTwilio(url: string, params: Record<string, string> | string, signatureHeader: string, secret: string): Promise<SigResult> {
  if (!secret || !signatureHeader.trim()) return { ok: false, why: "Missing secret (auth token) or X-Twilio-Signature header." };
  if (!url.trim()) return { ok: false, why: "Twilio signing needs the exact webhook URL Twilio called." };
  let entries: [string, string][] = [];
  if (typeof params === "string") {
    const t = params.trim();
    if (t.startsWith("{")) {
      try { const o = JSON.parse(t); entries = Object.entries(o ?? {}).map(([k, v]) => [k, String(v)]); }
      catch { return { ok: false, why: "Params are neither form-encoded nor a JSON object." }; }
    } else if (t) entries = [...new URLSearchParams(t).entries()];
  } else entries = Object.entries(params ?? {}).map(([k, v]) => [k, String(v)]);
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const data = url.trim() + entries.map(([k, v]) => k + v).join("");
  const expected = await hmacBase64(secret, data, "SHA-1");
  return timingSafeEq(expected, signatureHeader.trim())
    ? { ok: true, why: "Twilio HMAC-SHA1 over URL + sorted params matches." }
    : { ok: false, why: "Twilio signature does not match URL + params + secret — tampered params/URL or wrong auth token." };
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

export interface ImportResult { rows: Partial<Delivery>[]; error?: string; preset: string; skipped: number }
const asRec = (v: unknown): Record<string, any> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null;
const payloadString = (v: unknown): string =>
  typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);
const explicitTarget = (r: Record<string, any>): string =>
  String(r.targetUrl ?? r.target_url ?? r.destination ?? r.endpoint_url ?? r.endpointUrl ??
    asRec(r.config)?.url ?? asRec(r.webhook_endpoint)?.url ?? "");
const isoOrUndef = (v: unknown): string | undefined => {
  if (typeof v === "number" && v > 0) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && v && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return undefined;
};
function importAttempt(status: number | null, at: string | undefined, preset: string): Attempt[] {
  return status !== null || at
    ? [{ at: at || nowIso(), status, latencyMs: null, note: `Imported ${preset} delivery attempt` }]
    : [];
}
const stateForStatus = (status: number | null): State =>
  status !== null && status >= 200 && status < 300 ? "delivered" : "inbox";

/** Map one provider-export row to a parcel, or null for a bad row (counted as skipped).
 *  Presets: Stripe events, GitHub webhook deliveries, Svix messages/attempts.
 *  Provider API URLs (e.g. GitHub's delivery `url`) are NEVER used as the replay
 *  target — only an explicit target/endpoint field is; otherwise the parcel is
 *  imported target-less and the user edits the target in place before replay. */
function mapImportRow(r: Record<string, any>, checkedAt: string): { row: Partial<Delivery>; preset: string } | null {
  const id = String(r.id ?? "");
  // --- Stripe event export ---
  if (r.object === "event" || (/^evt_/.test(id) && asRec(r.data) && typeof r.type === "string")) {
    const payload = payloadString(r.payload ?? r.body) || JSON.stringify(r);
    const status = validStatus(r.status_code ?? r.response_status ?? r.lastStatus ?? r.last_status);
    const at = isoOrUndef(r.created);
    return { preset: "Stripe", row: {
      source: "Stripe", eventType: String(r.type ?? "webhook"), targetUrl: explicitTarget(r),
      payload, headers: cleanHeaders(r.headers), lastStatus: status,
      lastError: String(r.lastError ?? r.last_error ?? r.error ?? ""),
      state: stateForStatus(status), attempts: importAttempt(status, at, "Stripe"),
      createdAt: at, provenance: "Stripe delivery export import", checkedAt,
    } };
  }
  // --- GitHub webhook delivery export ---
  const req = asRec(r.request);
  const reqHeaders = cleanHeaders(req?.headers ?? r.headers);
  const ghHeader = Object.keys(reqHeaders).some((k) => /^x-github-/i.test(k));
  if ((r.guid && (r.event || r.status_code !== undefined || req)) || ghHeader || (req && asRec(r.response) && r.event)) {
    const payload = payloadString(req?.payload ?? r.payload ?? r.body);
    if (!payload) return null; // delivery metadata without the payload is not replayable
    const status = validStatus(r.status_code ?? r.lastStatus ?? r.last_status);
    const at = isoOrUndef(r.delivered_at ?? r.created_at);
    const headers = { ...reqHeaders };
    if (r.guid && !Object.keys(headers).some((k) => k.toLowerCase() === "x-github-delivery"))
      headers["X-GitHub-Delivery"] = String(r.guid);
    return { preset: "GitHub", row: {
      source: "GitHub",
      eventType: String(r.event ?? headers["X-GitHub-Event"] ?? "webhook") + (r.action ? `.${r.action}` : ""),
      targetUrl: explicitTarget(r), payload, headers, lastStatus: status,
      lastError: status === null && typeof r.status === "string" && /fail/i.test(r.status)
        ? `GitHub delivery status: ${r.status} (no status code — outcome unknown)` : String(r.last_error ?? ""),
      state: stateForStatus(status), attempts: importAttempt(status, at, "GitHub"),
      createdAt: at, provenance: "GitHub delivery export import", checkedAt,
    } };
  }
  // --- Svix message / attempt export ---
  const isSvixAttempt = r.responseStatusCode !== undefined || (r.msgId && r.endpointId) || /^att_/.test(id);
  const isSvixMessage = (/^msg_/.test(id) && (r.eventType || r.payload !== undefined)) ||
    (typeof r.eventType === "string" && r.payload !== undefined && (r.channels || r.eventId));
  if (isSvixAttempt || isSvixMessage) {
    const payload = payloadString(r.payload ?? asRec(r.msg)?.payload ?? asRec(r.message)?.payload);
    if (!payload) return null; // attempt metadata without payload cannot be replayed
    const status = validStatus(r.responseStatusCode ?? r.status_code ?? r.lastStatus);
    const at = isoOrUndef(r.timestamp ?? r.createdAt ?? r.created_at);
    const headers = cleanHeaders(r.headers);
    const msgId = String(r.msgId ?? (isSvixMessage ? id : ""));
    if (msgId && !Object.keys(headers).some((k) => /^(svix-id|webhook-id)$/i.test(k))) headers["svix-id"] = msgId;
    const attempts: Attempt[] = Array.isArray(r.attempts)
      ? r.attempts.map(asRec).filter(Boolean).map((a: any) => ({
          at: isoOrUndef(a.timestamp ?? a.createdAt) || nowIso(),
          status: validStatus(a.responseStatusCode ?? a.status_code), latencyMs: null,
          note: `Imported Svix attempt${typeof a.status === "string" ? ` (${a.status})` : ""}`,
        }))
      : importAttempt(status, at, "Svix");
    const lastAttempt = attempts[attempts.length - 1];
    const effStatus = status ?? lastAttempt?.status ?? null;
    return { preset: "Svix", row: {
      source: "Svix", eventType: String(r.eventType ?? r.event_type ?? r.type ?? "webhook"),
      // A Svix attempt's `url` IS the endpoint it was sent to.
      targetUrl: explicitTarget(r) || (isSvixAttempt ? String(r.url ?? "") : ""),
      payload, headers, lastStatus: effStatus,
      lastError: effStatus === null && typeof r.status === "string" && /fail|pending|sending/i.test(r.status)
        ? `Svix attempt status: ${r.status} (no response code — outcome unknown)` : "",
      state: stateForStatus(effStatus), attempts, createdAt: at,
      provenance: "Svix delivery export import", checkedAt,
    } };
  }
  // --- generic row ---
  const targetUrl = String(r.targetUrl ?? r.target_url ?? r.url ?? r.destination ?? "");
  const payload = typeof r.payload === "string" ? r.payload
    : r.payload !== undefined || r.body !== undefined ? payloadString(r.payload ?? r.body)
    : targetUrl ? JSON.stringify(r) : "";
  if (!targetUrl && (!payload || payload === "{}")) return null;
  const status = validStatus(r.lastStatus ?? r.last_status ?? r.status);
  return { preset: "generic", row: {
    source: String(r.source ?? r.provider ?? "import"),
    eventType: String(r.eventType ?? r.event_type ?? r.type ?? r.event ?? "webhook"),
    targetUrl, payload, headers: cleanHeaders(r.headers), lastStatus: status,
    lastError: String(r.lastError ?? r.last_error ?? r.error ?? ""),
    state: stateForStatus(status), provenance: "generic JSON import", checkedAt,
  } };
}

export function parseImport(text: string, now = new Date()): ImportResult {
  const checkedAt = now.toISOString();
  const t = text.trim(); if (!t) return { rows: [], error: "Nothing to import.", preset: "none", skipped: 0 };
  try {
    const o = JSON.parse(t);
    let arr: unknown[]; let wrapperPreset = "";
    if (Array.isArray(o)) arr = o;
    else if (asRec(o)) {
      const rec = o as Record<string, any>;
      const listKey = ["data", "deliveries", "events", "messages", "attempts", "results", "items"]
        .find((k) => Array.isArray(rec[k]));
      // A Stripe event's own `data` is an object, not a list — only unwrap arrays,
      // and never unwrap a single preset object that merely contains a list field.
      if (listKey && rec.object !== "event" && !rec.guid && !rec.eventType) {
        arr = rec[listKey];
        if (rec.object === "list") wrapperPreset = "Stripe";
      } else arr = [o];
    } else arr = [o];
    const rows: Partial<Delivery>[] = []; let skipped = 0; const presets = new Set<string>();
    for (const item of arr) {
      const rec = asRec(item);
      const mapped = rec ? mapImportRow(rec, checkedAt) : null;
      if (!mapped) { skipped++; continue; }
      rows.push(mapped.row); presets.add(mapped.preset);
    }
    if (!rows.length)
      return { rows: [], preset: wrapperPreset || "none", skipped,
        error: `JSON parsed, but no delivery objects found (${skipped} bad row(s) skipped).` };
    const specific = [...presets].filter((x) => x !== "generic");
    return { rows, skipped, preset: specific.length === 1 ? specific[0] : specific.length ? "mixed provider" : wrapperPreset || "generic" };
  } catch { /* fall to CSV */ }
  const lines = t.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { rows: [], error: "Not JSON and not CSV with a header row.", preset: "none", skipped: 0 };
  const head = splitCsv(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (names: string[]) => head.findIndex((h) => names.includes(h));
  const rows: Partial<Delivery>[] = []; let skipped = 0;
  for (const line of lines.slice(1)) {
    const c = splitCsv(line); const get = (names: string[]) => { const i = idx(names); return i >= 0 ? c[i] ?? "" : ""; };
    const targetUrl = get(["targeturl", "target_url", "url", "destination"]);
    const payload = get(["payload", "body"]);
    if (!targetUrl && !payload) { skipped++; continue; }
    const st = get(["laststatus", "last_status", "status", "statuscode"]);
    const status = st ? validStatus(Number(st)) : null;
    rows.push({ source: get(["source", "provider"]) || "csv",
      eventType: get(["eventtype", "event_type", "type", "event"]) || "webhook",
      targetUrl, payload: payload || "{}", headers: {}, lastStatus: status,
      lastError: get(["lasterror", "last_error", "error"]), state: stateForStatus(status),
      provenance: "CSV import", checkedAt });
  }
  if (!rows.length) return { rows: [], preset: "CSV", skipped, error: `CSV parsed, but no delivery rows found (${skipped} bad row(s) skipped).` };
  return { rows, preset: "CSV", skipped };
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
  const head = "id,source,eventType,targetUrl,state,classification,duplicateRisk,lastStatus,attempts,createdAt,sample,provenance,checkedAt";
  return [head, ...rows.map((d) => [d.id, redactText(d.source), redactText(d.eventType), redactUrl(d.targetUrl), d.state, classify(d).kind, duplicateRisk(d).level, d.lastStatus ?? "", d.attempts.length, d.createdAt, d.sample ? "SAMPLE" : "real", d.provenance ?? "", d.checkedAt ?? ""].map(csvCell).join(","))].join("\n");
}
export const backoffSec = (attempt: number) => Math.min(3600, 30 * 2 ** Math.max(0, attempt - 1));
/** A replay attempt that did not land: no answer, 1xx, or 3xx/4xx/5xx.
 *  3xx counts — a receiver that keeps redirecting never accepts the payload,
 *  so repeated 302s must reach the dead-letter shelf like any other failure. */
export const isFailedAttempt = (status: number | null) =>
  status === null || status < 200 || status >= 300;
export const failedAttempts = (d: Delivery) => d.attempts.filter((a) => isFailedAttempt(a.status)).length;
export function stateAfterReplay(d: Delivery, status: number | null): State {
  if (status !== null && status >= 200 && status < 300) return "delivered";
  return failedAttempts(d) + 1 >= DEAD_LETTER_THRESHOLD ? "dead-letter" : "ready";
}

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
      provenance: typeof r.provenance === "string" ? r.provenance : undefined,
      checkedAt: typeof r.checkedAt === "string" ? r.checkedAt : undefined,
    }));
}

/** Realistic SAMPLE parcels, timestamped relative to load time so the desk
 *  always reads like this morning's failures. Targets are httpbin so a sample
 *  replay is safe to try; payloads/headers mirror the real providers. */
export function samples(now = Date.now()): Delivery[] {
  const ago = (mins: number) => new Date(now - mins * 60000).toISOString();
  const sec = (mins: number) => Math.floor((now - mins * 60000) / 1000);
  const mk = (p: Partial<Delivery>): Delivery => {
    const d: Delivery = {
      id: uid(), source: "Stripe", eventType: "payment_intent.succeeded",
      targetUrl: "https://httpbin.org/post", payload: "{}", headers: { "Content-Type": "application/json" },
      lastStatus: 503, lastError: "", state: "inbox", attempts: [], createdAt: ago(47), sample: true,
      provenance: "SAMPLE seed", ...p,
    };
    d.checkedAt = d.createdAt;
    return d;
  };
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

/* ---------------- redaction before export/share ----------------
 * Secret-like keys (authorization, api_key, token, password, signature, …)
 * and secret-like values (sk_live…, whsec_…, Bearer …, private keys, JWTs)
 * are masked in every share/evidence export. The private backup below is the
 * only full-fidelity path and is labelled as such in the UI. */
export const REDACTED = "[redacted]";
const SECRET_KEY = /authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|token|password|passwd|secret|signature|hmac|private[-_]?key|cookie|credential|session[-_]?id/i;
export const isSecretKey = (k: string) => SECRET_KEY.test(k);
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{6,}/g,
  /\bwhsec_[A-Za-z0-9_-]{6,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/g,
];
export function redactText(text: string): string {
  let out = String(text ?? "");
  for (const re of SECRET_VALUE_PATTERNS) out = out.replace(re, REDACTED);
  // key=value / key: value pairs in raw (non-JSON) text
  out = out.replace(
    /\b(authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|token|password|passwd|secret|signature|hmac)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s&,;"']+)/gi,
    `$1$2${REDACTED}`);
  return out;
}
export function redactValue(v: unknown, key = ""): unknown {
  if (key && isSecretKey(key)) return REDACTED;
  if (typeof v === "string") return redactText(v);
  if (Array.isArray(v)) return v.map((x) => redactValue(x));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redactValue(x, k)]));
  return v;
}
export function redactPayload(payload: string): string {
  const t = (payload ?? "").trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try { return JSON.stringify(redactValue(JSON.parse(t)), null, 2); } catch { /* raw text below */ }
  }
  if (/^[^=\s&]+=[^&]*(&[^=\s&]+=[^&]*)*$/.test(t)) {
    return t.split("&").map((pair) => {
      const i = pair.indexOf("="); const k = pair.slice(0, i);
      let decoded = k; try { decoded = decodeURIComponent(k.replace(/\+/g, " ")); } catch { /* keep raw */ }
      return isSecretKey(decoded) ? `${k}=${REDACTED}` : `${k}=${redactText(pair.slice(i + 1))}`;
    }).join("&");
  }
  return redactText(payload ?? "");
}
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.username) u.username = REDACTED;
    if (u.password) u.password = REDACTED;
    for (const k of [...u.searchParams.keys()])
      if (isSecretKey(k)) u.searchParams.set(k, REDACTED);
    return redactText(u.toString());
  } catch { return redactText(url ?? ""); }
}
export function redactDelivery(d: Delivery): Delivery {
  return {
    ...d, targetUrl: redactUrl(d.targetUrl), payload: redactPayload(d.payload),
    headers: Object.fromEntries(Object.entries(d.headers || {}).map(([k, v]) =>
      [k, isSecretKey(k) ? REDACTED : redactText(String(v))])),
    lastError: redactText(d.lastError || ""),
    attempts: d.attempts.map((a) => ({ ...a, note: redactText(a.note || "") })),
    sample: !!d.sample,
  };
}
/** Share/evidence export: redacted, SAMPLE parcels labelled sample:true. */
export function exportRedacted(items: Delivery[], now = new Date()): string {
  return JSON.stringify({
    app: "DeadLetterDesk", version: APP_VERSION, exportedAt: now.toISOString(), redacted: true,
    note: "Secret-like keys/values masked before export. SAMPLE parcels are labelled sample:true and are not real deliveries.",
    deliveries: items.map(redactDelivery),
  }, null, 2);
}

/* ---------------- backup / restore ----------------
 * Private backup is full-fidelity (payloads as-is — keep the file safe) and
 * excludes SAMPLE parcels. Restore accepts this envelope or a legacy bare array. */
export function makeBackup(items: Delivery[], now = new Date()): string {
  return JSON.stringify({
    app: "DeadLetterDesk", version: APP_VERSION, exportedAt: now.toISOString(), backup: true,
    note: "Private full-fidelity backup — contains payloads exactly as stored. Keep this file safe. SAMPLE parcels excluded.",
    deliveries: items.filter((d) => !d.sample),
  }, null, 2);
}
export function parseBackup(text: string): { items: Delivery[]; skipped: number; error?: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { items: [], skipped: 0, error: "That file is not valid JSON — desk unchanged." }; }
  const arr = Array.isArray(parsed) ? parsed
    : asRec(parsed) && Array.isArray((parsed as any).deliveries) ? (parsed as any).deliveries : null;
  if (!arr) return { items: [], skipped: 0, error: "That file holds no deliveries list — desk unchanged." };
  const normalized = normalizeDeliveries(arr);
  const seen = new Set<string>(); const items: Delivery[] = []; let skipped = arr.length - normalized.length;
  for (const d of normalized) {
    const k = dedupeKey(d);
    if (seen.has(k)) { skipped++; continue; }
    seen.add(k); items.push(d);
  }
  if (!items.length) return { items: [], skipped, error: "That file holds no valid parcels — desk unchanged." };
  return { items, skipped };
}

/* ---------------- desk merge / edit / counts ---------------- */
/** Add rows with dedupe (same target+payload). The first real parcel onto a
 *  samples-only desk auto-clears the SAMPLE parcels; samples loaded later,
 *  alongside real parcels, stay until cleared by hand. */
export function mergeDeliveries(existing: Delivery[], rows: Partial<Delivery>[], now = nowIso()):
  { items: Delivery[]; added: number; skippedDuplicates: number; purgedSamples: number } {
  const existingReal = existing.filter((d) => !d.sample);
  const seenReal = new Set(existingReal.map(dedupeKey));
  const seenAll = new Set(existing.map(dedupeKey));
  const fresh: Delivery[] = []; let skippedDuplicates = 0;
  for (const r of rows) {
    const d: Delivery = {
      id: uid(), source: r.source || "manual", eventType: r.eventType || "webhook",
      targetUrl: r.targetUrl || "", payload: r.payload || "{}", headers: r.headers || { "Content-Type": "application/json" },
      lastStatus: r.lastStatus ?? null, lastError: r.lastError || "",
      state: r.state || "inbox", attempts: r.attempts || [], createdAt: r.createdAt || now,
      sample: r.sample, provenance: r.provenance || (r.sample ? "SAMPLE seed" : "manual intake"),
      checkedAt: r.checkedAt || now,
    };
    const key = dedupeKey(d);
    // A real row that only duplicates a SAMPLE still counts as the first real parcel.
    const dup = d.sample || existingReal.length ? seenAll.has(key) : seenReal.has(key) || fresh.some((f) => dedupeKey(f) === key);
    if (dup) { skippedDuplicates++; continue; }
    seenAll.add(key); seenReal.add(key); fresh.push(d);
  }
  const addedReal = fresh.some((d) => !d.sample);
  const purgedSamples = addedReal && existingReal.length === 0 ? existing.length - existingReal.length : 0;
  const base = purgedSamples ? existingReal : existing;
  return { items: [...fresh, ...base], added: fresh.length, skippedDuplicates, purgedSamples };
}
/** Edit a parcel in place: identity, attempts, sample flag and provenance survive. */
export function updateDelivery(items: Delivery[], id: string,
  patch: Partial<Pick<Delivery, "source" | "eventType" | "targetUrl" | "payload" | "headers" | "lastStatus" | "lastError">>,
  now = nowIso()): Delivery[] {
  return items.map((d) => d.id !== id ? d : {
    ...d, ...patch,
    lastStatus: patch.lastStatus !== undefined ? validStatus(patch.lastStatus) : d.lastStatus,
    checkedAt: now,
  });
}
/** Desk totals count real parcels only; samples are reported separately. */
export function deskCounts(items: Delivery[]) {
  const real = items.filter((d) => !d.sample);
  return {
    inbox: real.filter((i) => i.state === "inbox" || i.state === "ready").length,
    delivered: real.filter((i) => i.state === "delivered").length,
    dead: real.filter((i) => i.state === "dead-letter").length,
    high: real.filter((i) => duplicateRisk(i).level === "high" && i.state !== "delivered").length,
    real: real.length, samples: items.length - real.length,
  };
}
