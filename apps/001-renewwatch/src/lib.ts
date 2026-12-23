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
  expired: 'Expired', critical: '≤ 7 days', warning: '≤ 30 days', watch: '≤ 90 days', healthy: 'Healthy',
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
  if (/-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/.test(t)) return 'PEM block detected';
  if (/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b/.test(t)) return 'API-key / token pattern detected';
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
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) { errors.push(`Line ${line}: needs a name and expires_on as yyyy-mm-dd`); return; }
    const notes = cno >= 0 ? (r[cno] || '') : '';
    const secret = looksLikeSecret(name) || looksLikeSecret(notes);
    if (secret) { secretWarnings.push(`Line ${line}: ${secret} — row skipped, secret values are never stored`); return; }
    const typeRaw = ct >= 0 ? (r[ct] || '').trim().toLowerCase() : 'other';
    items.push({
      id: uid(), type: validTypes.includes(typeRaw as ItemType) ? typeRaw as ItemType : 'other',
      name, owner: co >= 0 ? (r[co] || '').trim() : '', expiresOn,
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
export function sampleItems(today = new Date()): WatchItem[] {
  const iso = (offset: number) => addDays(today.toISOString().slice(0, 10), offset);
  const mk = (type: ItemType, name: string, owner: string, offset: number, cycle: number): WatchItem => ({
    id: uid(), type, name, owner, expiresOn: iso(offset), cycleDays: cycle, thresholds: [30, 7, 1],
    notes: 'Sample record — clear samples from Data & Vault.', checklist: defaultChecklist(),
    audit: [{ at: today.toISOString(), action: 'Sample data added (opt-in)' }], source: 'sample',
    createdAt: today.toISOString(), updatedAt: today.toISOString(),
  });
  return [
    mk('tls', 'api.example-shop.com certificate', 'Platform', 5, 90),
    mk('secret', 'Payments API key rotation', 'Backend', 18, 90),
    mk('domain', 'example-shop.com domain', 'Ops', 64, 365),
    mk('licence', 'Design tool licence', 'Design', 140, 365),
    mk('tls', 'legacy.example-shop.com certificate', 'Platform', -3, 90),
  ];
}
export function normalizeHostname(input: string): string | null {
  let h = input.trim().toLowerCase();
  h = h.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(h)) return null;
  return h;
}
