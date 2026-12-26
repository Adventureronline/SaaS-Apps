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
}
export type Band = 'expired' | 'critical' | 'warning' | 'watch' | 'healthy';
export const BAND_LABEL: Record<Band, string> = {
  expired: 'Expired', critical: '0–7 days', warning: '8–30 days', watch: '31–90 days', healthy: 'Over 90 days',
};
export const TYPE_LABEL: Record<ItemType, string> = {
  tls: 'TLS certificate', secret: 'Secret / API-key rotation', domain: 'Domain', licence: 'Licence', other: 'Other',
};
export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);

/** Exact whole days from `today` (UTC date) until expiresOn. Negative = expired that many days ago. */
export function daysRemaining(expiresOn: string, today = new Date()): number {
  const [y, m, d] = expiresOn.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((target - now) / 86400000);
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
  const todayIso = today.toISOString().slice(0, 10);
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
// ---- CSV ----
export function toCsv(items: WatchItem[]): string {
  const head = 'type,name,owner,expires_on,cycle_days,thresholds,notes';
  const esc = (v: string) => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const rows = items.map(i => [i.type, i.name, i.owner, i.expiresOn, String(i.cycleDays), i.thresholds.join('|'), i.notes].map(esc).join(','));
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
  const [ct, cn, co, ce, cc, cth, cno] = ['type', 'name', 'owner', 'expires_on', 'cycle_days', 'thresholds', 'notes'].map(col);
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
      source: 'import', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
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
  const iso = (offset: number) => addDays(today.toISOString().slice(0, 10), offset);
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
      && !looksLikeSecret(r.name) && !looksLikeSecret(String(r.notes || '')) && !looksLikeSecret(String(r.owner || ''));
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
