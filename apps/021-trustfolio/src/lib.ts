export const VERSION = '0.2.0';
export type ItemKind = 'control' | 'certification' | 'subprocessor' | 'policy';
export interface TrustItem {
  id: string; kind: ItemKind; title: string; detail: string; owner: string;
  status: 'published' | 'draft' | 'expired'; evidenceUrl: string; expires: string; region: string;
  sample?: boolean; source?: string;
}
export interface LiveStatus {
  name: string; indicator: string; description: string;
  source: string; checkedAt: string;
}
export const PRESETS = [
  { name: 'GitHub', url: 'https://www.githubstatus.com/api/v2/status.json' },
  { name: 'Cloudflare', url: 'https://www.cloudflarestatus.com/api/v2/status.json' },
  { name: 'OpenAI', url: 'https://status.openai.com/api/v2/status.json' },
  { name: 'Vercel', url: 'https://www.vercel-status.com/api/v2/status.json' },
  { name: 'Discord', url: 'https://discordstatus.com/api/v2/status.json' },
  { name: 'Atlassian', url: 'https://status.atlassian.com/api/v2/status.json' },
];
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Only http/https URLs may ever become an href. javascript:/data:/vbscript:/file: etc. -> null. */
export function safeHref(url: string): string | null {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  // Reject control chars / whitespace tricks ("java\tscript:") before parsing.
  if (/[\u0000-\u0020\u007f]/.test(raw)) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  if (u.username || u.password) return null; // no embedded credentials in evidence links
  return u.href;
}
export const isSafeHref = (url: string) => safeHref(url) !== null;

/** Strict YYYY-MM-DD real calendar date. '' and garbage are NOT valid. */
export function isValidDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? '').trim());
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
export type ExpiryState = 'unknown' | 'invalid' | 'expired' | 'expiring' | 'valid';
export function expiryState(i: Pick<TrustItem, 'expires'>, now = new Date()): ExpiryState {
  const e = String(i.expires ?? '').trim();
  if (!e) return 'unknown';
  if (!isValidDate(e)) return 'invalid';
  const d = daysUntil(e, now)!;
  if (d < 0) return 'expired';
  if (d <= 30) return 'expiring';
  return 'valid';
}
export function daysUntil(date: string, now = new Date()): number | null {
  if (!isValidDate(date)) return null;
  const d = new Date(date.trim() + 'T00:00:00Z');
  const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return Math.round((+d - +t) / 86400000);
}

/** Reasons an item may NOT be published. Empty array = publishable. Mirrors server gate. */
export function publishBlockers(i: TrustItem, now = new Date()): string[] {
  const out: string[] = [];
  if (i.sample) out.push('SAMPLE item — replace it with your real data before publishing');
  if (!i.title?.trim()) out.push('title is missing');
  if (!String(i.evidenceUrl ?? '').trim()) out.push('no evidence link — add an http/https evidence URL');
  else if (!safeHref(i.evidenceUrl)) out.push('evidence link is not a safe http/https URL (javascript:/data:/other schemes are blocked)');
  const ex = expiryState(i, now);
  if (ex === 'unknown') out.push('expiry date unknown — set a valid expiry/review date before publishing');
  else if (ex === 'invalid') out.push(`expiry date "${i.expires}" is invalid — fix it to a real YYYY-MM-DD date`);
  else if (ex === 'expired') out.push(`expired ${-(daysUntil(i.expires, now) ?? 0)}d ago — renew before publishing`);
  return out;
}
export const canPublish = (i: TrustItem, now = new Date()) => publishBlockers(i, now).length === 0;
/** Published AND passes the gate AND not sample: the only items exports/totals may count. */
export const isPublishable = (i: TrustItem, now = new Date()) =>
  !i.sample && i.status === 'published' && canPublish(i, now);

export function effectiveStatus(i: TrustItem, now = new Date()): string {
  const ex = expiryState(i, now);
  if (ex === 'expired') return 'expired';
  if (ex === 'invalid') return 'unknown-expiry';
  if (i.status === 'published' && !canPublish(i, now)) return 'blocked';
  return i.status;
}

export const realItems = (items: TrustItem[]) => items.filter(i => !i.sample);
export const sampleCount = (items: TrustItem[]) => items.filter(i => i.sample).length;

export interface Finding { level: 'high' | 'medium' | 'low'; text: string; }
export function findings(items: TrustItem[], now = new Date()): Finding[] {
  const real = realItems(items);
  const out: Finding[] = [];
  for (const i of real) {
    const ex = expiryState(i, now); const d = daysUntil(i.expires, now);
    if (ex === 'expired') out.push({ level: 'high', text: `${i.title} expired ${-(d ?? 0)}d ago — renew or remove before publishing` });
    else if (ex === 'invalid') out.push({ level: 'high', text: `${i.title} has an invalid expiry date "${i.expires}" — fix it; it cannot publish as-is` });
    else if (ex === 'unknown') out.push({ level: 'high', text: `${i.title} has no expiry/review date (unknown) — set one; unknown never counts as valid` });
    else if (ex === 'expiring') out.push({ level: 'medium', text: `${i.title} expires in ${d}d` });
    if (i.status === 'published' && !String(i.evidenceUrl ?? '').trim())
      out.push({ level: 'high', text: `${i.title} is published with no evidence link — blocked from export` });
    else if (i.evidenceUrl && !safeHref(i.evidenceUrl))
      out.push({ level: 'high', text: `${i.title} evidence link is not http/https — blocked, rendered as plain text` });
    if (i.status === 'published' && !i.owner) out.push({ level: 'medium', text: `${i.title} has no owner` });
    if (i.status === 'draft') out.push({ level: 'low', text: `${i.title} is draft — excluded from export` });
  }
  const kinds: ItemKind[] = ['control', 'certification', 'subprocessor', 'policy'];
  for (const k of kinds) if (real.length && !real.some(i => i.kind === k && isPublishable(i, now)))
    out.push({ level: 'medium', text: `No publishable ${k} — that section will be empty` });
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
/** null = unknown (no real items yet) — never a fake 0%. Sample never counts. */
export function readiness(items: TrustItem[], now = new Date()): number | null {
  const real = realItems(items);
  if (!real.length) return null;
  const good = real.filter(i => isPublishable(i, now) && i.owner).length;
  return Math.round((good / real.length) * 100);
}

export function parseStatus(payload: unknown): { indicator: string; description: string } {
  const p = payload as any; const s = p?.status;
  const ind = typeof s?.indicator === 'string' ? s.indicator.toLowerCase() : 'unknown';
  const known = ['none', 'minor', 'major', 'critical', 'maintenance'];
  const indicator = known.includes(ind) ? ind : 'unknown';
  return { indicator, description: String(s?.description || (indicator === 'none' ? 'All Systems Operational' : 'No description')) };
}
/** Validate a user Statuspage URL (https only) and derive its /api/v2/status.json. Null = reject. */
export function deriveStatusUrl(input: string): string | null {
  const raw = String(input ?? '').trim();
  if (!raw || /[\u0000-\u0020\u007f]/.test(raw)) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
  if (u.pathname.replace(/\/+$/, '').endsWith('/api/v2/status.json')) return u.origin + '/api/v2/status.json';
  return u.origin + '/api/v2/status.json';
}
export async function fetchStatus(
  name: string, url: string,
  fetchFn: typeof fetch = fetch, now = new Date(),
): Promise<LiveStatus> {
  const checkedAt = now.toISOString();
  try {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const s = parseStatus(await r.json());
    return { name, ...s, source: url, checkedAt };
  } catch {
    return { name, indicator: 'unknown', description: 'Check failed — unknown, never shown as operational', source: url, checkedAt };
  }
}

function statusRowsHtml(statuses: LiveStatus[] | Record<string, LiveStatus | string>): string {
  const list: LiveStatus[] = Array.isArray(statuses)
    ? statuses
    : Object.entries(statuses).map(([name, s]) =>
        typeof s === 'string'
          ? { name, indicator: '', description: s, source: '', checkedAt: '' }
          : { ...s, name: s.name || name });
  if (!list.length) return '';
  const rows = list.map(s => {
    const src = safeHref(s.source);
    const prov = `${src ? ` · source <a href="${esc(src)}">${esc(src)}</a>` : ' · source unknown'}` +
      ` · checked ${s.checkedAt ? esc(s.checkedAt) : 'unknown (not recorded)'}`;
    const label = s.indicator ? `${esc(s.indicator)} — ${esc(s.description)}` : esc(s.description);
    return `<li><strong>${esc(s.name)}</strong>: ${label}<span class="meta">${prov}</span></li>`;
  }).join('');
  return `<section><h2>Live service status</h2><ul>${rows}</ul></section>`;
}

export function exportHtml(
  company: string, items: TrustItem[],
  statuses: LiveStatus[] | Record<string, LiveStatus | string> = {}, now = new Date(),
): string {
  const pub = items.filter(i => isPublishable(i, now));
  const section = (kind: ItemKind, title: string) => {
    const rows = pub.filter(i => i.kind === kind);
    if (!rows.length) return '';
    return `<section><h2>${title}</h2>${rows.map(i => {
      const href = safeHref(i.evidenceUrl);
      const evidence = href
        ? `<a href="${esc(href)}" rel="noopener noreferrer">Evidence</a>`
        : (i.evidenceUrl ? `Evidence link blocked (not http/https): ${esc(i.evidenceUrl)}` : '');
      return `<article><h3>${esc(i.title)}</h3><p>${esc(i.detail)}</p><p class="meta">${i.region ? esc(i.region) + ' · ' : ''}Valid to ${esc(i.expires)} · ${evidence}</p></article>`;
    }).join('')}</section>`;
  };
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(company)} Trust Center</title><style>body{font-family:Georgia,serif;max-width:860px;margin:40px auto;padding:0 20px;color:#173a3a;background:#fbf7ee}h1{color:#0f4c4c}article{background:#fff;border:1px solid #d8cfae;border-radius:12px;padding:16px;margin:12px 0}.meta{color:#6b6250;font-size:14px}a{color:#0f6b6b}</style></head><body><h1>${esc(company)} Trust Center</h1><p>Security, compliance and subprocessor transparency. Generated ${now.toISOString()} with TrustFolio v${VERSION}. Only published items with safe evidence links and a valid, unexpired date are shown; sample and blocked items are excluded.</p>${statusRowsHtml(statuses)}${section('certification', 'Certifications')}${section('control', 'Security controls')}${section('policy', 'Policies')}${section('subprocessor', 'Subprocessors')}<footer><p>Questions: contact the security team. Evidence available under NDA where linked.</p></footer></body></html>`;
}

export function csvCell(s: string): string {
  const v = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return '"' + v.replace(/"/g, '""') + '"';
}
export function itemsCsv(items: TrustItem[]): string {
  const real = realItems(items); // sample never exported
  return ['kind,title,detail,owner,status,evidence,expires,region,source',
    ...real.map(i => [i.kind, i.title, i.detail, i.owner, i.status, i.evidenceUrl, i.expires, i.region, i.source ?? ''].map(csvCell).join(','))].join('\n');
}

/* ---------- backup / import / dedupe ---------- */
const SECRET_KEYS = /key|token|secret|password|credential|auth/i;
/** Explicit-field backup: sample excluded, no key-like field can ever ride along. */
export function makeBackup(company: string, items: TrustItem[], statusUrls: string[] = [], now = new Date()) {
  return {
    app: 'trustfolio', version: VERSION, exportedAt: now.toISOString(), company,
    statusUrls: statusUrls.map(u => deriveStatusUrl(u)).filter(Boolean) as string[],
    items: realItems(items).map(i => ({
      id: i.id, kind: i.kind, title: i.title, detail: i.detail, owner: i.owner,
      status: i.status, evidenceUrl: i.evidenceUrl, expires: i.expires, region: i.region,
      source: i.source ?? 'manual',
    })),
  };
}
export const serializeBackup = (company: string, items: TrustItem[], statusUrls: string[] = [], now = new Date()) =>
  JSON.stringify(makeBackup(company, items, statusUrls, now), null, 2);

const KINDS: ItemKind[] = ['control', 'certification', 'subprocessor', 'policy'];
export function sanitizeItem(raw: any, source: string, now = new Date()): { item: TrustItem | null; notes: string[] } {
  const notes: string[] = [];
  if (!raw || typeof raw !== 'object') return { item: null, notes: ['skipped a non-object row'] };
  for (const k of Object.keys(raw)) if (SECRET_KEYS.test(k)) notes.push(`dropped secret-like field "${k}" (keys are never imported/exported)`);
  const title = String(raw.title ?? '').trim();
  if (!title) return { item: null, notes: [...notes, 'skipped a row with no title'] };
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'control';
  if (!KINDS.includes(raw.kind)) notes.push(`"${title}": unknown kind "${raw.kind}" treated as control`);
  const sample = raw.sample === true || /\(SAMPLE\)\s*$/i.test(title);
  const item: TrustItem = {
    id: String(raw.id || uid()), kind, title,
    detail: String(raw.detail ?? ''), owner: String(raw.owner ?? ''),
    status: raw.status === 'published' ? 'published' : 'draft',
    evidenceUrl: String(raw.evidenceUrl ?? raw.evidence_url ?? raw.evidence ?? '').trim(),
    expires: String(raw.expires ?? '').trim(), region: String(raw.region ?? ''),
    sample: sample || undefined,
    source: String(raw.source ?? source),
  };
  if (item.status === 'published' && !canPublish(item, now)) {
    item.status = 'draft';
    notes.push(`"${title}" imported as draft — publish blocked: ${publishBlockers(item, now).join('; ')}`);
  }
  return { item, notes };
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let n = 0; n < src.length; n++) {
    const c = src[n];
    if (quoted) {
      if (c === '"') { if (src[n + 1] === '"') { cell += '"'; n++; } else quoted = false; }
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[n + 1] === '\n') n++;
      row.push(cell); cell = '';
      if (row.some(x => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, idx) => {
    let v = (r[idx] ?? '').trim();
    if (/^'[=+\-@]/.test(v)) v = v.slice(1); // undo our formula guard
    return [h, v];
  })));
}

export interface ImportResult { company?: string; items: TrustItem[]; statusUrls: string[]; notes: string[]; }
export function parseImport(text: string, filename = '', now = new Date()): ImportResult {
  const notes: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return { items: [], statusUrls: [], notes: ['file is empty'] };
  const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[') || /\.json$/i.test(filename);
  if (looksJson) {
    let data: any;
    try { data = JSON.parse(trimmed); } catch { return { items: [], statusUrls: [], notes: ['JSON parse failed — nothing imported'] }; }
    const arr = Array.isArray(data) ? data : data?.items;
    if (!Array.isArray(arr)) return { items: [], statusUrls: [], notes: ['JSON has no items array — nothing imported'] };
    const items: TrustItem[] = [];
    for (const raw of arr) { const { item, notes: n } = sanitizeItem(raw, 'json-import', now); notes.push(...n); if (item) items.push(item); }
    const statusUrls = (Array.isArray(data?.statusUrls) ? data.statusUrls : [])
      .map((u: any) => deriveStatusUrl(String(u))).filter(Boolean) as string[];
    return { company: typeof data?.company === 'string' ? data.company : undefined, items, statusUrls, notes };
  }
  const rows = parseCsv(trimmed);
  if (!rows.length) return { items: [], statusUrls: [], notes: ['CSV has no data rows — nothing imported'] };
  const items: TrustItem[] = [];
  for (const r of rows) {
    const { item, notes: n } = sanitizeItem({
      kind: r.kind, title: r.title, detail: r.detail, owner: r.owner, status: r.status,
      evidenceUrl: r.evidenceurl ?? r.evidence_url ?? r.evidence, expires: r.expires,
      region: r.region, source: r.source || 'csv-import',
      sample: /^(true|yes|1)$/i.test(r.sample ?? ''),
    }, 'csv-import', now);
    notes.push(...n); if (item) items.push(item);
  }
  return { items, statusUrls: [], notes };
}

export const dedupeKey = (i: TrustItem) =>
  [i.kind, i.title.trim().toLowerCase().replace(/\s+/g, ' '), i.evidenceUrl.trim().toLowerCase(), i.expires.trim()].join('|');

/** Merge incoming into existing: first real data auto-clears SAMPLE; duplicates skipped. */
export function mergeImport(existing: TrustItem[], incoming: TrustItem[]):
  { items: TrustItem[]; added: number; skipped: number; clearedSample: number } {
  const incomingReal = incoming.filter(i => !i.sample);
  let base = existing; let clearedSample = 0;
  if (incomingReal.length && existing.some(i => i.sample)) {
    clearedSample = sampleCount(existing);
    base = realItems(existing);
  }
  const seen = new Set(base.map(dedupeKey));
  const addedItems: TrustItem[] = []; let skipped = 0;
  for (const i of incoming) {
    const k = dedupeKey(i);
    if (seen.has(k)) { skipped++; continue; }
    seen.add(k); addedItems.push(i);
  }
  return { items: [...addedItems, ...base], added: addedItems.length, skipped, clearedSample };
}
/** Adding one real item by hand also auto-clears SAMPLE. */
export function addRealItem(existing: TrustItem[], item: TrustItem):
  { items: TrustItem[]; clearedSample: number } {
  const clearedSample = item.sample ? 0 : sampleCount(existing);
  const base = item.sample ? existing : realItems(existing);
  return { items: [item, ...base], clearedSample };
}
export const clearSample = (items: TrustItem[]) => realItems(items);

const OLD_SAMPLE_TITLES = new Set([
  'Encryption in transit & at rest', 'MFA enforced for staff', 'Incident response policy',
]);
/** Migrate persisted v0.1 state: every sample item gets sample:true + a SAMPLE label. */
export function normalizeLoaded(raw: any): { company: string; items: TrustItem[]; statusUrls: string[] } {
  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const looksSeeded = /\(SAMPLE\)/i.test(String(raw?.company ?? '')) ||
    rawItems.some((r: any) => /\(SAMPLE\)\s*$/i.test(String(r?.title ?? '')));
  const items: TrustItem[] = rawItems.map((r: any) => {
    const { item } = sanitizeItem(r, r?.source ?? 'saved');
    const it = item ?? { id: uid(), kind: 'control' as ItemKind, title: String(r?.title ?? 'Untitled'), detail: '', owner: '', status: 'draft' as const, evidenceUrl: '', expires: '', region: '' };
    if (looksSeeded && OLD_SAMPLE_TITLES.has(it.title.replace(/\s*\(SAMPLE\)\s*$/i, '')) && !r?.source) it.sample = true;
    if (it.sample && !/\(SAMPLE\)\s*$/i.test(it.title)) it.title += ' (SAMPLE)';
    // Keep a seeded sample's published look for preview; it is excluded from totals/exports regardless.
    if (it.sample && r?.status === 'published') it.status = 'published';
    return it;
  });
  return {
    company: typeof raw?.company === 'string' ? raw.company : '',
    items,
    statusUrls: (Array.isArray(raw?.statusUrls) ? raw.statusUrls : [])
      .map((u: any) => deriveStatusUrl(String(u))).filter(Boolean) as string[],
  };
}

const rel = (days: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
export function sampleItems(): TrustItem[] {
  const s = (i: Omit<TrustItem, 'id' | 'sample' | 'source'>): TrustItem =>
    ({ ...i, id: uid(), sample: true, source: 'sample', title: /\(SAMPLE\)$/.test(i.title) ? i.title : `${i.title} (SAMPLE)` });
  return [
    s({ kind: 'certification', title: 'SOC 2 Type II', detail: 'Observation window completed; report available under NDA.', owner: 'Security', status: 'published', evidenceUrl: 'https://example.com/soc2', expires: rel(210), region: 'Global' }),
    s({ kind: 'certification', title: 'ISO 27001', detail: 'Certificate scope: SaaS platform and support operations.', owner: 'Compliance', status: 'published', evidenceUrl: 'https://example.com/iso', expires: rel(24), region: 'Global' }),
    s({ kind: 'control', title: 'Encryption in transit & at rest', detail: 'TLS 1.2+ everywhere; AES-256 at rest with managed keys rotated annually.', owner: 'Platform', status: 'published', evidenceUrl: 'https://example.com/encryption', expires: rel(300), region: '' }),
    s({ kind: 'control', title: 'MFA enforced for staff', detail: 'Hardware-key or authenticator MFA required for production access.', owner: 'IT', status: 'published', evidenceUrl: 'https://example.com/mfa', expires: rel(300), region: '' }),
    s({ kind: 'policy', title: 'Incident response policy', detail: 'Severity levels, 72h customer notification commitment, postmortems.', owner: 'Security', status: 'published', evidenceUrl: 'https://example.com/ir', expires: rel(150), region: '' }),
    s({ kind: 'subprocessor', title: 'Cloud hosting provider', detail: 'Compute and storage for the production platform.', owner: 'Platform', status: 'published', evidenceUrl: 'https://example.com/dpa', expires: rel(365), region: 'EU / US' }),
    s({ kind: 'subprocessor', title: 'Email delivery', detail: 'Transactional email only; no marketing use of customer data.', owner: 'Product', status: 'draft', evidenceUrl: '', expires: rel(365), region: 'US' }),
    s({ kind: 'certification', title: 'Old penetration test', detail: 'Annual third-party pentest summary.', owner: 'Security', status: 'published', evidenceUrl: 'https://example.com/pentest', expires: rel(-12), region: 'Global' }),
  ];
}
