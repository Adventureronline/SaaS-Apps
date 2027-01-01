// CostWatcher core — zero AI calls, local-first.
// Invariants: sample never in metrics; unknown never 0; currencies never summed
// without a real FX rate; same bill imported twice never double-counts.
export interface CostEntry {
  id: string; date: string; provider: string; service: string;
  quantity: number | null; unit: string; cost: number; currency: string;
  owner: string; tag: string; sample?: boolean; source?: string; checkedAt?: string;
}
export interface Budget {
  id: string; provider: string; service: string; // service '' = whole provider
  monthlyLimit: number; currency: string; alertPct: number;
}
export const real = (es: CostEntry[]) => es.filter(e => !e.sample);
export const hasSample = (es: CostEntry[]) => es.some(e => e.sample);
export const round2 = (n: number) => Math.round(n * 100) / 100;

const SECRET_KEY = /(api[_-]?key|secret|password|passwd|access[_-]?token|private[_-]?key|credential)/i;
const SECRET_VAL = /(sk-[A-Za-z0-9_-]{12,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{12,}|AIza[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})/g;
export const redact = (s: string) => s.replace(SECRET_VAL, '[redacted]');
export const escMd = (s: string) => redact(String(s)).replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1');
export const csvCell = (v: unknown) => {
  let s = redact(String(v ?? ''));
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const ALIAS: Record<string, string[]> = {
  date: ['date', 'chargeperiodstart', 'billingperiodstart', 'usage_date', 'usagedate', 'day', 'timestamp', 'period'],
  provider: ['provider', 'providername', 'serviceprovider', 'vendor', 'platform', 'cloud'],
  service: ['service', 'servicename', 'chargedescription', 'model', 'resource', 'product', 'sku', 'meter'],
  quantity: ['quantity', 'usagequantity', 'consumedquantity', 'units', 'tokens', 'requests', 'usage'],
  unit: ['unit', 'pricingunit', 'usageunit', 'unitofmeasure'],
  cost: ['cost', 'billedcost', 'effectivecost', 'listcost', 'amount', 'charge', 'total', 'price', 'spend'],
  currency: ['currency', 'billingcurrency', 'pricingcurrency'],
  owner: ['owner', 'team', 'project', 'cost_center', 'costcenter', 'account'],
  tag: ['tag', 'tags', 'label', 'environment', 'env'],
};
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
function pick(row: Record<string, unknown>, field: string): unknown {
  const want = ALIAS[field].map(normKey);
  for (const [k, v] of Object.entries(row)) if (want.includes(normKey(k)) && v !== '' && v != null) return v;
  return undefined;
}
export function validDate(s: string): string | null {
  const m = String(s).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[$€£,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
export const fingerprint = (e: Omit<CostEntry, 'id' | 'sample' | 'source' | 'checkedAt'>) =>
  [e.date, e.provider.toLowerCase(), e.service.toLowerCase(), e.quantity ?? '', e.unit.toLowerCase(), e.cost, e.currency, e.owner.toLowerCase(), e.tag.toLowerCase()].join('|');

export interface ImportResult { entries: CostEntry[]; added: number; duplicates: number; skipped: number; secretFieldsDropped: number }
export function importRows(rows: Record<string, unknown>[], existing: CostEntry[], source: string, now = new Date()): ImportResult {
  const seen = new Set(existing.filter(e => !e.sample).map(fingerprint));
  const out: CostEntry[] = []; let duplicates = 0, skipped = 0, secretFieldsDropped = 0;
  rows.forEach((raw, i) => {
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) { if (SECRET_KEY.test(k)) { secretFieldsDropped++; continue; } row[k] = v; }
    const date = validDate(String(pick(row, 'date') ?? ''));
    const provider = redact(String(pick(row, 'provider') ?? '')).trim();
    const service = redact(String(pick(row, 'service') ?? '')).trim();
    const cost = num(pick(row, 'cost'));
    if (!date || !provider || !service || cost == null) { skipped++; return; }
    const e: CostEntry = {
      id: `imp-${now.getTime()}-${i}`, date, provider, service,
      quantity: num(pick(row, 'quantity')), unit: String(pick(row, 'unit') ?? '').trim(),
      cost: round2(cost), currency: (String(pick(row, 'currency') ?? '').trim().toUpperCase() || 'UNKNOWN'),
      owner: redact(String(pick(row, 'owner') ?? '')).trim(), tag: redact(String(pick(row, 'tag') ?? '')).trim(),
      source, checkedAt: now.toISOString(),
    };
    const fp = fingerprint(e);
    if (seen.has(fp)) { duplicates++; return; }
    seen.add(fp); out.push(e);
  });
  return { entries: out, added: out.length, duplicates, skipped, secretFieldsDropped };
}
export function importText(text: string, existing: CostEntry[], source: string, now = new Date()): ImportResult {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    let data: unknown; try { data = JSON.parse(t); } catch { return { entries: [], added: 0, duplicates: 0, skipped: 1, secretFieldsDropped: 0 }; }
    const arr = Array.isArray(data) ? data : (['rows', 'data', 'entries', 'results', 'costs'].map(k => (data as Record<string, unknown>)[k]).find(Array.isArray) as unknown[] | undefined) ?? [];
    return importRows(arr.filter(x => x && typeof x === 'object') as Record<string, unknown>[], existing, source, now);
  }
  return importRows(parseCsv(text), existing, source, now);
}

// ---- metrics (real entries only; per-currency, never summed across) ----
export function totalsByCurrency(es: CostEntry[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of real(es)) out[e.currency] = round2((out[e.currency] ?? 0) + e.cost);
  return out;
}
export function convertTotals(totals: Record<string, number>, rates: Record<string, number> | null, base: string): number | null {
  if (!rates) return null;
  let sum = 0;
  for (const [cur, amt] of Object.entries(totals)) {
    if (cur === base) { sum += amt; continue; }
    const r = rates[cur]; if (!r || !Number.isFinite(r)) return null; // unknown conversion, never guessed
    sum += amt / r;
  }
  return round2(sum);
}
export interface TrendPoint { period: string; currency: string; cost: number }
export function trend(es: CostEntry[], granularity: 'day' | 'week'): TrendPoint[] {
  const map = new Map<string, number>();
  for (const e of real(es)) {
    let period = e.date;
    if (granularity === 'week') {
      const d = new Date(e.date + 'T00:00:00Z'); const dow = (d.getUTCDay() + 6) % 7;
      d.setUTCDate(d.getUTCDate() - dow); period = d.toISOString().slice(0, 10);
    }
    const k = period + '|' + e.currency; map.set(k, round2((map.get(k) ?? 0) + e.cost));
  }
  return [...map.entries()].map(([k, cost]) => { const [period, currency] = k.split('|'); return { period, currency, cost }; })
    .sort((a, b) => a.period.localeCompare(b.period) || a.currency.localeCompare(b.currency));
}
export const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export interface Anomaly { provider: string; service: string; currency: string; date: string; cost: number; baselineMedian: number | null; ratio: number | null; excess: number | null; kind: 'spike' | 'new-spend' }
export function anomalies(es: CostEntry[], ratioThreshold = 2): Anomaly[] {
  const groups = new Map<string, Map<string, number>>();
  for (const e of real(es)) {
    const k = [e.provider, e.service, e.currency].join('|');
    if (!groups.has(k)) groups.set(k, new Map());
    const days = groups.get(k)!; days.set(e.date, round2((days.get(e.date) ?? 0) + e.cost));
  }
  const out: Anomaly[] = [];
  for (const [k, days] of groups) {
    const [provider, service, currency] = k.split('|');
    const dates = [...days.keys()].sort();
    dates.forEach((date, i) => {
      const prior = dates.slice(Math.max(0, i - 14), i).map(d => days.get(d)!);
      if (prior.length < 5) return; // not enough history: unknown, not an anomaly claim
      const med = median(prior)!; const cost = days.get(date)!;
      if (med <= 0) { if (cost > 0) out.push({ provider, service, currency, date, cost, baselineMedian: med, ratio: null, excess: null, kind: 'new-spend' }); return; }
      const ratio = cost / med;
      if (ratio >= ratioThreshold && cost - med >= 1) out.push({ provider, service, currency, date, cost, baselineMedian: round2(med), ratio: round2(ratio), excess: round2(cost - med), kind: 'spike' });
    });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}
export interface Projection { currency: string; monthToDate: number; coveredDays: number; daysInMonth: number; dailyRate: number | null; projected: number | null; confidence: 'ok' | 'low' | 'unknown'; futureDated: number }
export function projection(es: CostEntry[], currency: string, today: string, match?: (e: CostEntry) => boolean): Projection {
  const ym = today.slice(0, 7); const daysInMonth = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const rows = real(es).filter(e => e.currency === currency && e.date.startsWith(ym) && (!match || match(e)));
  const future = rows.filter(e => e.date > today);
  const past = rows.filter(e => e.date <= today);
  const mtd = round2(past.reduce((s, e) => s + e.cost, 0));
  const covered = past.length ? Math.max(...past.map(e => +e.date.slice(8, 10))) : 0;
  if (!past.length || covered === 0) return { currency, monthToDate: mtd, coveredDays: 0, daysInMonth, dailyRate: null, projected: null, confidence: 'unknown', futureDated: future.length };
  const rate = mtd / covered;
  return { currency, monthToDate: mtd, coveredDays: covered, daysInMonth, dailyRate: round2(rate), projected: round2(mtd + rate * (daysInMonth - covered)), confidence: covered >= 7 ? 'ok' : 'low', futureDated: future.length };
}
export interface BudgetStatus { budget: Budget; spent: number; pct: number | null; projected: number | null; status: 'ok' | 'warn' | 'over' | 'projected-over' | 'unknown' }
export function budgetStatus(es: CostEntry[], b: Budget, today: string): BudgetStatus {
  const match = (e: CostEntry) => e.provider.toLowerCase() === b.provider.toLowerCase() && (!b.service || e.service.toLowerCase() === b.service.toLowerCase());
  const p = projection(es, b.currency, today, match);
  if (!(b.monthlyLimit > 0)) return { budget: b, spent: p.monthToDate, pct: null, projected: p.projected, status: 'unknown' };
  const pct = round2((p.monthToDate / b.monthlyLimit) * 100);
  const status = p.monthToDate > b.monthlyLimit ? 'over'
    : p.projected != null && p.projected > b.monthlyLimit ? 'projected-over'
    : pct >= b.alertPct ? 'warn' : 'ok';
  return { budget: b, spent: p.monthToDate, pct, projected: p.projected, status };
}
export interface Mover { provider: string; service: string; currency: string; last7: number; prior7: number; delta: number; pct: number | null }
export function topMovers(es: CostEntry[], today: string): Mover[] {
  const day = (offset: number) => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - offset); return d.toISOString().slice(0, 10); };
  const map = new Map<string, Mover>();
  for (const e of real(es)) {
    const k = [e.provider, e.service, e.currency].join('|');
    if (!map.has(k)) map.set(k, { provider: e.provider, service: e.service, currency: e.currency, last7: 0, prior7: 0, delta: 0, pct: null });
    const m = map.get(k)!;
    if (e.date > day(7) && e.date <= today) m.last7 = round2(m.last7 + e.cost);
    else if (e.date > day(14) && e.date <= day(7)) m.prior7 = round2(m.prior7 + e.cost);
  }
  return [...map.values()].map(m => ({ ...m, delta: round2(m.last7 - m.prior7), pct: m.prior7 > 0 ? round2(((m.last7 - m.prior7) / m.prior7) * 100) : null }))
    .filter(m => m.last7 !== 0 || m.prior7 !== 0).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}
export interface UnitChange { provider: string; service: string; unit: string; currency: string; earlyUnitCost: number; lateUnitCost: number; pct: number }
export function unitCostChanges(es: CostEntry[], thresholdPct = 20): UnitChange[] {
  const groups = new Map<string, CostEntry[]>();
  for (const e of real(es)) if (e.quantity != null && e.quantity > 0 && e.unit) {
    const k = [e.provider, e.service, e.unit, e.currency].join('|');
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const out: UnitChange[] = [];
  for (const [k, rows] of groups) {
    if (rows.length < 4) continue;
    const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    const half = Math.floor(sorted.length / 2);
    const early = median(sorted.slice(0, half).map(e => e.cost / e.quantity!))!;
    const late = median(sorted.slice(half).map(e => e.cost / e.quantity!))!;
    if (early <= 0) continue;
    const pct = round2(((late - early) / early) * 100);
    if (Math.abs(pct) >= thresholdPct) { const [provider, service, unit, currency] = k.split('|'); out.push({ provider, service, unit, currency, earlyUnitCost: round2(early * 10000) / 10000, lateUnitCost: round2(late * 10000) / 10000, pct }); }
  }
  return out.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
}
export function untagged(es: CostEntry[]): { currency: string; untaggedCost: number; total: number; pct: number | null }[] {
  const totals = totalsByCurrency(es); const un: Record<string, number> = {};
  for (const e of real(es)) if (!e.owner && !e.tag) un[e.currency] = round2((un[e.currency] ?? 0) + e.cost);
  return Object.keys(totals).map(currency => ({ currency, untaggedCost: un[currency] ?? 0, total: totals[currency], pct: totals[currency] > 0 ? round2(((un[currency] ?? 0) / totals[currency]) * 100) : null }));
}

// ---- sample / backup / export ----
export function sampleEntries(today = new Date()): CostEntry[] {
  const out: CostEntry[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today); d.setUTCDate(d.getUTCDate() - i);
    const date = d.toISOString().slice(0, 10);
    out.push({ id: `sample-aws-${i}`, date, provider: 'AWS', service: 'EC2', quantity: 24, unit: 'hours', cost: i === 1 ? 96 : 24, currency: 'USD', owner: 'platform', tag: 'prod', sample: true, source: 'SAMPLE' });
    out.push({ id: `sample-api-${i}`, date, provider: 'OpenAI', service: 'gpt-model', quantity: 100000, unit: 'tokens', cost: 12, currency: 'USD', owner: '', tag: '', sample: true, source: 'SAMPLE' });
  }
  return out;
}
export const purgeSample = (es: CostEntry[]) => es.filter(e => !e.sample);
export function makeBackup(entries: CostEntry[], budgets: Budget[]) {
  return JSON.stringify({ format: 'costwatcher-backup', version: 1, exportedAt: new Date().toISOString(), entries, budgets }, null, 2);
}
export function parseBackup(text: string): { entries: CostEntry[]; budgets: Budget[] } | null {
  let d: Record<string, unknown>; try { d = JSON.parse(text); } catch { return null; }
  if (d.format !== 'costwatcher-backup' || !Array.isArray(d.entries)) return null;
  const entries: CostEntry[] = []; const seen = new Set<string>();
  for (const raw of d.entries as Record<string, unknown>[]) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) if (!SECRET_KEY.test(k)) clean[k] = v;
    const date = validDate(String(clean.date ?? '')); const cost = num(clean.cost);
    if (!date || cost == null || !clean.provider || !clean.service) continue;
    const e: CostEntry = { id: String(clean.id ?? `bk-${entries.length}`), date, provider: redact(String(clean.provider)), service: redact(String(clean.service)),
      quantity: num(clean.quantity), unit: String(clean.unit ?? ''), cost, currency: String(clean.currency ?? 'UNKNOWN').toUpperCase(),
      owner: redact(String(clean.owner ?? '')), tag: redact(String(clean.tag ?? '')), sample: clean.sample === true,
      source: clean.source ? String(clean.source) : 'backup', checkedAt: clean.checkedAt ? String(clean.checkedAt) : undefined };
    const fp = fingerprint(e); if (seen.has(fp) && !e.sample) continue; seen.add(fp); entries.push(e);
  }
  const budgets = (Array.isArray(d.budgets) ? d.budgets : []).filter((b): b is Budget =>
    !!b && typeof b === 'object' && typeof (b as Budget).provider === 'string' && Number.isFinite((b as Budget).monthlyLimit));
  return { entries, budgets };
}
export function exportCsv(es: CostEntry[]): string {
  const head = 'date,provider,service,quantity,unit,cost,currency,owner,tag,sample,source,checked_at';
  return [head, ...es.map(e => [e.date, e.provider, e.service, e.quantity ?? '', e.unit, e.cost, e.currency, e.owner, e.tag, e.sample ? 'SAMPLE' : '', e.source ?? '', e.checkedAt ?? ''].map(csvCell).join(','))].join('\n');
}
export function exportReport(es: CostEntry[], budgets: Budget[], today: string): string {
  const totals = totalsByCurrency(es); const an = anomalies(es); const mv = topMovers(es, today); const uc = unitCostChanges(es);
  const lines = ['# CostWatcher report', '', `Generated ${today}. Real entries only in metrics${hasSample(es) ? ' (SAMPLE data present in app, excluded here)' : ''}.`, '', '## Totals by currency'];
  const curs = Object.keys(totals);
  if (!curs.length) lines.push('- No real cost data yet (unknown, not zero).');
  for (const c of curs) { const p = projection(es, c, today); lines.push(`- ${c}: total ${totals[c]}; month-to-date ${p.monthToDate}; projected month-end ${p.projected ?? 'unknown'} (${p.confidence} confidence, ${p.coveredDays}/${p.daysInMonth} days covered)`); }
  lines.push('', '## Budgets');
  if (!budgets.length) lines.push('- No budgets set.');
  for (const b of budgets) { const s = budgetStatus(es, b, today); lines.push(`- ${escMd(b.provider)}${b.service ? ' / ' + escMd(b.service) : ''}: ${s.spent} / ${b.monthlyLimit} ${b.currency} (${s.pct ?? 'unknown'}%) — ${s.status}, projected ${s.projected ?? 'unknown'}`); }
  lines.push('', '## Anomalies');
  if (!an.length) lines.push('- None detected (needs 5+ prior days per service).');
  for (const a of an) lines.push(`- ${a.date} ${escMd(a.provider)}/${escMd(a.service)}: ${a.cost} ${a.currency} vs median ${a.baselineMedian ?? 'unknown'} (${a.kind}${a.ratio ? `, ${a.ratio}x` : ''})`);
  lines.push('', '## Top movers (7d vs prior 7d)');
  for (const m of mv.slice(0, 10)) lines.push(`- ${escMd(m.provider)}/${escMd(m.service)}: ${m.prior7} -> ${m.last7} ${m.currency} (${m.pct == null ? 'new' : m.pct + '%'})`);
  lines.push('', '## Unit-cost changes');
  if (!uc.length) lines.push('- None above threshold.');
  for (const u of uc) lines.push(`- ${escMd(u.provider)}/${escMd(u.service)} per ${escMd(u.unit)}: ${u.earlyUnitCost} -> ${u.lateUnitCost} ${u.currency} (${u.pct}%)`);
  lines.push('', '## Untagged / unowned');
  for (const u of untagged(es)) lines.push(`- ${u.currency}: ${u.untaggedCost} of ${u.total} (${u.pct ?? 'unknown'}%)`);
  return lines.join('\n');
}
export function budgetIcs(budgets: Budget[], today: string): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const stamp = today.replace(/-/g, '') + 'T090000Z';
  const events = budgets.map((b, i) => ['BEGIN:VEVENT', `UID:costwatcher-budget-${i}@local`, `DTSTAMP:${stamp}`,
    `DTSTART:${today.slice(0, 8)}28T090000Z`, 'RRULE:FREQ=MONTHLY', `SUMMARY:${esc(`CostWatcher budget review: ${b.provider}${b.service ? ' / ' + b.service : ''} (${b.monthlyLimit} ${b.currency}/mo)`)}`, 'END:VEVENT'].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CostWatcher//EN', ...events, 'END:VCALENDAR'].join('\r\n');
}
