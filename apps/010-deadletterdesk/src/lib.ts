export type State = "inbox" | "ready" | "delivered" | "dead-letter" | "discarded";
export interface Attempt { at: string; status: number | null; latencyMs: number | null; note: string; }
export interface Delivery {
  id: string; source: string; eventType: string; targetUrl: string; payload: string;
  headers: Record<string, string>; lastStatus: number | null; lastError: string;
  state: State; attempts: Attempt[]; createdAt: string; sample?: boolean;
}
export const uid = () => Math.random().toString(36).slice(2, 10);
export const nowIso = () => new Date().toISOString();

export function classify(d: Pick<Delivery, "lastStatus" | "lastError">): { kind: "retryable" | "permanent" | "unknown"; why: string } {
  const e = (d.lastError || "").toLowerCase();
  if (d.lastStatus === 429) return { kind: "retryable", why: "429 rate-limited — receiver answered and asked you to slow down. Safe to retry after a pause." };
  if (d.lastStatus !== null && d.lastStatus >= 500) return { kind: "retryable", why: `${d.lastStatus} server error — receiver answered and refused. Replay may succeed once it recovers.` };
  if (d.lastStatus !== null && d.lastStatus >= 400) return { kind: "permanent", why: `${d.lastStatus} client error — replaying unchanged will almost certainly fail identically. Fix payload/auth/URL first.` };
  if (d.lastStatus !== null && d.lastStatus >= 200 && d.lastStatus < 300) return { kind: "permanent", why: `${d.lastStatus} success — this already landed. Do not replay.` };
  if (/timeout|timed out|abort/.test(e)) return { kind: "unknown", why: "Timeout — receiver may have processed it and answered too slowly. Never relabel this 'failed'." };
  if (/network|dns|fetch|connection|econn/.test(e)) return { kind: "retryable", why: "Network error before an answer — likely never arrived, but not proven." };
  return { kind: "unknown", why: "No status and no clear error — outcome unknown. Treat as possibly delivered." };
}

export function duplicateRisk(d: Delivery): { level: "low" | "elevated" | "high"; why: string; idempotencyKey: string | null } {
  const key = findIdempotencyKey(d);
  const c = classify(d);
  if (d.state === "delivered" || (d.lastStatus !== null && d.lastStatus >= 200 && d.lastStatus < 300))
    return { level: "high", why: "Already delivered — replay is a duplicate by definition.", idempotencyKey: key };
  if (c.kind === "unknown")
    return { level: key ? "elevated" : "high", why: key ? `Outcome unknown, but idempotency key ${key} is present — a correct receiver dedupes on it.` : "Outcome unknown and no idempotency key found — receiver may already have processed this. Replay can double-charge/double-ship.", idempotencyKey: key };
  if (c.kind === "permanent") return { level: "low", why: "Receiver refused it; duplicate risk low, but replay unchanged will fail again.", idempotencyKey: key };
  return { level: "low", why: "Receiver answered and refused (or never got it) — replay duplicate risk is low.", idempotencyKey: key };
}

export function findIdempotencyKey(d: Pick<Delivery, "headers" | "payload">): string | null {
  for (const [k, v] of Object.entries(d.headers)) if (/idempotency/i.test(k) && v) return v;
  try {
    const o = JSON.parse(d.payload);
    for (const k of ["idempotency_key", "idempotencyKey", "event_id", "id"]) if (typeof o?.[k] === "string" && o[k]) return o[k];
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
  const expected = "sha256=" + (await hmacHex(secret, payload));
  return timingSafeEq(expected, signatureHeader.trim());
}
export async function verifyStripe(payload: string, signatureHeader: string, secret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): Promise<{ ok: boolean; why: string }> {
  const parts = Object.fromEntries(signatureHeader.split(",").map((p) => p.trim().split("=") as [string, string]));
  const t = Number(parts.t); if (!t || !parts.v1) return { ok: false, why: "Header missing t= or v1=." };
  if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, why: `Timestamp outside ${toleranceSec}s window — possible replay attack or clock skew.` };
  const expected = await hmacHex(secret, `${t}.${payload}`);
  return timingSafeEq(expected, parts.v1) ? { ok: true, why: "Signature valid and timestamp fresh." } : { ok: false, why: "Signature does not match payload + secret." };
}

export function guardTarget(url: string): string | null {
  let u: URL; try { u = new URL(url); } catch { return "Not a valid URL."; }
  if (!/^https?:$/.test(u.protocol)) return "Only http/https targets.";
  if (u.username || u.password) return "Credentials in URL are refused.";
  const h = u.hostname.toLowerCase();
  if (h === "169.254.169.254" || h.startsWith("169.254.") || h.startsWith("fe80:") || h === "metadata.google.internal")
    return "Link-local / cloud-metadata targets are blocked.";
  return null;
}
export const isLocalTarget = (url: string) => { try { const h = new URL(url).hostname; return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h); } catch { return false; } };

export function parseImport(text: string): { rows: Partial<Delivery>[]; error?: string } {
  const t = text.trim(); if (!t) return { rows: [], error: "Nothing to import." };
  try {
    const o = JSON.parse(t);
    const arr = Array.isArray(o) ? o : [o];
    return { rows: arr.map((r: any) => ({
      source: String(r.source ?? r.provider ?? "import"), eventType: String(r.eventType ?? r.type ?? r.event ?? "webhook"),
      targetUrl: String(r.targetUrl ?? r.url ?? r.destination ?? ""), payload: typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload ?? r.body ?? r),
      headers: (r.headers && typeof r.headers === "object") ? r.headers : {},
      lastStatus: typeof r.lastStatus === "number" ? r.lastStatus : (typeof r.status === "number" ? r.status : null),
      lastError: String(r.lastError ?? r.error ?? ""),
    })) };
  } catch { /* fall to CSV */ }
  const lines = t.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { rows: [], error: "Not JSON and not CSV with a header row." };
  const head = splitCsv(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (names: string[]) => head.findIndex((h) => names.includes(h));
  const rows = lines.slice(1).map((line) => {
    const c = splitCsv(line); const get = (names: string[]) => { const i = idx(names); return i >= 0 ? c[i] ?? "" : ""; };
    const st = get(["laststatus", "status", "statuscode"]);
    return { source: get(["source", "provider"]) || "csv", eventType: get(["eventtype", "type", "event"]) || "webhook",
      targetUrl: get(["targeturl", "url", "destination"]), payload: get(["payload", "body"]) || "{}",
      headers: {}, lastStatus: st ? Number(st) : null, lastError: get(["lasterror", "error"]) };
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
export const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
export function toCsv(rows: Delivery[]): string {
  const head = "id,source,eventType,targetUrl,state,classification,duplicateRisk,lastStatus,attempts,createdAt";
  return [head, ...rows.map((d) => [d.id, d.source, d.eventType, d.targetUrl, d.state, classify(d).kind, duplicateRisk(d).level, d.lastStatus ?? "", d.attempts.length, d.createdAt].map(csvCell).join(","))].join("\n");
}
export const backoffSec = (attempt: number) => Math.min(3600, 30 * 2 ** Math.max(0, attempt - 1));

export function samples(): Delivery[] {
  const mk = (p: Partial<Delivery>): Delivery => ({ id: uid(), source: "Stripe", eventType: "payment_intent.succeeded", targetUrl: "https://httpbin.org/post", payload: JSON.stringify({ id: "evt_sample_1", type: "payment_intent.succeeded", amount: 4999 }), headers: { "Content-Type": "application/json" }, lastStatus: 503, lastError: "", state: "inbox", attempts: [{ at: nowIso(), status: 503, latencyMs: 812, note: "SAMPLE original failure" }], createdAt: nowIso(), sample: true, ...p });
  return [
    mk({}),
    mk({ source: "GitHub", eventType: "push", lastStatus: null, lastError: "timeout after 10s", payload: JSON.stringify({ ref: "refs/heads/main", after: "abc123" }), attempts: [{ at: nowIso(), status: null, latencyMs: 10000, note: "SAMPLE timeout — outcome unknown" }] }),
    mk({ source: "Shopify", eventType: "orders/create", lastStatus: 422, payload: JSON.stringify({ id: 12345, total_price: "10.00" }), attempts: [{ at: nowIso(), status: 422, latencyMs: 240, note: "SAMPLE permanent refusal" }] }),
  ];
}
