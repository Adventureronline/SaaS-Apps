// RenewalDeck core: decision deadline = end date minus notice period.
// Unknown is never safe/ok/zero; terminated contracts never alert.
export type Status = 'active' | 'terminated' | 'notice-given' | 'draft' | 'unknown';
export type State = 'safe' | 'decide-now' | 'notice-window-missed' | 'expired' | 'terminated' | 'notice-given' | 'unknown';
export interface Contract {
  id: string; counterparty: string; type: string;
  startDate: string | null; endDate: string | null;
  noticeDays: number | null; autoRenew: boolean | null; autoRenewTermMonths: number | null;
  annualValue: number | null; currency: string; upliftCapPct: number | null;
  proposedAnnualValue: number | null; owner: string; status: Status;
  link: string; notes: string; sample?: boolean; source: string; checkedAt: string;
}
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const SECRET_RE = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/gi;
export const redactSecrets = (s: string) => s.replace(SECRET_RE, '[redacted]').replace(/\b(password|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi, '$1=[redacted]');
export function safeLink(raw: unknown): string {
  const s = String(raw ?? '').trim(); if (!s) return '';
  try { const u = new URL(s); return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u.href : ''; } catch { return ''; }
}
const pad = (n: number) => String(n).padStart(2, '0');
export const fmtDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayLocal = (now = new Date()) => fmtDate(now);
function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}
export function parseDateInput(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) { const d = new Date(raw < 1e12 ? raw * 1000 : raw); return isNaN(+d) ? null : fmtDate(d); }
  const s = String(raw).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/); if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/); if (m) return validYmd(+m[3], +m[2], +m[1]);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) {
    if (/([+-]\d{2}:?\d{2}|Z)$/i.test(s)) { const d = new Date(s.replace(' ', 'T')); return isNaN(+d) ? null : fmtDate(d); }
    const p = s.slice(0, 10).split('-'); return validYmd(+p[0], +p[1], +p[2]);
  }
  return null;
}
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
export const diffDays = (a: string, b: string) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
export function decisionDeadline(c: Pick<Contract, 'endDate' | 'noticeDays'>): string | null {
  return c.endDate && c.noticeDays != null && c.noticeDays >= 0 ? addDays(c.endDate, -c.noticeDays) : null;
}
export function contractState(c: Contract, today: string, decideWithinDays = 30): State {
  if (c.status === 'terminated') return 'terminated';
  if (c.status === 'notice-given') return 'notice-given';
  if (!c.endDate) return 'unknown';
  if (diffDays(c.endDate, today) < 0) return 'expired';
  const dl = decisionDeadline(c);
  if (!dl) return 'unknown';
  const left = diffDays(dl, today);
  if (left < 0) return c.autoRenew === true ? 'notice-window-missed' : c.autoRenew === false ? 'decide-now' : 'unknown';
  return left <= decideWithinDays ? 'decide-now' : 'safe';
}
export interface Uplift { verdict: 'ok' | 'breach' | 'unknown'; pct: number | null; maxAllowed: number | null }
export function upliftCheck(c: Pick<Contract, 'annualValue' | 'proposedAnnualValue' | 'upliftCapPct'>): Uplift {
  if (c.annualValue == null || c.annualValue <= 0 || c.proposedAnnualValue == null || c.proposedAnnualValue < 0 || c.upliftCapPct == null || c.upliftCapPct < 0)
    return { verdict: 'unknown', pct: null, maxAllowed: null };
  const pct = ((c.proposedAnnualValue - c.annualValue) / c.annualValue) * 100;
  return { verdict: pct <= c.upliftCapPct + 1e-9 ? 'ok' : 'breach', pct, maxAllowed: c.annualValue * (1 + c.upliftCapPct / 100) };
}
export const realOnly = (cs: Contract[]) => cs.filter(c => !c.sample);
export function exposure(cs: Contract[], today: string): { byCurrency: Record<string, number>; unknownCount: number; included: number } {
  const byCurrency: Record<string, number> = {}; let unknownCount = 0, included = 0;
  for (const c of realOnly(cs)) {
    const st = contractState(c, today);
    if (st === 'terminated' || st === 'notice-given' || st === 'expired' || c.status === 'draft') continue;
    if (c.autoRenew === false) continue;
    if (c.autoRenew == null || c.annualValue == null || !/^[A-Z]{3}$/.test(c.currency)) { unknownCount++; continue; }
    byCurrency[c.currency] = (byCurrency[c.currency] ?? 0) + c.annualValue; included++;
  }
  return { byCurrency, unknownCount, included };
}
export function duplicateWarnings(cs: Contract[]): { key: string; ids: string[]; label: string }[] {
  const groups = new Map<string, Contract[]>();
  for (const c of realOnly(cs)) { const k = norm(c.counterparty) + '|' + norm(c.type); groups.set(k, [...(groups.get(k) ?? []), c]); }
  return [...groups.entries()].filter(([, g]) => g.length > 1).map(([key, g]) => ({ key, ids: g.map(x => x.id), label: `${g[0].counterparty} · ${g[0].type || 'contract'} ×${g.length}` }));
}
export const fingerprint = (c: Contract) => [norm(c.counterparty), norm(c.type), c.startDate ?? '', c.endDate ?? '', c.annualValue ?? '', c.currency].join('|');
export function mergeContracts(existing: Contract[], incoming: Contract[]): { contracts: Contract[]; added: number; updated: number; unchanged: number } {
  const out = [...existing]; let added = 0, updated = 0, unchanged = 0;
  for (const inc of incoming) {
    const i = out.findIndex(c => !c.sample && fingerprint(c) === fingerprint(inc));
    if (i < 0) { out.push(inc); added++; continue; }
    const merged = { ...out[i] }; let changed = false;
    (Object.keys(inc) as (keyof Contract)[]).forEach(k => {
      if (k === 'id' || k === 'sample') return;
      const v = inc[k];
      if (v !== '' && v != null && v !== 'unknown' && JSON.stringify(v) !== JSON.stringify(merged[k])) { (merged as any)[k] = v; changed = true; }
    });
    if (changed) { out[i] = merged; updated++; } else unchanged++;
  }
  return { contracts: out, added, updated, unchanged };
}
const ALIASES: Record<string, string[]> = {
  counterparty: ['counterparty', 'vendor', 'supplier', 'company', 'party', 'contractwith', 'provider', 'customer', 'name'],
  type: ['type', 'contracttype', 'category', 'agreementtype', 'kind'],
  startDate: ['startdate', 'start', 'effectivedate', 'commencementdate', 'begindate', 'signeddate'],
  endDate: ['enddate', 'end', 'expirydate', 'expirationdate', 'renewaldate', 'termend', 'validuntil'],
  noticeDays: ['noticedays', 'noticeperioddays', 'noticeperiod', 'cancellationnotice', 'terminationnotice'],
  autoRenew: ['autorenew', 'autorenews', 'evergreen', 'automaticrenewal'],
  autoRenewTermMonths: ['autorenewtermmonths', 'renewaltermmmonths', 'renewalterm', 'autorenewterm'],
  annualValue: ['annualvalue', 'annualcost', 'value', 'amount', 'annualamount', 'contractvalue', 'yearlycost', 'acv'],
  currency: ['currency', 'curr', 'currencycode'],
  upliftCapPct: ['upliftcappct', 'upliftcap', 'pricecap', 'increasecap', 'cappercent', 'maxuplift'],
  proposedAnnualValue: ['proposedannualvalue', 'proposedvalue', 'newannualvalue', 'renewalquote', 'quotedvalue'],
  owner: ['owner', 'contractowner', 'managedby', 'responsible'],
  status: ['status', 'state', 'contractstatus'],
  link: ['link', 'url', 'contracturl', 'documenturl'],
  notes: ['notes', 'note', 'comments', 'description'],
};
const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
const SECRET_COL = /(secret|password|token|apikey|credential|privatekey)/;
function pick(row: Record<string, unknown>, field: string): unknown {
  const byKey = new Map(Object.entries(row).map(([k, v]) => [headerKey(k), v]));
  for (const a of ALIASES[field]) { const v = byKey.get(a); if (v !== undefined && v !== '' && v !== null) return v; }
  return undefined;
}
const numOrNull = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$€£,\s%]/g, ''));
  return Number.isFinite(n) ? n : null;
};
function noticeToDays(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim().toLowerCase(); const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  if (/month/.test(s)) return Math.round(n * 30);
  if (/week/.test(s)) return Math.round(n * 7);
  if (/year/.test(s)) return Math.round(n * 365);
  return n;
}
function boolOrNull(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (['yes', 'true', 'y', '1', 'evergreen'].includes(s)) return true;
  if (['no', 'false', 'n', '0', 'none'].includes(s)) return false;
  return null;
}
function statusOf(v: unknown): Status {
  const s = norm(v);
  if (['terminated', 'cancelled', 'canceled', 'ended', 'closed'].includes(s)) return 'terminated';
  if (['notice given', 'notice served', 'cancelling', 'canceling'].includes(s)) return 'notice-given';
  if (['draft', 'pending signature', 'unsigned'].includes(s)) return 'draft';
  if (['active', 'signed', 'executed', 'live', 'current'].includes(s)) return 'active';
  return s ? 'unknown' : 'active';
}
export interface ImportResult { contracts: Contract[]; skipped: { row: number; reason: string }[]; warnings: string[]; totalRows: number }
export function rowsToContracts(rows: Record<string, unknown>[], source: string, now = new Date()): ImportResult {
  const contracts: Contract[] = [], skipped: ImportResult['skipped'] = [], warnings: string[] = [];
  rows.forEach((raw, idx) => {
    const rowNo = idx + 1;
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) { if (SECRET_COL.test(headerKey(k))) { warnings.push(`Row ${rowNo}: secret-named column "${k}" dropped`); continue; } row[k] = v; }
    if (String((row as any).sample ?? '').toLowerCase() === 'true' || (row as any).sample === true) { skipped.push({ row: rowNo, reason: 'sample row refused (never imported as real)' }); return; }
    const counterparty = redactSecrets(String(pick(row, 'counterparty') ?? '').trim());
    if (!counterparty) { skipped.push({ row: rowNo, reason: 'missing counterparty' }); return; }
    const startRaw = pick(row, 'startDate'), endRaw = pick(row, 'endDate');
    const startDate = startRaw === undefined ? null : parseDateInput(startRaw);
    const endDate = endRaw === undefined ? null : parseDateInput(endRaw);
    if (startRaw !== undefined && !startDate) { skipped.push({ row: rowNo, reason: `invalid start date "${startRaw}"` }); return; }
    if (endRaw !== undefined && !endDate) { skipped.push({ row: rowNo, reason: `invalid end date "${endRaw}"` }); return; }
    if (startDate && endDate && endDate < startDate) { skipped.push({ row: rowNo, reason: 'end date before start date' }); return; }
    const noticeDays = noticeToDays(pick(row, 'noticeDays'));
    if (noticeDays != null && noticeDays < 0) { skipped.push({ row: rowNo, reason: 'negative notice period' }); return; }
    const annualValue = numOrNull(pick(row, 'annualValue'));
    const proposedAnnualValue = numOrNull(pick(row, 'proposedAnnualValue'));
    const upliftCapPct = numOrNull(pick(row, 'upliftCapPct'));
    if ((annualValue != null && annualValue < 0) || (proposedAnnualValue != null && proposedAnnualValue < 0) || (upliftCapPct != null && upliftCapPct < 0)) { skipped.push({ row: rowNo, reason: 'negative value/cap' }); return; }
    const linkRaw = pick(row, 'link'); const link = safeLink(linkRaw);
    if (linkRaw && !link) warnings.push(`Row ${rowNo}: unsafe link dropped (http/https only, no credentials)`);
    const cur = String(pick(row, 'currency') ?? '').trim().toUpperCase();
    contracts.push({
      id: uid(), counterparty, type: redactSecrets(String(pick(row, 'type') ?? 'contract').trim()) || 'contract',
      startDate, endDate, noticeDays, autoRenew: boolOrNull(pick(row, 'autoRenew')),
      autoRenewTermMonths: numOrNull(pick(row, 'autoRenewTermMonths')), annualValue,
      currency: /^[A-Z]{3}$/.test(cur) ? cur : 'UNKNOWN', upliftCapPct, proposedAnnualValue,
      owner: redactSecrets(String(pick(row, 'owner') ?? '').trim()), status: statusOf(pick(row, 'status')),
      link, notes: redactSecrets(String(pick(row, 'notes') ?? '').trim()),
      source, checkedAt: now.toISOString(),
    });
  });
  return { contracts, skipped, warnings, totalRows: rows.length };
}
export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] ?? '';
  const delim = ['\t', ';', ','].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = []; let cur: string[] = [], field = '', quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) { if (ch === '"') { if (clean[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === delim) { cur.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && clean[i + 1] === '\n') i++; cur.push(field); field = ''; if (cur.some(c => c.trim())) rows.push(cur); cur = []; }
    else field += ch;
  }
  cur.push(field); if (cur.some(c => c.trim())) rows.push(cur);
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export function parseImport(text: string, source: string): ImportResult {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data = JSON.parse(t);
      const arr = Array.isArray(data) ? data : data.contracts ?? data.data ?? data.items ?? [data];
      if (!Array.isArray(arr)) return { contracts: [], skipped: [{ row: 0, reason: 'JSON has no contract array' }], warnings: [], totalRows: 0 };
      return rowsToContracts(arr.filter((x: any) => x && typeof x === 'object'), source);
    } catch { return { contracts: [], skipped: [{ row: 0, reason: 'invalid JSON' }], warnings: [], totalRows: 0 }; }
  }
  return rowsToContracts(parseCsv(text), source);
}
export function sampleContracts(today: string): Contract[] {
  const mk = (p: Partial<Contract>): Contract => ({
    id: uid(), counterparty: '', type: 'SaaS', startDate: addDays(today, -300), endDate: addDays(today, 65),
    noticeDays: 60, autoRenew: true, autoRenewTermMonths: 12, annualValue: 12000, currency: 'USD',
    upliftCapPct: 5, proposedAnnualValue: null, owner: 'Ops', status: 'active', link: '', notes: '',
    sample: true, source: 'SAMPLE', checkedAt: new Date().toISOString(), ...p,
  });
  return [
    mk({ counterparty: 'SAMPLE CloudHost', endDate: addDays(today, 20), noticeDays: 30, proposedAnnualValue: 13800, notes: 'Notice window already missed in this sample.' }),
    mk({ counterparty: 'SAMPLE CRM Suite', endDate: addDays(today, 75), noticeDays: 60, annualValue: 24000, proposedAnnualValue: 24960 }),
    mk({ counterparty: 'SAMPLE Office Lease', type: 'Lease', endDate: addDays(today, 400), noticeDays: 90, annualValue: 60000, upliftCapPct: 3 }),
    mk({ counterparty: 'SAMPLE Old Tool (terminated)', status: 'terminated', endDate: addDays(today, 10), noticeDays: 30 }),
  ];
}
export function sanitizeContract(raw: any): Contract | null {
  if (!raw || typeof raw !== 'object' || !String(raw.counterparty ?? '').trim()) return null;
  const clean: any = {};
  for (const [k, v] of Object.entries(raw)) if (!SECRET_COL.test(headerKey(k))) clean[k] = v;
  const r = rowsToContracts([{ ...clean, sample: undefined }], String(clean.source ?? 'backup'));
  if (!r.contracts.length) return null;
  const c = r.contracts[0];
  c.id = typeof clean.id === 'string' && clean.id ? clean.id : c.id;
  c.sample = clean.sample === true ? true : undefined;
  c.checkedAt = typeof clean.checkedAt === 'string' ? clean.checkedAt : c.checkedAt;
  // rowsToContracts re-derives fields; preserve exact stored values that aliases may miss
  if (typeof clean.currency === 'string') c.currency = clean.currency;
  return c;
}
export function sanitizeState(raw: unknown, today: string): Contract[] {
  const arr = Array.isArray(raw) ? raw : (raw as any)?.contracts;
  if (!Array.isArray(arr)) return sampleContracts(today);
  const out: Contract[] = [], seen = new Set<string>();
  for (const item of arr) { const c = sanitizeContract(item); if (!c) continue; if (seen.has(c.id)) c.id = uid(); seen.add(c.id); out.push(c); }
  const real = out.filter(c => !c.sample);
  return real.length ? real : out.length ? out : sampleContracts(today);
}
export const exportBackup = (cs: Contract[]) => JSON.stringify({ app: 'RenewalDeck', version: 1, exportedAt: new Date().toISOString(), contracts: realOnly(cs) }, null, 2);
export function restoreBackup(text: string): Contract[] {
  const data = JSON.parse(text);
  const arr = Array.isArray(data) ? data : data.contracts;
  if (!Array.isArray(arr)) throw new Error('No contracts array in backup');
  const out: Contract[] = [], seen = new Set<string>();
  for (const item of arr) { const c = sanitizeContract(item); if (!c || c.sample) continue; if (seen.has(c.id)) c.id = uid(); seen.add(c.id); out.push(c); }
  return out;
}
export const escMd = (s: string) => redactSecrets(String(s)).replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export const fmtMoney = (v: number | null, cur: string) => v == null ? 'unknown' : `${cur} ${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
export function negotiationBrief(cs: Contract[], today: string): string {
  const real = realOnly(cs); const exp = exposure(cs, today); const dups = duplicateWarnings(cs);
  const lines = [`# RenewalDeck negotiation brief`, ``, `Generated ${today}. Decision deadline = end date minus notice period.`, ``,
    `## Auto-renew exposure`, ...(Object.keys(exp.byCurrency).length ? Object.entries(exp.byCurrency).map(([c, v]) => `- ${c}: ${v.toLocaleString()}`) : ['- unknown (no priced auto-renew contracts)']),
    `- Contracts with unknown exposure: ${exp.unknownCount}`, ``, `## Contracts`];
  const sorted = [...real].sort((a, b) => (decisionDeadline(a) ?? '9999') < (decisionDeadline(b) ?? '9999') ? -1 : 1);
  for (const c of sorted) {
    const st = contractState(c, today), up = upliftCheck(c), dl = decisionDeadline(c);
    lines.push(`### ${escMd(c.counterparty)} (${escMd(c.type)})`,
      `- State: ${st}; end: ${c.endDate ?? 'unknown'}; notice: ${c.noticeDays ?? 'unknown'} days; decision deadline: ${dl ?? 'unknown'}`,
      `- Annual value: ${fmtMoney(c.annualValue, c.currency)}; auto-renew: ${c.autoRenew == null ? 'unknown' : c.autoRenew ? `yes (${c.autoRenewTermMonths ?? 'unknown'} months)` : 'no'}; owner: ${escMd(c.owner || 'unknown')}`,
      `- Uplift: ${up.verdict}${up.pct != null ? ` (${up.pct.toFixed(2)}% vs cap ${c.upliftCapPct}%, max ${fmtMoney(up.maxAllowed, c.currency)})` : ' (cap or proposed price unknown)'}`,
      ...(c.link ? [`- Document: ${c.link}`] : []), ...(c.notes ? [`- Notes: ${escMd(c.notes)}`] : []), ``);
  }
  if (dups.length) lines.push(`## Possible duplicates`, ...dups.map(d => `- ${escMd(d.label)}`));
  return lines.join('\n');
}
const icsEsc = (s: string) => redactSecrets(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function fold(line: string): string {
  const out: string[] = []; let rest = line;
  while (rest.length > 73) { out.push(rest.slice(0, 73)); rest = ' ' + rest.slice(73); }
  out.push(rest); return out.join('\r\n');
}
export function renewalIcs(cs: Contract[], today: string): { ics: string; included: number; unknownDeadline: number } {
  const events: string[] = []; let unknownDeadline = 0;
  for (const c of realOnly(cs)) {
    const st = contractState(c, today);
    if (st === 'terminated' || st === 'notice-given' || st === 'expired') continue;
    const dl = decisionDeadline(c);
    if (!dl) { unknownDeadline++; continue; }
    events.push(['BEGIN:VEVENT', `UID:${c.id}@renewaldeck`, `DTSTAMP:${today.replace(/-/g, '')}T000000Z`,
      `DTSTART;VALUE=DATE:${dl.replace(/-/g, '')}`, `SUMMARY:${icsEsc(`Decide renewal: ${c.counterparty} (${c.type})`)}`,
      `DESCRIPTION:${icsEsc(`Decision deadline ${dl}; contract ends ${c.endDate}; notice ${c.noticeDays} days; value ${fmtMoney(c.annualValue, c.currency)}; owner ${c.owner || 'unknown'}`)}`,
      'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(`Renewal decision in 7 days: ${c.counterparty}`)}`, 'END:VALARM', 'END:VEVENT'].map(fold).join('\r\n'));
  }
  return { ics: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RenewalDeck//EN', ...events, 'END:VCALENDAR'].join('\r\n'), included: events.length, unknownDeadline };
}
