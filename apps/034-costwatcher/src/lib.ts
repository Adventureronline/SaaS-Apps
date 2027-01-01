// CostWatcher core v0.2.0 — zero AI calls, local-first.
// Invariants: sample never in metrics/exports; unknown never 0/ok; currencies
// never summed without a real FX rate; same bill twice never double-counts,
// but hourly/per-resource sub-rows are aggregated, never dedupe-deleted.
// Money is full precision internally; rounding is display-only (fmtMoney).
export interface CostEntry {
  id: string; date: string; provider: string; service: string;
  quantity: number | null; unit: string; cost: number; currency: string;
  owner: string; tag: string; sample?: boolean; source?: string; checkedAt?: string;
  timestamp?: string; resource?: string; externalId?: string;
  chargeType?: 'usage' | 'credit' | 'oneoff' | 'tax' | 'unknown';
  estimate?: boolean; granularity?: 'day' | 'hour' | 'month' | 'period';
  periodEnd?: string; aggregatedCount?: number;
}
export interface Budget {
  id: string; provider: string; service: string;
  monthlyLimit: number; currency: string; alertPct: number; sample?: boolean;
}
export const real = (es: CostEntry[]) => es.filter(e => !e.sample);
export const hasSample = (es: CostEntry[]) => es.some(e => e.sample);
export const round2 = (n: number) => Math.round(n * 100) / 100; // display/legacy only
const clean = (n: number) => Math.round(n * 1e9) / 1e9; // float-dust only, keeps $0.004
export const fmtMoney = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? 'unknown' : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const localToday = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const localYmd = (d: Date) => localToday(d);

const SECRET_KEY = /(api[_-]?key|secret|password|passwd|access[_-]?token|private[_-]?key|credential|authorization)/i;
const SECRET_VAL = /(sk-[A-Za-z0-9_-]{12,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{12,}|AIza[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})/g;
export const redact = (s: string) => s.replace(SECRET_VAL, '[redacted]');
export const escMd = (s: string) => redact(String(s)).replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1');
export const csvCell = (v: unknown) => {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = redact(String(v ?? ''));
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // formula guard; import strips it back
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const unguard = (s: string) => s.startsWith("'") && /^[=+\-@]/.test(s.slice(1)) ? s.slice(1) : s;

// ---------- CSV (delimiter sniffing: , ; tab) ----------
export function parseCsv(text: string): Record<string, string>[] {
  const firstLine = text.split(/\r?\n/).find(l => l.trim()) ?? '';
  const counts = [',', ';', '\t'].map(d => [d, firstLine.split(d).length - 1] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, unguard((r[i] ?? '').trim())])));
}

// ---------- numbers / dates ----------
export function parseNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v == null) return null;
  let s = unguard(String(v).trim()).replace(/[$€£¥₹\s ]/g, '');
  if (!s || /^(nan|inf(inity)?)$/i.test(s)) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  const hasDot = s.includes('.'), hasComma = s.includes(',');
  if (hasDot && hasComma) { // last separator is the decimal one (1.234,56 / 1,234.56)
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (hasComma) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -Math.abs(n) : n) : null;
}
const num = parseNumber;
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const ymd = (y: number, m: number, d: number): string | null => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
    ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};
export function validDate(s: string): string | null { return parseDateValue(s)?.date ?? null; }
export function parseDateValue(v: unknown, dateFormat: 'auto' | 'dmy' | 'mdy' = 'auto'): { date: string; timestamp?: string } | null {
  if (typeof v === 'number' && Number.isFinite(v)) { // epoch s or ms
    const ms = Math.abs(v) > 1e11 ? v : v * 1000;
    const d = new Date(ms); return Number.isNaN(d.getTime()) ? null : { date: localYmd(d), timestamp: d.toISOString() };
  }
  const s = String(v ?? '').trim(); if (!s) return null;
  if (/^\d{10}(\.\d+)?$/.test(s) || /^\d{13}$/.test(s)) return parseDateValue(Number(s), dateFormat);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?\s*(Z|[+-]\d{2}:?\d{2})?)?/);
  if (m) {
    if (m[4] != null && m[7]) { // offset/Z: convert to LOCAL date (correct month at boundaries)
      const d = new Date(s.replace(' ', 'T'));
      if (!Number.isNaN(d.getTime())) return { date: localYmd(d), timestamp: d.toISOString() };
    }
    const date = ymd(+m[1], +m[2], +m[3]); if (!date) return null;
    return { date, timestamp: m[4] != null ? `${date}T${m[4]}:${m[5]}:${m[6] ?? '00'}` : undefined };
  }
  m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/); if (m) { const d = ymd(+m[1], +m[2], +m[3]); return d ? { date: d } : null; }
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) {
    const a = +m[1], b = +m[2];
    const dmy = dateFormat === 'dmy' || (dateFormat === 'auto' && a > 12);
    const d = dmy || (dateFormat === 'auto' && b <= 12) ? ymd(+m[3], b, a) : ymd(+m[3], a, b);
    return d ? { date: d } : null;
  }
  m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3,})[ -](\d{4})/) || s.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m) {
    const mon = MONTHS[(isNaN(+m[1]) ? m[1] : m[2]).slice(0, 3).toLowerCase()];
    const day = isNaN(+m[1]) ? +m[2] : +m[1];
    if (mon) { const d = ymd(+m[3], mon, day); return d ? { date: d } : null; }
  }
  const d = new Date(s); // last resort for other ISO-ish strings
  return Number.isNaN(d.getTime()) ? null : { date: localYmd(d), timestamp: d.toISOString() };
}
const addDays = (date: string, n: number) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// ---------- aliases / normalization ----------
const ALIAS: Record<string, string[]> = {
  date: ['chargeperiodstart', 'lineitemusagestartdate', 'usagestartdate', 'usagestarttime', 'startingat', 'starttime', 'startdate', 'date', 'billingperiodstart', 'usagedate', 'day', 'timestamp', 'period', 'invoicemonth', 'month'],
  periodEnd: ['chargeperiodend', 'lineitemusageenddate', 'usageenddate', 'usageendtime', 'endingat', 'endtime', 'enddate'],
  provider: ['providername', 'provider', 'serviceprovider', 'vendor', 'platform', 'cloud', 'publishername'],
  service: ['servicename', 'lineitemproductcode', 'productproductname', 'productname', 'metercategory', 'metersubcategory', 'metername', 'service', 'chargedescription', 'model', 'lineitemdescription', 'product', 'sku', 'meter', 'resource'],
  quantity: ['usagequantity', 'consumedquantity', 'lineitemusageamount', 'quantity', 'units', 'tokens', 'requests', 'usageamount', 'usage'],
  unit: ['pricingunit', 'usageunit', 'unitofmeasure', 'pricingterm', 'unit'],
  // priority order matters: EffectiveCost > BilledCost; billing-currency cost first
  cost: ['effectivecost', 'costinbillingcurrency', 'lineitemunblendedcost', 'unblendedcost', 'netcost', 'billedcost', 'lineitemblendedcost', 'blendedcost', 'cost', 'amount', 'charge', 'total', 'price', 'spend', 'listcost'],
  currency: ['billingcurrencycode', 'billingcurrency', 'lineitemcurrencycode', 'currencycode', 'pricingcurrency', 'currency'],
  owner: ['resourcetagsuserowner', 'owner', 'team', 'project', 'costcenter', 'account', 'billpayeraccountid', 'subscriptionname', 'resourcegroup', 'projectid', 'projectname'],
  tag: ['environment', 'env', 'tag', 'tags', 'label', 'resourcetagsuserenvironment'],
  resource: ['lineitemresourceid', 'resourceid', 'resourcepath', 'instancename', 'resourcename', 'resource'],
  externalId: ['identitylineitemid', 'lineitemid', 'invoiceid', 'id'],
  chargeType: ['chargecategory', 'chargetype', 'lineitemlineitemtype', 'costtype', 'type'],
};
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
function pickEntry(row: Record<string, unknown>, field: string): [string, unknown] | undefined {
  const byNorm = new Map(Object.entries(row).map(([k, v]) => [normKey(k), [k, v] as [string, unknown]]));
  for (const alias of ALIAS[field]) { const hit = byNorm.get(normKey(alias)); if (hit && hit[1] !== '' && hit[1] != null) return hit; }
  return undefined;
}
const pick = (row: Record<string, unknown>, field: string) => pickEntry(row, field)?.[1];

const PROVIDER_SYN: Record<string, string> = { 'amazon web services': 'aws', amazon: 'aws', 'google cloud platform': 'gcp', 'google cloud': 'gcp', google: 'gcp', 'microsoft azure': 'azure', microsoft: 'azure' };
const SERVICE_SYN: Record<string, string> = {
  'amazon elastic compute cloud': 'ec2', 'amazonec2': 'ec2', 'amazon simple storage service': 's3', 'amazons3': 's3',
  'azure virtual machines': 'virtual machines', 'microsoft.compute/virtualmachines': 'virtual machines',
};
const UNIT_SYN: Record<string, string> = {
  hrs: 'hour', hr: 'hour', hours: 'hour', h: 'hour', token: 'tokens', request: 'requests', unit: 'units',
  'gb-month': 'gb-mo', 'gb/month': 'gb-mo', 'gib-month': 'gb-mo', days: 'day', months: 'month',
};
const normText = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const normProvider = (s: string) => PROVIDER_SYN[normText(s)] ?? normText(s);
const normService = (s: string) => SERVICE_SYN[normText(s)] ?? SERVICE_SYN[normKey(s)] ?? normText(s);
const normUnit = (s: string) => UNIT_SYN[normText(s)] ?? normText(s);
const normOwner = (s: string) => /^(unknown|n\/?a|-|none|null)$/i.test(s.trim()) ? '' : normText(s);
const normTag = (s: string) => normText(s) === 'production' ? 'prod' : normText(s);
export const fingerprint = (e: Omit<CostEntry, 'id' | 'sample' | 'source' | 'checkedAt'>) =>
  JSON.stringify([e.date, e.timestamp ?? '', normProvider(e.provider), normService(e.service),
    e.quantity == null ? '' : clean(e.quantity), normUnit(e.unit), clean(e.cost), e.currency.toUpperCase(),
    normOwner(e.owner), normTag(e.tag), normText(e.resource ?? ''), e.externalId ?? '', e.chargeType ?? '']);

// ---------- dated token price table (estimates, labelled) ----------
export interface TokenPrice { model: string; from: string; inputPer1M: number; outputPer1M: number }
export const TOKEN_PRICES: TokenPrice[] = [
  { model: 'gpt-4o-mini', from: '2024-07-18', inputPer1M: 0.15, outputPer1M: 0.60 },
  { model: 'gpt-4o', from: '2024-08-06', inputPer1M: 2.50, outputPer1M: 10 },
  { model: 'o1', from: '2024-12-17', inputPer1M: 15, outputPer1M: 60 },
  { model: 'claude-3-5-sonnet', from: '2024-06-20', inputPer1M: 3, outputPer1M: 15 },
  { model: 'claude-3-haiku', from: '2024-03-13', inputPer1M: 0.25, outputPer1M: 1.25 },
  { model: 'claude-sonnet-4', from: '2025-05-22', inputPer1M: 3, outputPer1M: 15 },
  { model: 'claude-opus-4', from: '2025-05-22', inputPer1M: 15, outputPer1M: 75 },
];
export function tokenPrice(model: string, date: string): TokenPrice | null {
  const m = normText(model);
  const hits = TOKEN_PRICES.filter(p => m.startsWith(p.model) && date >= p.from)
    .sort((a, b) => b.model.length - a.model.length || b.from.localeCompare(a.from));
  return hits[0] ?? null;
}

// ---------- import ----------
export type ImportPreset = 'auto' | 'generic' | 'aws-cur' | 'azure' | 'gcp' | 'focus' | 'openai' | 'anthropic' | 'cost-explorer';
export interface ImportOptions { defaultProvider?: string; defaultCurrency?: string; preset?: ImportPreset; dateFormat?: 'auto' | 'dmy' | 'mdy' }
export interface ImportResult {
  entries: CostEntry[]; added: number; duplicates: number; skipped: number; secretFieldsDropped: number;
  aggregated: number; nearDuplicates: string[]; skipReasons: Record<string, number>; preset: string;
  mapping: Record<string, string>;
}
const PRESET_PROVIDER: Partial<Record<ImportPreset, string>> = { 'aws-cur': 'AWS', 'cost-explorer': 'AWS', azure: 'Azure', gcp: 'GCP', openai: 'OpenAI', anthropic: 'Anthropic' };

function detectPreset(rows: Record<string, unknown>[], text: string): ImportPreset {
  const keys = new Set(rows.flatMap(r => Object.keys(r).map(normKey)));
  if (keys.has('lineitemunblendedcost') || keys.has('identitylineitemid')) return 'aws-cur';
  if (keys.has('billingcurrencycode') || keys.has('metercategory')) return 'azure';
  if (keys.has('effectivecost') && keys.has('chargeperiodstart')) return 'focus';
  if (/resultsbytime/i.test(text)) return 'cost-explorer';
  return 'generic';
}
// Flatten provider-native nested shapes into plain rows.
function flatten(data: unknown, preset: ImportPreset): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const push = (r: Record<string, unknown>) => out.push(r);
  const walkBuckets = (buckets: Record<string, unknown>[], provider: string) => {
    for (const b of buckets) {
      const start = b.start_time ?? b.starting_at ?? b.startTime;
      const results = (Array.isArray(b.results) ? b.results : [b]) as Record<string, unknown>[];
      for (const r of results) {
        const amount = r.amount as Record<string, unknown> | number | undefined;
        push({ date: start, provider, service: r.model ?? r.line_item ?? r.lineItem ?? r.project_id ?? 'api-usage',
          input_tokens: r.input_tokens ?? r.inputTokens, output_tokens: r.output_tokens ?? r.outputTokens,
          quantity: r.quantity, cost: typeof amount === 'object' ? amount?.value : amount ?? r.cost,
          currency: typeof amount === 'object' ? amount?.currency : r.currency });
      }
    }
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (Array.isArray(o.ResultsByTime)) { // AWS Cost Explorer
      for (const period of o.ResultsByTime as Record<string, unknown>[]) {
        const tp = (period.TimePeriod ?? {}) as Record<string, unknown>;
        const groups = (Array.isArray(period.Groups) && period.Groups.length ? period.Groups : [{ Keys: ['Total'], Metrics: period.Total }]) as Record<string, unknown>[];
        for (const g of groups) {
          const metrics = (g.Metrics ?? {}) as Record<string, Record<string, unknown>>;
          const metric = metrics.UnblendedCost ?? metrics.BlendedCost ?? metrics.NetUnblendedCost ?? Object.values(metrics)[0] ?? {};
          const qty = metrics.UsageQuantity ?? {};
          push({ date: tp.Start, periodEnd: tp.End, provider: 'AWS', service: ((g.Keys as string[]) ?? ['Total']).join(' / '),
            cost: metric.Amount, currency: metric.Unit, quantity: qty.Amount, unit: qty.Unit });
        }
      }
      return;
    }
    if (Array.isArray(o.data) && (o.data as Record<string, unknown>[]).some(b => b && typeof b === 'object' && ('results' in b || 'start_time' in b || 'starting_at' in b))) {
      walkBuckets(o.data as Record<string, unknown>[], preset === 'anthropic' ? 'Anthropic' : 'OpenAI'); return;
    }
    const svc = o.service as Record<string, unknown> | undefined;
    if (svc && typeof svc === 'object' && 'description' in svc) { // GCP billing export row
      const usage = (o.usage ?? {}) as Record<string, unknown>;
      const credits = Array.isArray(o.credits) ? o.credits as Record<string, unknown>[] : [];
      const project = (o.project ?? {}) as Record<string, unknown>;
      push({ date: o.usage_start_time ?? o.usageStartTime ?? (o.invoice as Record<string, unknown>)?.month,
        provider: 'GCP', service: svc.description, quantity: usage.amount, unit: usage.unit,
        cost: o.cost, currency: o.currency, owner: project.id ?? project.name });
      for (const c of credits) {
        const amt = num(c.amount); if (amt == null || amt === 0) continue;
        push({ date: o.usage_start_time ?? o.usageStartTime, provider: 'GCP', service: `${svc.description} credit`,
          cost: amt > 0 ? -amt : amt, currency: o.currency, chargeType: 'credit', owner: project.id ?? project.name });
      }
      return;
    }
    if (o.properties && typeof o.properties === 'object') { visit({ ...o, ...(o.properties as object), properties: undefined }); return; }
    const arr = ['rows', 'data', 'entries', 'results', 'costs', 'value'].map(k => o[k]).find(Array.isArray);
    if (arr) { visit(arr); return; }
    push(o);
  };
  visit(data);
  return out;
}
function pivotWide(rows: Record<string, string>[]): Record<string, unknown>[] | null {
  if (!rows.length) return null;
  const heads = Object.keys(rows[0]);
  const dateHead = heads.find(h => ALIAS.date.includes(normKey(h)));
  if (!dateHead) return null;
  const serviceHeads = heads.filter(h => h !== dateHead && !Object.values(ALIAS).flat().includes(normKey(h)));
  if (serviceHeads.length < 2) return null;
  if (!rows.some(r => serviceHeads.some(h => parseNumber(r[h]) != null))) return null;
  const out: Record<string, unknown>[] = [];
  for (const r of rows) for (const h of serviceHeads) {
    const cost = parseNumber(r[h]); if (cost == null) continue;
    out.push({ date: r[dateHead], service: h, cost });
  }
  return out;
}
const chargeTypeOf = (raw: string, cost: number): CostEntry['chargeType'] => {
  const s = normText(raw);
  if (/credit|refund|discount|savings.?plan.*negat/.test(s)) return 'credit';
  if (/tax/.test(s)) return 'tax';
  if (/purchase|setup|one.?off|reservation|upfront|fee/.test(s)) return 'oneoff';
  if (cost < 0) return 'credit';
  return s ? 'usage' : 'unknown';
};

export function importRows(rows: Record<string, unknown>[], existing: CostEntry[], source: string, now = new Date(), opts: ImportOptions = {}): ImportResult {
  const preset = opts.preset && opts.preset !== 'auto' ? opts.preset : detectPreset(rows, '');
  const seen = new Set(existing.filter(e => !e.sample).map(fingerprint));
  const existingIds = new Set(existing.map(e => e.id));
  const skipReasons: Record<string, number> = {}; const mapping: Record<string, string> = {};
  let skipped = 0, secretFieldsDropped = 0;
  const skip = (reason: string) => { skipped++; skipReasons[reason] = (skipReasons[reason] ?? 0) + 1; };
  const candidates: CostEntry[] = [];
  rows.forEach((raw, i) => {
    if (String(raw.sample ?? '').toUpperCase() === 'SAMPLE' || raw.sample === true) { skip('sample-row'); return; }
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) { if (SECRET_KEY.test(k)) { secretFieldsDropped++; continue; } row[k] = typeof v === 'string' ? unguard(v) : v; }
    for (const f of Object.keys(ALIAS)) { const hit = pickEntry(row, f); if (hit && !mapping[f]) mapping[f] = hit[0]; }
    const parsedDate = parseDateValue(pick(row, 'date'), opts.dateFormat);
    const periodEnd = parseDateValue(pick(row, 'periodEnd'), opts.dateFormat)?.date;
    let provider = redact(String(pick(row, 'provider') ?? '')).trim()
      || opts.defaultProvider?.trim() || PRESET_PROVIDER[preset] || '';
    const service = redact(String(pick(row, 'service') ?? '')).trim();
    let cost = num(pick(row, 'cost'));
    let quantity = num(pick(row, 'quantity'));
    let unit = String(pick(row, 'unit') ?? '').trim();
    let estimate = false;
    const inTok = num(row.input_tokens ?? row.inputTokens), outTok = num(row.output_tokens ?? row.outputTokens);
    if (cost == null && (inTok != null || outTok != null)) { // tokens x dated price table
      const price = parsedDate ? tokenPrice(service, parsedDate.date) : null;
      if (!price) { skip('no-price-for-model'); return; }
      cost = clean(((inTok ?? 0) * price.inputPer1M + (outTok ?? 0) * price.outputPer1M) / 1e6);
      quantity = (inTok ?? 0) + (outTok ?? 0); unit = 'tokens'; estimate = true;
      if (!provider) provider = /claude/i.test(service) ? 'Anthropic' : 'OpenAI';
    }
    if (!parsedDate) { skip('bad-date'); return; }
    if (!provider) { skip('no-provider'); return; }
    if (!service) { skip('no-service'); return; }
    if (cost == null) { skip('no-cost'); return; }
    const chargeRaw = String(pick(row, 'chargeType') ?? '');
    const chargeType = chargeTypeOf(chargeRaw, cost);
    if (chargeType === 'credit' && cost > 0 && /credit|refund/i.test(chargeRaw)) cost = -cost;
    const granularity: CostEntry['granularity'] = periodEnd && daysBetween(parsedDate.date, periodEnd) >= 20 ? 'month'
      : parsedDate.timestamp ? 'hour' : 'day';
    let id = `imp-${now.getTime()}-${i}`; let n = 0;
    while (existingIds.has(id)) id = `imp-${now.getTime()}-${i}-${++n}`;
    existingIds.add(id);
    candidates.push({
      id, date: parsedDate.date, timestamp: parsedDate.timestamp, provider, service,
      quantity, unit, cost: clean(cost),
      currency: (String(pick(row, 'currency') ?? '').trim().toUpperCase() || opts.defaultCurrency?.trim().toUpperCase() || 'UNKNOWN'),
      owner: redact(String(pick(row, 'owner') ?? '')).trim(), tag: redact(String(pick(row, 'tag') ?? '')).trim(),
      resource: redact(String(pick(row, 'resource') ?? '')).trim() || undefined,
      externalId: String(pick(row, 'externalId') ?? '').trim() || undefined,
      chargeType, estimate: estimate || undefined, granularity, periodEnd,
      source, checkedAt: now.toISOString(),
    });
  });
  // Dedupe: exact re-imports dropped; distinct sub-rows (time/resource/id/cost)
  // kept and summed by metrics. >=3 truly identical rows in one file read as
  // hourly repeats and aggregate into one summed entry instead of vanishing.
  const groups = new Map<string, CostEntry[]>();
  for (const e of candidates) groups.set(fingerprint(e), [...(groups.get(fingerprint(e)) ?? []), e]);
  const out: CostEntry[] = []; let duplicates = 0, aggregated = 0;
  for (const [fp, group] of groups) {
    if (seen.has(fp)) { duplicates += group.length; continue; }
    if (group.length >= 3 && !group[0].externalId) {
      const agg = { ...group[0], cost: clean(group.reduce((s, e) => s + e.cost, 0)),
        quantity: group.every(e => e.quantity != null) ? clean(group.reduce((s, e) => s + (e.quantity ?? 0), 0)) : null,
        aggregatedCount: group.length };
      if (seen.has(fingerprint(agg))) { duplicates += group.length; continue; }
      seen.add(fingerprint(agg)); out.push(agg); aggregated += group.length;
    } else {
      out.push(group[0]); seen.add(fp); duplicates += group.length - 1;
    }
  }
  const nearDuplicates: string[] = [];
  const pool = [...existing.filter(e => !e.sample), ...out];
  for (const e of out) {
    const near = pool.find(o => o.id !== e.id && o.date === e.date && normProvider(o.provider) === normProvider(e.provider)
      && normService(o.service) === normService(e.service) && o.currency === e.currency
      && fingerprint(o) !== fingerprint(e)
      && ((e.cost !== 0 && Math.abs(o.cost - e.cost) / Math.abs(e.cost) <= 0.01) || (e.quantity != null && o.quantity === e.quantity)));
    if (near) nearDuplicates.push(`${e.date} ${e.provider}/${e.service} ${fmtMoney(e.cost)} ≈ existing ${fmtMoney(near.cost)} ${e.currency} (kept both)`);
  }
  return { entries: out, added: out.length, duplicates, skipped, secretFieldsDropped, aggregated, nearDuplicates, skipReasons, preset, mapping };
}
export function importText(text: string, existing: CostEntry[], source: string, now = new Date(), opts: ImportOptions = {}): ImportResult {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    let data: unknown;
    try { data = JSON.parse(t); } catch {
      return { entries: [], added: 0, duplicates: 0, skipped: 1, secretFieldsDropped: 0, aggregated: 0, nearDuplicates: [], skipReasons: { 'bad-json': 1 }, preset: 'generic', mapping: {} };
    }
    const preset = opts.preset && opts.preset !== 'auto' ? opts.preset : detectPreset([], t);
    return importRows(flatten(data, preset), existing, source, now, { ...opts, preset });
  }
  const rows = parseCsv(text);
  const pivoted = pivotWide(rows);
  return importRows(pivoted ?? rows, existing, source, now, pivoted ? { ...opts, preset: opts.preset ?? 'cost-explorer' } : opts);
}
export interface ImportPreview extends ImportResult { rowCount: number }
export const previewImport = (text: string, existing: CostEntry[], source: string, opts: ImportOptions = {}): ImportPreview => {
  const r = importText(text, existing, source, new Date(), opts);
  return { ...r, rowCount: r.added + r.duplicates + r.skipped };
};

// ---------- metrics ----------
const inScope = (es: CostEntry[], today?: string) => real(es).filter(e => !today || e.date <= today);
export const futureCount = (es: CostEntry[], today: string) => real(es).filter(e => e.date > today).length;
export function totalsByCurrency(es: CostEntry[], today?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of inScope(es, today)) out[e.currency] = clean((out[e.currency] ?? 0) + e.cost);
  return out;
}
export function grossNet(es: CostEntry[], today?: string): { currency: string; gross: number; credits: number; net: number }[] {
  const map = new Map<string, { gross: number; credits: number }>();
  for (const e of inScope(es, today)) {
    const g = map.get(e.currency) ?? { gross: 0, credits: 0 };
    if (e.cost < 0) g.credits = clean(g.credits + e.cost); else g.gross = clean(g.gross + e.cost);
    map.set(e.currency, g);
  }
  return [...map.entries()].map(([currency, g]) => ({ currency, ...g, net: clean(g.gross + g.credits) }));
}
export interface FxRates { base: string; rates: Record<string, number>; date: string; checkedAt: string }
export function parseFrankfurter(data: unknown, expectedBase = 'USD', now = new Date()): FxRates | null {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== 'object') return null;
  const base = String(d.base ?? '').toUpperCase();
  if (base !== expectedBase.toUpperCase()) return null; // wrong base: unknown, never mis-convert
  const raw = d.rates as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return null;
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) { const n = num(v); if (n != null && n > 0) rates[k.toUpperCase()] = n; }
  if (!Object.keys(rates).length) return null;
  return { base, rates, date: String(d.date ?? ''), checkedAt: now.toISOString() };
}
export const FRANKFURTER_URL = (base = 'USD') => `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(base)}`;
export function convertTotals(totals: Record<string, number>, rates: Record<string, number> | null, base: string): number | null {
  const p = convertTotalsPartial(totals, rates, base);
  return p.unconverted.length ? null : p.converted;
}
export function convertTotalsPartial(totals: Record<string, number>, rates: Record<string, number> | null, base: string):
  { converted: number | null; unconverted: { currency: string; amount: number }[] } {
  let sum = 0; let any = false; const unconverted: { currency: string; amount: number }[] = [];
  for (const [cur, amt] of Object.entries(totals)) {
    if (cur === base) { sum += amt; any = true; continue; }
    const r = rates?.[cur];
    if (!r || !Number.isFinite(r) || r <= 0) { unconverted.push({ currency: cur, amount: amt }); continue; }
    sum += amt / r; any = true;
  }
  return { converted: any ? clean(sum) : null, unconverted };
}
export interface TrendPoint { period: string; currency: string; cost: number }
export function trend(es: CostEntry[], granularity: 'day' | 'week', today?: string): TrendPoint[] {
  const map = new Map<string, TrendPoint>();
  for (const e of inScope(es, today)) {
    let period = e.date;
    if (granularity === 'week') { const dow = (new Date(e.date + 'T00:00:00Z').getUTCDay() + 6) % 7; period = addDays(e.date, -dow); }
    const k = JSON.stringify([period, e.currency]);
    const p = map.get(k) ?? { period, currency: e.currency, cost: 0 };
    p.cost = clean(p.cost + e.cost); map.set(k, p);
  }
  return [...map.values()].sort((a, b) => a.period.localeCompare(b.period) || a.currency.localeCompare(b.currency));
}
export const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export function breakdown(es: CostEntry[], dim: 'provider' | 'service' | 'owner' | 'tag', today?: string, query = ''):
  { key: string; currency: string; cost: number; entries: number }[] {
  const map = new Map<string, { key: string; currency: string; cost: number; entries: number }>();
  for (const e of inScope(es, today)) {
    const key = (dim === 'service' ? `${e.provider} / ${e.service}` : e[dim]) || '(unowned/untagged)';
    if (query && !key.toLowerCase().includes(query.toLowerCase())) continue;
    const k = JSON.stringify([key.toLowerCase(), e.currency]);
    const g = map.get(k) ?? { key, currency: e.currency, cost: 0, entries: 0 };
    g.cost = clean(g.cost + e.cost); g.entries++; map.set(k, g);
  }
  return [...map.values()].sort((a, b) => Math.abs(b.cost) - Math.abs(a.cost));
}
export function periodCompare(es: CostEntry[], start: string, end: string):
  { currency: string; current: number; previous: number; delta: number; pct: number | null }[] {
  const len = daysBetween(start, end) + 1;
  const prevEnd = addDays(start, -1), prevStart = addDays(prevEnd, -(len - 1));
  const cur: Record<string, number> = {}, prev: Record<string, number> = {};
  for (const e of real(es)) {
    if (e.date >= start && e.date <= end) cur[e.currency] = clean((cur[e.currency] ?? 0) + e.cost);
    else if (e.date >= prevStart && e.date <= prevEnd) prev[e.currency] = clean((prev[e.currency] ?? 0) + e.cost);
  }
  return [...new Set([...Object.keys(cur), ...Object.keys(prev)])].map(currency => {
    const current = cur[currency] ?? 0, previous = prev[currency] ?? 0;
    return { currency, current, previous, delta: clean(current - previous),
      pct: previous > 0 ? clean(((current - previous) / previous) * 100) : null };
  });
}
export function reconcile(es: CostEntry[], invoice: { provider: string; currency: string; start: string; end: string; total: number }):
  { computed: number; invoiceTotal: number; diff: number; pct: number | null; status: 'match' | 'mismatch' | 'unknown' } {
  const rows = real(es).filter(e => normProvider(e.provider) === normProvider(invoice.provider)
    && e.currency === invoice.currency.toUpperCase() && e.date >= invoice.start && e.date <= invoice.end);
  const computed = clean(rows.reduce((s, e) => s + e.cost, 0));
  const diff = clean(computed - invoice.total);
  if (!rows.length) return { computed, invoiceTotal: invoice.total, diff, pct: null, status: 'unknown' };
  return { computed, invoiceTotal: invoice.total, diff,
    pct: invoice.total !== 0 ? clean((diff / Math.abs(invoice.total)) * 100) : null,
    status: Math.abs(diff) <= Math.max(0.01, Math.abs(invoice.total) * 0.005) ? 'match' : 'mismatch' };
}

// ---------- anomalies ----------
export interface Anomaly {
  provider: string; service: string; currency: string; date: string; cost: number;
  baselineMedian: number | null; ratio: number | null; excess: number | null;
  kind: 'spike' | 'new-spend' | 'drop-to-zero'; entryIds: string[];
  quantity: number | null; unit: string; unitCost: number | null; baselineUnitCost: number | null;
  priceEffect: number | null; quantityEffect: number | null; key: string;
}
export function anomalies(es: CostEntry[], ratioThreshold = 2, opts: { today?: string; minExcess?: number } = {}): Anomaly[] {
  const minExcess = opts.minExcess ?? 1;
  const groups = new Map<string, { provider: string; service: string; currency: string; days: Map<string, CostEntry[]> }>();
  for (const e of inScope(es, opts.today)) {
    const k = JSON.stringify([normProvider(e.provider), normService(e.service), e.currency]);
    const g = groups.get(k) ?? { provider: e.provider, service: e.service, currency: e.currency, days: new Map() };
    g.days.set(e.date, [...(g.days.get(e.date) ?? []), e]); groups.set(k, g);
  }
  const out: Anomaly[] = [];
  for (const g of groups.values()) {
    const present = [...g.days.keys()].sort();
    const first = present[0];
    const last = opts.today ?? present[present.length - 1]; // today counts for spikes; drop needs a complete day
    if (last < first) continue;
    const grossOf = (date: string) => clean((g.days.get(date) ?? []).filter(e => e.cost > 0).reduce((s, e) => s + e.cost, 0));
    let dropped = false;
    for (let date = first; date <= last; date = addDays(date, 1)) {
      const priorDates = Array.from({ length: 14 }, (_, i) => addDays(date, -(i + 1))).filter(d => d >= first);
      if (priorDates.length < 5) continue;
      const med = median(priorDates.map(grossOf))!; // credits never lower the baseline
      const cost = grossOf(date);
      const rows = g.days.get(date) ?? [];
      const qty = rows.every(e => e.quantity != null) && rows.length ? clean(rows.reduce((s, e) => s + (e.quantity ?? 0), 0)) : null;
      const unit = rows.find(e => e.unit)?.unit ?? '';
      const priorQty = priorDates.map(d => { const r = g.days.get(d) ?? []; return r.length && r.every(e => e.quantity != null) ? r.reduce((s, e) => s + (e.quantity ?? 0), 0) : null; }).filter((x): x is number => x != null);
      const baseQty = priorQty.length >= 3 ? median(priorQty) : null;
      const unitCost = qty != null && qty > 0 ? cost / qty : null;
      const baseUnit = baseQty != null && baseQty > 0 && med > 0 ? med / baseQty : null;
      const base = { provider: g.provider, service: g.service, currency: g.currency, date, cost,
        entryIds: rows.map(e => e.id), quantity: qty, unit, unitCost, baselineUnitCost: baseUnit,
        priceEffect: unitCost != null && baseUnit != null && qty != null ? clean(qty * (unitCost - baseUnit)) : null,
        quantityEffect: baseUnit != null && qty != null && baseQty != null ? clean((qty - baseQty) * baseUnit) : null,
        key: `${normProvider(g.provider)}|${normService(g.service)}|${g.currency}|${date}` };
      if (cost === 0 && med >= minExcess && med > 0 && (!opts.today || date < opts.today)) {
        if (!dropped) out.push({ ...base, baselineMedian: med, ratio: 0, excess: clean(-med), kind: 'drop-to-zero' });
        dropped = true; continue;
      }
      if (cost > 0) dropped = false;
      if (med <= 0) { if (cost >= minExcess) out.push({ ...base, baselineMedian: med, ratio: null, excess: null, kind: 'new-spend' }); continue; }
      const ratio = cost / med;
      if (ratio >= ratioThreshold && cost - med >= minExcess)
        out.push({ ...base, baselineMedian: med, ratio: clean(ratio), excess: clean(cost - med), kind: 'spike' });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- projection / budgets ----------
export interface Projection {
  currency: string; monthToDate: number; coveredDays: number; daysInMonth: number;
  dailyRate: number | null; projected: number | null; confidence: 'ok' | 'low' | 'unknown';
  futureDated: number; stale: boolean; lastDate: string | null; excludedFromRunRate: number; monthlyRow: boolean;
}
export function projection(es: CostEntry[], currency: string, today: string, match?: (e: CostEntry) => boolean): Projection {
  const ym = today.slice(0, 7);
  const daysInMonth = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const rows = real(es).filter(e => e.currency === currency && e.date.startsWith(ym) && (!match || match(e)));
  const future = rows.filter(e => e.date > today);
  const past = rows.filter(e => e.date <= today);
  const mtd = clean(past.reduce((s, e) => s + e.cost, 0));
  const base: Projection = { currency, monthToDate: mtd, coveredDays: 0, daysInMonth, dailyRate: null,
    projected: null, confidence: 'unknown', futureDated: future.length, stale: false,
    lastDate: past.length ? past.map(e => e.date).sort().at(-1)! : null, excludedFromRunRate: 0, monthlyRow: false };
  if (!past.length) return base;
  const monthly = past.filter(e => e.granularity === 'month');
  const daily = past.filter(e => e.granularity !== 'month');
  base.monthlyRow = monthly.length > 0;
  base.coveredDays = new Set(daily.map(e => e.date)).size; // distinct elapsed days with data
  const stale = base.lastDate! < addDays(today, -7) && +today.slice(8, 10) < daysInMonth;
  base.stale = stale;
  if (!daily.length) { // single monthly row: already the month, never run-rate x31
    return { ...base, coveredDays: daysInMonth, projected: mtd, confidence: 'low' };
  }
  const recurring = daily.filter(e => e.chargeType !== 'oneoff' && e.chargeType !== 'credit' && e.cost >= 0);
  const excluded = clean(past.reduce((s, e) => s + e.cost, 0) - recurring.reduce((s, e) => s + e.cost, 0)
    - monthly.reduce((s, e) => s + e.cost, 0));
  base.excludedFromRunRate = excluded;
  if (stale) return base; // stale data: projection unknown, never ok
  const recurringDays = new Set(recurring.map(e => e.date)).size || base.coveredDays;
  const rate = recurring.reduce((s, e) => s + e.cost, 0) / recurringDays;
  const elapsed = Math.min(+today.slice(8, 10), daysInMonth);
  return { ...base, dailyRate: clean(rate),
    projected: clean(mtd + rate * Math.max(0, daysInMonth - elapsed)),
    confidence: base.coveredDays >= 7 ? 'ok' : 'low' };
}
export interface BudgetStatus {
  budget: Budget; spent: number; pct: number | null; projected: number | null;
  status: 'ok' | 'warn' | 'over' | 'projected-over' | 'unknown'; reason?: string; currencyMismatch?: string[];
}
export function validateBudget(b: Partial<Budget>): string | null {
  if (!b.provider?.trim()) return 'Budget needs a provider.';
  if (!(Number(b.monthlyLimit) > 0) || !Number.isFinite(Number(b.monthlyLimit))) return 'Budget limit must be a positive number.';
  if (!(Number(b.alertPct) >= 0 && Number(b.alertPct) <= 100)) return 'Alert % must be 0-100.';
  if (!/^[A-Za-z]{3}$/.test(b.currency ?? '')) return 'Budget currency must be a 3-letter code.';
  return null;
}
export function budgetStatus(es: CostEntry[], b: Budget, today: string): BudgetStatus {
  const match = (e: CostEntry) => normProvider(e.provider) === normProvider(b.provider)
    && (!b.service || normService(e.service) === normService(b.service));
  const p = projection(es, b.currency, today, match);
  const unknown = (reason: string, extra: Partial<BudgetStatus> = {}): BudgetStatus =>
    ({ budget: b, spent: p.monthToDate, pct: null, projected: p.projected, status: 'unknown', reason, ...extra });
  if (validateBudget(b)) return unknown('invalid budget');
  const matching = real(es).filter(match);
  const thisMonth = matching.filter(e => e.currency === b.currency && e.date.startsWith(today.slice(0, 7)) && e.date <= today);
  if (!thisMonth.length) {
    const otherCurrencies = [...new Set(matching.filter(e => e.currency !== b.currency).map(e => e.currency))];
    return otherCurrencies.length
      ? unknown(`data is in ${otherCurrencies.join(', ')}, budget in ${b.currency}`, { currencyMismatch: otherCurrencies })
      : unknown('no matching data this month');
  }
  const pct = clean((p.monthToDate / b.monthlyLimit) * 100);
  if (p.monthToDate > b.monthlyLimit) return { budget: b, spent: p.monthToDate, pct, projected: p.projected, status: 'over' };
  if (p.stale) return { ...unknown('data stale (>7 days old)'), pct };
  const status = p.projected != null && p.projected > b.monthlyLimit ? 'projected-over'
    : pct >= b.alertPct ? 'warn' : 'ok';
  return { budget: b, spent: p.monthToDate, pct, projected: p.projected, status };
}
export interface Mover { provider: string; service: string; currency: string; last7: number; prior7: number; delta: number; pct: number | null }
export function topMovers(es: CostEntry[], today: string): Mover[] {
  const map = new Map<string, Mover>();
  for (const e of real(es)) {
    if (e.date > today) continue;
    const k = JSON.stringify([normProvider(e.provider), normService(e.service), e.currency]);
    const m = map.get(k) ?? { provider: e.provider, service: e.service, currency: e.currency, last7: 0, prior7: 0, delta: 0, pct: null };
    if (e.date > addDays(today, -7)) m.last7 = clean(m.last7 + e.cost);
    else if (e.date > addDays(today, -14)) m.prior7 = clean(m.prior7 + e.cost);
    map.set(k, m);
  }
  return [...map.values()].map(m => ({ ...m, delta: clean(m.last7 - m.prior7),
    pct: m.prior7 > 0 ? clean(((m.last7 - m.prior7) / m.prior7) * 100) : null }))
    .filter(m => m.last7 !== 0 || m.prior7 !== 0).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}
export interface UnitChange { provider: string; service: string; unit: string; currency: string; earlyUnitCost: number; lateUnitCost: number; pct: number }
export function unitCostChanges(es: CostEntry[], thresholdPct = 20): UnitChange[] {
  const groups = new Map<string, CostEntry[]>();
  for (const e of real(es)) if (e.quantity != null && e.quantity > 0 && e.unit && e.cost > 0) {
    const k = JSON.stringify([normProvider(e.provider), normService(e.service), normUnit(e.unit), e.currency]);
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const out: UnitChange[] = [];
  for (const rows of groups.values()) {
    if (rows.length < 4) continue;
    const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    const half = Math.floor(sorted.length / 2);
    const early = median(sorted.slice(0, half).map(e => e.cost / e.quantity!))!;
    const late = median(sorted.slice(half).map(e => e.cost / e.quantity!))!;
    if (early <= 0) continue;
    const pct = clean(((late - early) / early) * 100);
    if (Math.abs(pct) >= thresholdPct) out.push({ provider: rows[0].provider, service: rows[0].service,
      unit: rows[0].unit, currency: rows[0].currency, earlyUnitCost: early, lateUnitCost: late, pct });
  }
  return out.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
}
export function untagged(es: CostEntry[], today?: string): { currency: string; untaggedCost: number; total: number; gross: number; pct: number | null }[] {
  const gn = grossNet(es, today); const un: Record<string, number> = {};
  for (const e of inScope(es, today)) if (!e.owner && !e.tag && e.cost > 0) un[e.currency] = clean((un[e.currency] ?? 0) + e.cost);
  return gn.map(g => ({ currency: g.currency, untaggedCost: un[g.currency] ?? 0, total: g.net, gross: g.gross,
    pct: g.gross > 0 ? clean(((un[g.currency] ?? 0) / g.gross) * 100) : null }));
}

// ---------- live list-price checks (list != billed; failure = unknown) ----------
export const AZURE_PRICES_URL = (service: string) =>
  `https://prices.azure.com/api/retail/prices?$filter=${encodeURIComponent(`serviceName eq '${service.replace(/'/g, "''")}' and priceType eq 'Consumption'`)}`;
export interface ListPrice { name: string; price: number; unit: string; currency: string; source: string }
export function parseAzurePrices(data: unknown): ListPrice[] | null {
  const items = (data as Record<string, unknown>)?.Items;
  if (!Array.isArray(items)) return null;
  return items.slice(0, 20).map(raw => { const i = raw as Record<string, unknown>; return {
    name: String(i.meterName ?? i.skuName ?? i.productName ?? 'unknown'),
    price: num(i.retailPrice) ?? NaN, unit: String(i.unitOfMeasure ?? ''), currency: String(i.currencyCode ?? ''),
    source: 'Azure Retail Prices (list, not billed)' }; }).filter(p => Number.isFinite(p.price));
}
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export function parseOpenRouterPrices(data: unknown, query = ''): ListPrice[] | null {
  const models = (data as Record<string, unknown>)?.data;
  if (!Array.isArray(models)) return null;
  return models.filter(m => !query || String((m as Record<string, unknown>).id ?? '').toLowerCase().includes(query.toLowerCase()))
    .slice(0, 20).map(raw => { const m = raw as Record<string, unknown>; const pricing = (m.pricing ?? {}) as Record<string, unknown>;
      const prompt = num(pricing.prompt);
      return { name: String(m.id ?? 'unknown'), price: prompt == null ? NaN : clean(prompt * 1e6),
        unit: '1M input tokens', currency: 'USD', source: 'OpenRouter list (not billed)' }; })
    .filter(p => Number.isFinite(p.price));
}

// ---------- sample / manual / backup / export ----------
export function sampleEntries(today = new Date()): CostEntry[] {
  const out: CostEntry[] = [];
  for (let i = 13; i >= 0; i--) {
    const date = localYmd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i));
    out.push({ id: `sample-aws-${i}`, date, provider: 'AWS', service: 'EC2', quantity: 24, unit: 'hours', cost: i === 1 ? 96 : 24, currency: 'USD', owner: 'platform', tag: 'prod', sample: true, source: 'SAMPLE' });
    out.push({ id: `sample-api-${i}`, date, provider: 'OpenAI', service: 'gpt-model', quantity: 100000, unit: 'tokens', cost: 12, currency: 'USD', owner: '', tag: '', sample: true, source: 'SAMPLE' });
  }
  return out;
}
export const sampleBudget = (): Budget => ({ id: 'sample-budget', provider: 'AWS', service: '', monthlyLimit: 500, currency: 'USD', alertPct: 80, sample: true });
export const purgeSample = (es: CostEntry[]) => es.filter(e => !e.sample);
export const purgeSampleBudgets = (bs: Budget[]) => bs.filter(b => !b.sample && b.id !== 'sample-budget');

export function validateEntry(e: Partial<CostEntry>): string | null {
  if (!e.date || !validDate(e.date)) return 'Valid date required.';
  if (!e.provider?.trim()) return 'Provider required.';
  if (!e.service?.trim()) return 'Service required.';
  if (e.cost == null || (e.cost as unknown) === '' || !Number.isFinite(Number(e.cost))) return 'Numeric cost required (empty is not zero).';
  if (e.quantity != null && !Number.isFinite(Number(e.quantity))) return 'Quantity must be numeric or blank.';
  return null;
}
export function addOrUpdateEntry(es: CostEntry[], entry: CostEntry, editId: string | null):
  { entries: CostEntry[]; error?: string } {
  const err = validateEntry(entry); if (err) return { entries: es, error: err };
  if (editId && es.find(e => e.id === editId)?.sample) return { entries: es, error: 'SAMPLE rows cannot be edited into real data — add a real entry instead.' };
  const dup = es.find(e => !e.sample && e.id !== editId && fingerprint(e) === fingerprint(entry));
  if (dup) return { entries: es, error: `Duplicate of existing ${dup.date} ${dup.provider}/${dup.service} entry — not added twice.` };
  const ids = new Set(es.map(e => e.id));
  let id = entry.id; let n = 0;
  if (!editId) while (ids.has(id)) id = `${entry.id}-${++n}`;
  const cleanEntry = { ...entry, id: editId ?? id, sample: false };
  return { entries: editId ? es.map(e => e.id === editId ? cleanEntry : e) : [...purgeSample(es), cleanEntry] };
}
export function makeBackup(entries: CostEntry[], budgets: Budget[]) {
  return JSON.stringify({ format: 'costwatcher-backup', version: 2, exportedAt: new Date().toISOString(),
    entries: purgeSample(entries), budgets: purgeSampleBudgets(budgets) }, null, 2);
}
export function parseBackup(text: string): { entries: CostEntry[]; budgets: Budget[] } | null {
  let d: Record<string, unknown>; try { d = JSON.parse(text); } catch { return null; }
  if (d.format !== 'costwatcher-backup' || !Array.isArray(d.entries)) return null;
  const entries: CostEntry[] = []; const seen = new Set<string>(); const ids = new Set<string>();
  for (const raw of d.entries as Record<string, unknown>[]) {
    const cleanRow: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) if (!SECRET_KEY.test(k)) cleanRow[k] = v;
    const date = validDate(String(cleanRow.date ?? '')); const cost = num(cleanRow.cost);
    if (!date || cost == null || !cleanRow.provider || !cleanRow.service) continue;
    if (cleanRow.sample === true) continue; // sample never restored as data
    let id = String(cleanRow.id ?? `bk-${entries.length}`); let n = 0;
    while (ids.has(id)) id = `${String(cleanRow.id ?? 'bk')}-${++n}`;
    ids.add(id);
    const e: CostEntry = { id, date, provider: redact(String(cleanRow.provider)), service: redact(String(cleanRow.service)),
      quantity: num(cleanRow.quantity), unit: String(cleanRow.unit ?? ''), cost: clean(cost),
      currency: String(cleanRow.currency ?? 'UNKNOWN').toUpperCase(),
      owner: redact(String(cleanRow.owner ?? '')), tag: redact(String(cleanRow.tag ?? '')),
      timestamp: cleanRow.timestamp ? String(cleanRow.timestamp) : undefined,
      resource: cleanRow.resource ? redact(String(cleanRow.resource)) : undefined,
      externalId: cleanRow.externalId ? String(cleanRow.externalId) : undefined,
      chargeType: (['usage', 'credit', 'oneoff', 'tax', 'unknown'].includes(String(cleanRow.chargeType)) ? cleanRow.chargeType : undefined) as CostEntry['chargeType'],
      estimate: cleanRow.estimate === true || undefined,
      granularity: (['day', 'hour', 'month', 'period'].includes(String(cleanRow.granularity)) ? cleanRow.granularity : undefined) as CostEntry['granularity'],
      source: cleanRow.source ? String(cleanRow.source) : 'backup',
      checkedAt: cleanRow.checkedAt ? String(cleanRow.checkedAt) : undefined };
    const fp = fingerprint(e); if (seen.has(fp)) continue; seen.add(fp); entries.push(e);
  }
  const budgets = (Array.isArray(d.budgets) ? d.budgets : [])
    .filter((b): b is Budget => !!b && typeof b === 'object' && !(b as Budget).sample && (b as Budget).id !== 'sample-budget'
      && !validateBudget(b as Budget))
    .map(b => ({ ...b, currency: b.currency.toUpperCase() }));
  return { entries, budgets };
}
export function mergeBackup(existing: CostEntry[], existingBudgets: Budget[], back: { entries: CostEntry[]; budgets: Budget[] }) {
  const seen = new Set(existing.filter(e => !e.sample).map(fingerprint));
  const ids = new Set(existing.map(e => e.id));
  const added: CostEntry[] = [];
  for (const e of back.entries) {
    if (seen.has(fingerprint(e))) continue;
    let id = e.id; let n = 0; while (ids.has(id)) id = `${e.id}-m${++n}`;
    ids.add(id); seen.add(fingerprint(e)); added.push({ ...e, id });
  }
  const budgetKey = (b: Budget) => JSON.stringify([normProvider(b.provider), normService(b.service), b.currency, b.monthlyLimit]);
  const seenB = new Set(existingBudgets.map(budgetKey));
  const addedBudgets = back.budgets.filter(b => !seenB.has(budgetKey(b)));
  return { entries: [...purgeSample(existing), ...added], budgets: [...purgeSampleBudgets(existingBudgets), ...addedBudgets],
    addedEntries: added.length, addedBudgets: addedBudgets.length };
}
export function exportCsv(es: CostEntry[]): string {
  const head = 'date,provider,service,quantity,unit,cost,currency,owner,tag,charge_type,estimate,resource,source,checked_at';
  return [head, ...real(es).map(e => [e.date, e.provider, e.service, e.quantity ?? '', e.unit, e.cost, e.currency,
    e.owner, e.tag, e.chargeType ?? '', e.estimate ? 'ESTIMATE' : '', e.resource ?? '', e.source ?? '', e.checkedAt ?? ''].map(csvCell).join(','))].join('\n');
}
export function exportReport(es: CostEntry[], budgets: Budget[], today: string): string {
  const totals = totalsByCurrency(es, today); const an = anomalies(es, 2, { today });
  const mv = topMovers(es, today); const uc = unitCostChanges(es);
  const lines = ['# CostWatcher report', '', `Generated ${today}. Real entries only${hasSample(es) ? ' (SAMPLE data present in app, excluded here)' : ''}. Future-dated excluded: ${futureCount(es, today)}.`, '', '## Totals by currency (gross / credits / net)'];
  const gn = grossNet(es, today);
  if (!gn.length) lines.push('- No real cost data yet (unknown, not zero).');
  for (const g of gn) { const p = projection(es, g.currency, today);
    lines.push(`- ${g.currency}: gross ${fmtMoney(g.gross)}, credits ${fmtMoney(g.credits)}, net ${fmtMoney(g.net)}; month-to-date ${fmtMoney(p.monthToDate)}; projected month-end ${p.projected == null ? 'unknown' : fmtMoney(p.projected)} (${p.confidence}${p.stale ? ', stale data' : ''}, ${p.coveredDays} distinct days covered)`); }
  lines.push('', '## Budgets');
  const realBudgets = purgeSampleBudgets(budgets);
  if (!realBudgets.length) lines.push('- No budgets set.');
  for (const b of realBudgets) { const s = budgetStatus(es, b, today);
    lines.push(`- ${escMd(b.provider)}${b.service ? ' / ' + escMd(b.service) : ''}: ${fmtMoney(s.spent)} / ${fmtMoney(b.monthlyLimit)} ${b.currency} (${s.pct == null ? 'unknown' : fmtMoney(s.pct) + '%'}) — ${s.status}${s.reason ? ` (${escMd(s.reason)})` : ''}, projected ${s.projected == null ? 'unknown' : fmtMoney(s.projected)}`); }
  lines.push('', '## Anomalies');
  if (!an.length) lines.push('- None detected (needs 5+ calendar days of history per service).');
  for (const a of an) lines.push(`- ${a.date} ${escMd(a.provider)}/${escMd(a.service)}: ${fmtMoney(a.cost)} ${a.currency} vs median ${a.baselineMedian == null ? 'unknown' : fmtMoney(a.baselineMedian)} (${a.kind}${a.ratio ? `, ${fmtMoney(a.ratio)}x` : ''})${a.priceEffect != null ? `; price effect ${fmtMoney(a.priceEffect)}, quantity effect ${a.quantityEffect == null ? 'unknown' : fmtMoney(a.quantityEffect)}` : ''}`);
  lines.push('', '## Top movers (7d vs prior 7d)');
  for (const m of mv.slice(0, 10)) lines.push(`- ${escMd(m.provider)}/${escMd(m.service)}: ${fmtMoney(m.prior7)} -> ${fmtMoney(m.last7)} ${m.currency} (${m.pct == null ? 'new/unknown base' : fmtMoney(m.pct) + '%'})`);
  lines.push('', '## Unit-cost changes');
  if (!uc.length) lines.push('- None above threshold.');
  for (const u of uc) lines.push(`- ${escMd(u.provider)}/${escMd(u.service)} per ${escMd(u.unit)}: ${u.earlyUnitCost} -> ${u.lateUnitCost} ${u.currency} (${fmtMoney(u.pct)}%)`);
  lines.push('', '## Untagged / unowned (share of gross)');
  for (const u of untagged(es, today)) lines.push(`- ${u.currency}: ${fmtMoney(u.untaggedCost)} of gross ${fmtMoney(u.gross)} (${u.pct == null ? 'unknown' : fmtMoney(u.pct) + '%'})`);
  return lines.join('\n');
}
export function budgetIcs(budgets: Budget[], today: string): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const stamp = today.replace(/-/g, '') + 'T090000Z';
  const events = purgeSampleBudgets(budgets).map((b, i) => ['BEGIN:VEVENT', `UID:costwatcher-budget-${i}@local`, `DTSTAMP:${stamp}`,
    `DTSTART:${today.slice(0, 8)}28T090000Z`, 'RRULE:FREQ=MONTHLY',
    `SUMMARY:${esc(`CostWatcher budget review: ${b.provider}${b.service ? ' / ' + b.service : ''} (${b.monthlyLimit} ${b.currency}/mo)`)}`, 'END:VEVENT'].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CostWatcher//EN', ...events, 'END:VCALENDAR'].join('\r\n');
}
