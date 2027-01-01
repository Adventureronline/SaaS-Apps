// RenewWatch core logic — pure, tested, framework-free.
export type ItemType = 'tls' | 'secret' | 'domain' | 'licence' | 'other';
export interface ChecklistStep { id: string; label: string; done: boolean }
export interface AuditEntry { at: string; action: string }
export interface WatchItem {
  id: string; type: ItemType; name: string; owner: string;
  /** ISO date (yyyy-mm-dd) the item expires / must be rotated by. */
  expiresOn: string;
  /** Renewal cycle in days used by Mark Renewed. */
  cycleDays: number;
  thresholds: number[]; // alert days-before
  notes: string; checklist: ChecklistStep[]; audit: AuditEntry[];
  source: 'manual' | 'live-probe' | 'import' | 'sample';
  createdAt: string; updatedAt: string;
  /** TLS only: ISO date the current certificate was issued (notBefore), when known. */
  issuedOn?: string;
  /** Live-data provenance: where the expiry came from (e.g. RDAP/CT-log source). */
  sourceDetail?: string;
  /** Live-data provenance: ISO instant the source was last checked. */
  checkedAt?: string;
}
export type Band = 'expired' | 'critical' | 'warning' | 'watch' | 'healthy';
export const BAND_LABEL: Record<Band, string> = {
  expired: 'Expired', critical: '0–7 days', warning: '8–30 days', watch: '31–90 days', healthy: 'Over 90 days',
};
export const TYPE_LABEL: Record<ItemType, string> = {
  tls: 'TLS certificate', secret: 'Secret / API-key rotation', domain: 'Domain', licence: 'Licence', other: 'Other',
};
export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);

/**
 * Local calendar date (yyyy-mm-dd) of an instant, in `timeZone` when given,
 * otherwise the device's local timezone. Expiry is a local-date concept:
 * an item expiring "today" where the user is must read 0 even when UTC has
 * already rolled over (or has not yet).
 */
export function localDateIso(instant = new Date(), timeZone?: string): string {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(instant);
    const get = (t: string) => parts.find(p => p.type === t)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  }
  const p = (n: number) => String(n).padStart(2, '0');
  return `${instant.getFullYear()}-${p(instant.getMonth() + 1)}-${p(instant.getDate())}`;
}
/** Whole days between two yyyy-mm-dd calendar dates (b - a). Pure date math, no timezone. */
export function daysBetweenIso(a: string, b: string): number {
  const ms = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((ms(b) - ms(a)) / 86400000);
}
/** Exact whole days from the LOCAL date of `today` until expiresOn. Negative = expired that many days ago. */
export function daysRemaining(expiresOn: string, today = new Date(), timeZone?: string): number {
  return daysBetweenIso(localDateIso(today, timeZone), expiresOn);
}
export function bandFor(days: number): Band {
  if (days < 0) return 'expired';
  if (days <= 7) return 'critical';
  if (days <= 30) return 'warning';
  if (days <= 90) return 'watch';
  return 'healthy';
}
export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  return t.toISOString().slice(0, 10);
}
/** True only for a real calendar date in yyyy-mm-dd form (rejects 2027-02-31). */
export function isValidIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
/** Mark renewed: roll forward from max(today, current expiry) by cycle, reset checklist. */
export function renewItem(item: WatchItem, today = new Date()): WatchItem {
  const todayIso = localDateIso(today);
  const base = item.expiresOn > todayIso ? item.expiresOn : todayIso;
  const next = addDays(base, item.cycleDays);
  return {
    ...item, expiresOn: next, updatedAt: today.toISOString(),
    checklist: item.checklist.map(s => ({ ...s, done: false })),
    audit: [{ at: today.toISOString(), action: `Marked renewed — expiry rolled ${item.expiresOn} → ${next} (+${item.cycleDays}d cycle)` }, ...item.audit],
  };
}
/** Gauge needle position 0..1 across a 90-day horizon (log-ish so near-term is readable). */
export function gaugePosition(days: number): number {
  if (days <= 0) return 0;
  if (days >= 90) return 1;
  // piecewise: 0-7d occupies 0-0.45, 7-30d 0.45-0.75, 30-90d 0.75-1
  if (days <= 7) return (days / 7) * 0.45;
  if (days <= 30) return 0.45 + ((days - 7) / 23) * 0.30;
  return 0.75 + ((days - 30) / 60) * 0.25;
}
/** Detect text that looks like a pasted secret value — RenewWatch stores metadata only. */
export function looksLikeSecret(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (/-----BEGIN [A-Z0-9 ]*-----/.test(t)) return 'PEM block detected';
  if (/\b(sk-[A-Za-z0-9_-]{16,}|rk_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b/.test(t)) return 'API-key / token pattern detected';
  if (/\bBearer\s+[A-Za-z0-9._-]{16,}/i.test(t) || /\b(password|passwd|pwd)\s*=\s*\S+/i.test(t)) return 'Credential pattern detected';
  const compact = t.replace(/\s+/g, '');
  if (compact.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(compact) && !/\s/.test(t)) {
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter(r => r.test(compact)).length;
    if (classes >= 2) return 'High-entropy string detected';
  }
  return null;
}
// ---- Export safety ----
export const REDACTED = '[redacted — secret-like value is never exported]';
/**
 * Make a text field safe to leave the app: a field that looks like a secret
 * value is redacted whole; unsafe link schemes (javascript:/data:/vbscript:)
 * are blocked so an export can never carry a clickable script link.
 */
export function sanitizeExportText(text: string): string {
  if (!text) return text;
  if (looksLikeSecret(text)) return REDACTED;
  return text.replace(/\b(?:javascript|data|vbscript)\s*:/gi, '[blocked unsafe link]');
}
/** Spreadsheet formula-injection guard: a cell starting = + - @ (or tab/CR) is quoted as text. */
export function csvSafeCell(v: string): string {
  const clean = sanitizeExportText(v);
  return /^[=+\-@\t\r]/.test(clean) ? "'" + clean : clean;
}
export const isSample = (i: WatchItem) => i.source === 'sample';
export const realItems = (items: WatchItem[]) => items.filter(i => !isSample(i));
/** Band totals over REAL records only — SAMPLE never inflates the user's numbers. */
export function bandCounts(items: WatchItem[], today = new Date()): Record<Band, number> {
  const c: Record<Band, number> = { expired: 0, critical: 0, warning: 0, watch: 0, healthy: 0 };
  realItems(items).forEach(i => c[bandFor(daysRemaining(i.expiresOn, today))]++);
  return c;
}
// ---- CSV ----
/**
 * CSV export of real records. SAMPLE records are excluded unless explicitly
 * requested, and then they carry source=sample so they are never unlabelled.
 */
export function toCsv(items: WatchItem[], opts: { includeSample?: boolean } = {}): string {
  const head = 'type,name,owner,expires_on,cycle_days,thresholds,notes,issued_on,source,checked_at';
  const esc = (v: string) => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const rows = items.filter(i => opts.includeSample || !isSample(i))
    .map(i => [i.type, i.name, i.owner, i.expiresOn, String(i.cycleDays), i.thresholds.join('|'), i.notes,
      i.issuedOn || '', i.source, i.checkedAt || ''].map(v => esc(csvSafeCell(v))).join(','));
  return [head, ...rows].join('\n') + '\n';
}
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(v => v.trim() !== '')) rows.push(row);
  return rows;
}
export interface ImportResult { items: WatchItem[]; errors: string[]; secretWarnings: string[] }
export function itemsFromCsv(text: string): ImportResult {
  const rows = parseCsv(text);
  const items: WatchItem[] = [], errors: string[] = [], secretWarnings: string[] = [];
  if (!rows.length) return { items, errors: ['File is empty'], secretWarnings };
  const header = rows[0].map(h => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const [ct, cn, co, ce, cc, cth, cno, ci, cs, cca] =
    ['type', 'name', 'owner', 'expires_on', 'cycle_days', 'thresholds', 'notes', 'issued_on', 'source', 'checked_at'].map(col);
  if (cn < 0 || ce < 0) return { items, errors: ['Header must include at least: name, expires_on (yyyy-mm-dd)'], secretWarnings };
  const validTypes: ItemType[] = ['tls', 'secret', 'domain', 'licence', 'other'];
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const name = (r[cn] || '').trim(), expiresOn = (r[ce] || '').trim();
    if (!name || !isValidIsoDate(expiresOn)) { errors.push(`Line ${line}: needs a name and expires_on as yyyy-mm-dd`); return; }
    const notes = cno >= 0 ? (r[cno] || '') : '';
    const owner = co >= 0 ? (r[co] || '').trim() : '';
    const secret = looksLikeSecret(name) || looksLikeSecret(notes) || looksLikeSecret(owner);
    if (secret) { secretWarnings.push(`Line ${line}: ${secret} — row skipped, secret values are never stored`); return; }
    const typeRaw = ct >= 0 ? (r[ct] || '').trim().toLowerCase() : 'other';
    items.push({
      id: uid(), type: validTypes.includes(typeRaw as ItemType) ? typeRaw as ItemType : 'other',
      name, owner, expiresOn,
      cycleDays: Math.max(1, parseInt(cc >= 0 ? r[cc] : '90') || 90),
      thresholds: (cth >= 0 ? r[cth] : '30|7|1').split('|').map(v => parseInt(v)).filter(v => v >= 0),
      notes, checklist: defaultChecklist(), audit: [{ at: new Date().toISOString(), action: 'Imported from CSV' }],
      // A row explicitly labelled sample stays sample (never counted as real);
      // anything else imported is the user's real data.
      source: cs >= 0 && (r[cs] || '').trim().toLowerCase() === 'sample' ? 'sample' : 'import',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      ...(ci >= 0 && isValidIsoDate((r[ci] || '').trim()) ? { issuedOn: (r[ci] || '').trim() } : {}),
      ...(cca >= 0 && (r[cca] || '').trim() ? { checkedAt: (r[cca] || '').trim() } : {}),
    });
  });
  return { items, errors, secretWarnings };
}
export function defaultChecklist(): ChecklistStep[] {
  return ['Confirm owner and renewal window', 'Renew / rotate in the source system', 'Deploy the new value everywhere it is used', 'Verify the live service still works', 'Record the new expiry date here']
    .map(label => ({ id: uid(), label, done: false }));
}
/**
 * Fictional SAMPLE company scenario. Every date is computed relative to
 * `today` at load time, so the demo never goes stale: it always shows one
 * expired item, two due within a week, and a realistic spread beyond that.
 * Hostnames use the reserved .example TLD — nothing here is a real company.
 */
export const SAMPLE_COMPANY = 'Harbour & Pine Foods (SAMPLE company)';
export function sampleItems(today = new Date()): WatchItem[] {
  const iso = (offset: number) => addDays(localDateIso(today), offset);
  const mk = (type: ItemType, name: string, owner: string, offset: number, cycle: number,
    thresholds: number[], notes: string, doneSteps = 0): WatchItem => ({
    id: uid(), type, name, owner, expiresOn: iso(offset), cycleDays: cycle, thresholds,
    notes: `SAMPLE — ${notes}`,
    checklist: defaultChecklist().map((s, i) => ({ ...s, done: i < doneSteps })),
    audit: [{ at: today.toISOString(), action: `SAMPLE scenario loaded for ${SAMPLE_COMPANY} (fictional data, dates relative to today)` }],
    source: 'sample', createdAt: today.toISOString(), updatedAt: today.toISOString(),
  });
  return [
    mk('tls', 'legacy.harbourpine.example certificate', 'Platform · Maya R.', -6, 90, [30, 7, 1],
      'Old warehouse portal. Certificate already lapsed — renew or retire the portal, then verify staff can still sign in.', 1),
    mk('tls', 'checkout.harbourpine.example certificate', 'Platform · Maya R.', 3, 90, [30, 14, 7, 1],
      'Customer checkout. Renew via ACME on the load balancer; a lapse here stops online orders, so renew before the weekend.', 2),
    mk('domain', 'harbourpine.example domain', 'IT Ops · Daniel K.', 6, 365, [60, 30, 7],
      'Main shop domain at the registrar. Auto-renew card was replaced last month — confirm the new card is on file before it charges.', 1),
    mk('secret', 'Payments provider API key rotation', 'Backend · Priya S.', 12, 90, [30, 7, 1],
      'Rotate the key NAME on schedule (value lives in the password manager, never here). Update checkout + refunds services, then revoke the old key.'),
    mk('licence', 'Point-of-sale licences (3 tills)', 'Store Ops · Tom W.', 24, 365, [45, 14],
      'Annual till licence renewal from the POS vendor. Renewal quote already approved; licence file goes to each till.'),
    mk('domain', 'harbourpine-wholesale.example domain', 'IT Ops · Daniel K.', 47, 365, [60, 30, 7],
      'Wholesale ordering domain. Registrar auto-renew is on; just confirm the confirmation email arrives.'),
    mk('tls', 'api.harbourpine.example certificate', 'Platform · Maya R.', 73, 90, [30, 7, 1],
      'Partner API certificate, ACME-managed. Check the renewal job ran; no manual step expected.'),
    mk('licence', 'Accounting software subscription', 'Finance · Ana L.', 118, 365, [45, 14],
      'Annual plan for invoicing and payroll exports. Finance reviews seat count before renewing.'),
    mk('secret', 'Backup encryption key rotation', 'Backend · Priya S.', 210, 365, [60, 30, 7],
      'Yearly rotation of the off-site backup key (name/date only). Keep the previous key until one full restore test passes on the new one.'),
  ];
}
/** Validate an untrusted restored-backup payload: keep only well-formed records, refuse secret-looking text. */
export function validateItems(raw: unknown): { items: WatchItem[]; rejected: number } {
  if (!Array.isArray(raw)) return { items: [], rejected: 0 };
  const validTypes: ItemType[] = ['tls', 'secret', 'domain', 'licence', 'other'];
  const items: WatchItem[] = []; let rejected = 0;
  for (const r of raw as any[]) {
    const ok = r && typeof r.name === 'string' && r.name.trim() && typeof r.expiresOn === 'string' && isValidIsoDate(r.expiresOn)
      && !looksLikeSecret(r.name) && !looksLikeSecret(String(r.notes || '')) && !looksLikeSecret(String(r.owner || ''))
      && !looksLikeSecret(String(r.sourceDetail || ''));
    if (!ok) { rejected++; continue; }
    items.push({
      id: typeof r.id === 'string' && r.id ? r.id : uid(),
      type: validTypes.includes(r.type) ? r.type : 'other',
      name: r.name.trim(), owner: String(r.owner || ''), expiresOn: r.expiresOn,
      cycleDays: Math.max(1, parseInt(r.cycleDays) || 90),
      thresholds: Array.isArray(r.thresholds) ? r.thresholds.map(Number).filter((v: number) => v >= 0) : [30, 7, 1],
      notes: String(r.notes || ''),
      checklist: Array.isArray(r.checklist) && r.checklist.length
        ? r.checklist.map((s: any) => ({ id: String(s.id || uid()), label: String(s.label || 'Step'), done: !!s.done }))
        : defaultChecklist(),
      audit: Array.isArray(r.audit) ? r.audit.map((a: any) => ({ at: String(a.at || ''), action: String(a.action || '') })) : [],
      source: ['manual', 'live-probe', 'import', 'sample'].includes(r.source) ? r.source : 'import',
      createdAt: String(r.createdAt || new Date().toISOString()), updatedAt: String(r.updatedAt || new Date().toISOString()),
      ...(typeof r.issuedOn === 'string' && isValidIsoDate(r.issuedOn) ? { issuedOn: r.issuedOn } : {}),
      ...(typeof r.sourceDetail === 'string' && r.sourceDetail ? { sourceDetail: r.sourceDetail } : {}),
      ...(typeof r.checkedAt === 'string' && r.checkedAt ? { checkedAt: r.checkedAt } : {}),
    });
  }
  return { items, rejected };
}
export function normalizeHostname(input: string): string | null {
  let h = input.trim().toLowerCase();
  h = h.replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/\.$/, '');
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(h)) return null;
  return h;
}

const TWO_LEVEL_SUFFIXES = new Set(['co.uk','org.uk','ac.uk','gov.uk','co.in','com.in','net.in','org.in','co.nz','com.au','net.au','org.au','com.br','com.sg','com.hk','co.jp','co.kr','com.mx','com.tr','co.za']);
/** Registrable domain for RDAP: api.shop.co.uk -> shop.co.uk (not co.uk). */
export function registrableDomain(hostname: string): string {
  const parts = hostname.split('.');
  if (parts.length <= 2) return hostname;
  const lastTwo = parts.slice(-2).join('.');
  return TWO_LEVEL_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

// ---- Advance pass: sample purge, dedupe, backup, calendar, readiness, probe diff ----

/**
 * First real data wins: as soon as any real (non-SAMPLE) record arrives —
 * manual add, CSV import, live-probe add/check, restore — the fictional
 * SAMPLE scenario is purged so it can never mix with the user's ledger.
 * Returns the list to store plus how many SAMPLE records were removed.
 */
export function purgeSampleOnReal(existing: WatchItem[], incoming: WatchItem[]): { items: WatchItem[]; purged: number } {
  const incomingReal = incoming.some(i => !isSample(i));
  if (!incomingReal) return { items: [...incoming, ...existing], purged: 0 };
  const kept = existing.filter(i => !isSample(i));
  return { items: [...incoming.filter(i => !isSample(i)), ...kept], purged: existing.filter(isSample).length };
}
/** Identity of a ledger record for dedupe: same type + same normalised name. */
export const itemKey = (i: Pick<WatchItem, 'type' | 'name'>) =>
  `${i.type}:${i.name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
export interface MergeResult { items: WatchItem[]; added: number; updated: number; duplicates: number; purgedSample: number }
/**
 * Merge incoming records into the ledger without duplicating: re-importing
 * the same CSV adds nothing. Same type+name with a different expiry updates
 * the stored record in place (id/checklist/audit kept); identical expiry is
 * a duplicate and is skipped. Real incoming data purges SAMPLE first.
 */
export function mergeItems(existing: WatchItem[], incoming: WatchItem[]): MergeResult {
  const purgedSample = incoming.some(i => !isSample(i)) ? existing.filter(isSample).length : 0;
  const items = existing.filter(i => !(purgedSample && isSample(i))).map(i => ({ ...i }));
  const byKey = new Map(items.map(i => [itemKey(i), i]));
  let added = 0, updated = 0, duplicates = 0;
  for (const inc of incoming) {
    if (isSample(inc) && items.some(i => !isSample(i))) { duplicates++; continue; } // sample never joins a real ledger via import
    const hit = byKey.get(itemKey(inc));
    if (!hit) { items.unshift(inc); byKey.set(itemKey(inc), inc); added++; continue; }
    if (hit.expiresOn === inc.expiresOn && (hit.issuedOn || '') === (inc.issuedOn || '')) { duplicates++; continue; }
    const oldExpiry = hit.expiresOn;
    Object.assign(hit, {
      expiresOn: inc.expiresOn, owner: inc.owner || hit.owner, cycleDays: inc.cycleDays,
      thresholds: inc.thresholds.length ? inc.thresholds : hit.thresholds,
      notes: inc.notes || hit.notes, updatedAt: inc.updatedAt,
      ...(inc.issuedOn ? { issuedOn: inc.issuedOn } : {}),
      ...(inc.checkedAt ? { checkedAt: inc.checkedAt } : {}),
      ...(inc.sourceDetail ? { sourceDetail: inc.sourceDetail } : {}),
      audit: [{ at: inc.updatedAt, action: `Updated by re-import — expiry ${oldExpiry} → ${inc.expiresOn}` }, ...hit.audit],
    });
    updated++;
  }
  return { items, added, updated, duplicates, purgedSample };
}

// ---- Backup export / restore round-trip ----
export interface BackupFile { app: 'RenewWatch'; version: 2; appVersion: string; exportedAt: string; items: WatchItem[] }
/**
 * Backup of REAL records only (SAMPLE is regenerable fiction and is never
 * backed up). Secret-like field values are redacted rather than exported,
 * even if a record somehow contains one.
 */
export function buildBackup(items: WatchItem[], now = new Date()): BackupFile {
  const clean = realItems(items).map(i => ({
    ...i,
    name: sanitizeExportText(i.name), owner: sanitizeExportText(i.owner),
    notes: sanitizeExportText(i.notes),
    ...(i.sourceDetail ? { sourceDetail: sanitizeExportText(i.sourceDetail) } : {}),
  }));
  return { app: 'RenewWatch', version: 2, appVersion: '0.3.0', exportedAt: now.toISOString(), items: clean };
}
/** Parse an untrusted backup: validate, dedupe, and purge SAMPLE if any real record is present. */
export function parseBackup(raw: unknown): { items: WatchItem[]; rejected: number } {
  const list = raw && typeof raw === 'object' ? (raw as any).items : raw;
  const { items, rejected } = validateItems(list);
  const merged = mergeItems([], items);
  return { items: merged.items, rejected: rejected + merged.duplicates };
}

// ---- .ics calendar export ----
const icsEscape = (v: string) => sanitizeExportText(v)
  .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** RFC 5545 line folding at 75 octets (approximated by chars; content is escaped ASCII-safe text). */
function icsFold(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  let rest = line;
  chunks.push(rest.slice(0, 75)); rest = rest.slice(75);
  while (rest.length > 74) { chunks.push(' ' + rest.slice(0, 74)); rest = rest.slice(74); }
  if (rest) chunks.push(' ' + rest);
  return chunks.join('\r\n');
}
/**
 * Calendar (.ics) of real expiries: one all-day event per record on its
 * expiry date, with a VALARM at each alert threshold. SAMPLE records are
 * excluded; secret-like text is redacted; unsafe links are blocked and no
 * URL property is ever emitted from user text.
 */
export function toIcs(items: WatchItem[], now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RenewWatch//Expiration Ledger//EN', 'CALSCALE:GREGORIAN'];
  for (const i of realItems(items)) {
    const uidSafe = i.id.replace(/[^A-Za-z0-9._-]/g, '') || 'item';
    lines.push('BEGIN:VEVENT',
      `UID:${uidSafe}@renewwatch.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${i.expiresOn.replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${addDays(i.expiresOn, 1).replace(/-/g, '')}`,
      `SUMMARY:${icsEscape(`${i.name} expires`)}`,
      `DESCRIPTION:${icsEscape([
        `${TYPE_LABEL[i.type]} expiry tracked in RenewWatch.`,
        i.owner ? `Owner: ${i.owner}` : '',
        `Renewal cycle: ${i.cycleDays} days.`,
        i.sourceDetail ? `Source: ${i.sourceDetail}${i.checkedAt ? ` (checked ${i.checkedAt})` : ''}` : '',
        i.notes,
      ].filter(Boolean).join('\n'))}`);
    for (const t of [...new Set(i.thresholds)].filter(t => t >= 0).sort((a, b) => b - a)) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY',
        `DESCRIPTION:${icsEscape(t === 0 ? `${i.name} expires today` : `${i.name} expires in ${t} days`)}`,
        `TRIGGER:-P${t}D`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

// ---- 100-day public TLS certificate lifetime readiness ----
/** From this date, newly issued public TLS certificates may live at most 100 days. */
export const CERT_100_DAY_FROM = '2027-03-15';
export const CERT_MAX_LIFETIME_DAYS = 100;
export type ReadinessStatus = 'ready' | 'at-risk' | 'unknown' | 'not-applicable';
export interface CertReadiness {
  status: ReadinessStatus;
  /** Current certificate lifetime in days when issuedOn is known, else null (unknown, never 0). */
  lifetimeDays: number | null;
  reasons: string[];
}
/**
 * Will this TLS record still work when public certificates cap at 100 days
 * (from 2027-03-15)? At-risk: renewal cycle longer than 100 days (the next
 * certificate will expire before the cycle says to renew), or the current
 * certificate itself lives longer than 100 days (its replacement cannot).
 * Unknown: cycle fits but no issued date is recorded, so lifetime cannot be
 * verified — unknown is reported as unknown, never as ready/pass.
 */
export function certReadiness(item: WatchItem): CertReadiness {
  if (item.type !== 'tls') return { status: 'not-applicable', lifetimeDays: null, reasons: ['Only TLS certificates are affected by the 100-day cap.'] };
  const lifetimeDays = item.issuedOn && isValidIsoDate(item.issuedOn)
    ? daysBetweenIso(item.issuedOn, item.expiresOn) : null;
  const reasons: string[] = [];
  if (item.cycleDays > CERT_MAX_LIFETIME_DAYS)
    reasons.push(`Renewal cycle is ${item.cycleDays} days, but certificates issued from ${CERT_100_DAY_FROM} live at most ${CERT_MAX_LIFETIME_DAYS} days — the next certificate would expire ${item.cycleDays - CERT_MAX_LIFETIME_DAYS} days before this cycle says to renew. Shorten the cycle to ${CERT_MAX_LIFETIME_DAYS} days or less, ideally with automated (ACME) renewal.`);
  if (lifetimeDays !== null && lifetimeDays > CERT_MAX_LIFETIME_DAYS)
    reasons.push(`Current certificate lifetime is ${lifetimeDays} days (${item.issuedOn} → ${item.expiresOn}). A replacement issued from ${CERT_100_DAY_FROM} cannot live that long, so plan on renewing at least every ${CERT_MAX_LIFETIME_DAYS} days.`);
  if (reasons.length) return { status: 'at-risk', lifetimeDays, reasons };
  if (lifetimeDays === null)
    return { status: 'unknown', lifetimeDays, reasons: [`Renewal cycle (${item.cycleDays} days) fits the ${CERT_MAX_LIFETIME_DAYS}-day cap, but no issued date is recorded, so the current certificate lifetime is unknown. Run a live probe or add the issued date to verify.`] };
  return { status: 'ready', lifetimeDays, reasons: [`Cycle ${item.cycleDays} days and current lifetime ${lifetimeDays} days both fit the ${CERT_MAX_LIFETIME_DAYS}-day cap from ${CERT_100_DAY_FROM}.`] };
}
/** Readiness totals over REAL TLS records only. */
export function readinessCounts(items: WatchItem[]): Record<'ready' | 'at-risk' | 'unknown', number> {
  const c = { ready: 0, 'at-risk': 0, unknown: 0 } as Record<'ready' | 'at-risk' | 'unknown', number>;
  realItems(items).filter(i => i.type === 'tls').forEach(i => { const s = certReadiness(i).status; if (s !== 'not-applicable') c[s]++; });
  return c;
}

// ---- Probe-all / re-probe diff ----
/** Structural view of a live-probe result (live.ts ProbeResult satisfies this). */
export interface ProbeLike {
  hostname: string; checkedAt: string;
  domain?: { expiresOn: string; source: string }; domainError?: string;
  certificate?: { expiresOn: string; notBefore: string; source: string }; certificateError?: string;
}
export type DiffKind = 'changed' | 'unchanged' | 'unknown' | 'new';
export interface FieldDiff { kind: DiffKind; storedOn: string | null; probedOn: string | null; deltaDays: number | null; detail: string }
export interface ProbeDiff { hostname: string; checkedAt: string; certificate: FieldDiff; domain: FieldDiff }
function fieldDiff(storedOn: string | null, probedOn: string | undefined, error: string | undefined, label: string): FieldDiff {
  // A failed/absent live fetch is UNKNOWN — never unchanged, never 0 days, never a pass.
  if (!probedOn) return { kind: 'unknown', storedOn, probedOn: null, deltaDays: null, detail: error || `${label} expiry unknown — live check returned no date; stored date kept.` };
  if (!storedOn) return { kind: 'new', storedOn: null, probedOn, deltaDays: null, detail: `${label} expiry found: ${probedOn} (not in ledger yet).` };
  const deltaDays = daysBetweenIso(storedOn, probedOn);
  return deltaDays === 0
    ? { kind: 'unchanged', storedOn, probedOn, deltaDays: 0, detail: `${label} expiry unchanged at ${probedOn}.` }
    : { kind: 'changed', storedOn, probedOn, deltaDays, detail: `${label} expiry moved ${storedOn} → ${probedOn} (${deltaDays > 0 ? '+' : ''}${deltaDays}d).` };
}
/** Diff one probe result against the stored cert/domain records for that host (or a previous probe). */
export function diffProbe(result: ProbeLike, storedCertOn: string | null, storedDomainOn: string | null): ProbeDiff {
  return {
    hostname: result.hostname, checkedAt: result.checkedAt,
    certificate: fieldDiff(storedCertOn, result.certificate?.expiresOn, result.certificateError, 'Certificate'),
    domain: fieldDiff(storedDomainOn, result.domain?.expiresOn, result.domainError, 'Domain'),
  };
}
/** Hostname embedded in a record name/notes, e.g. "api.example.com certificate" -> api.example.com. */
export function hostnameFromItem(item: WatchItem): string | null {
  if (item.type !== 'tls' && item.type !== 'domain') return null;
  const m = `${item.name} ${item.notes}`.toLowerCase().match(/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+/);
  return m ? normalizeHostname(m[0]) : null;
}
/** Unique real hostnames worth probing, from stored TLS/domain records (SAMPLE excluded). */
export function probeTargets(items: WatchItem[]): string[] {
  return [...new Set(realItems(items).map(hostnameFromItem).filter((h): h is string => !!h))].sort();
}
/**
 * Apply probe results to matching stored records. Only known, changed dates
 * update a record (with provenance + audit); unknown results never overwrite
 * a stored date. Returns the new list and how many records changed.
 */
export function applyProbeResults(items: WatchItem[], results: ProbeLike[]): { items: WatchItem[]; changed: number } {
  let changed = 0;
  const next = items.map(item => {
    const host = hostnameFromItem(item);
    if (!host || isSample(item)) return item;
    const r = results.find(x => x.hostname === host);
    if (!r) return item;
    const src = item.type === 'tls' ? r.certificate : r.domain;
    if (!src) return item; // unknown: keep stored date untouched
    const issuedOn = item.type === 'tls' && r.certificate?.notBefore ? r.certificate.notBefore : item.issuedOn;
    if (src.expiresOn === item.expiresOn && issuedOn === item.issuedOn && item.checkedAt === r.checkedAt) return item;
    if (src.expiresOn !== item.expiresOn) changed++; // provenance-only refresh is not a date change
    return {
      ...item, expiresOn: src.expiresOn, source: 'live-probe' as const,
      sourceDetail: src.source, checkedAt: r.checkedAt, updatedAt: r.checkedAt,
      ...(issuedOn ? { issuedOn } : {}),
      audit: [{ at: r.checkedAt, action: `Re-probe (${src.source}, checked ${r.checkedAt.slice(0, 10)}): expiry ${item.expiresOn} → ${src.expiresOn}` }, ...item.audit],
    };
  });
  return { items: next, changed };
}
