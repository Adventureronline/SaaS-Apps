export type Row = {
  id: string;
  date: string; // YYYY-MM-DD (first of month for monthly bills)
  provider: string;
  service: string;
  resource: string;
  amount: number;
  currency: string;
  team: string;
  product: string;
  env: string;
  utilization: number | null;
  tags: string;
  sample?: boolean;
  /** Internal dedupe discriminator (line-item id / timestamp / meter / SKU…)
   *  so legit identical hourly CUR lines are not dropped as duplicates. */
  ref?: string;
};

export const uid = () => Math.random().toString(36).slice(2, 9);

/** First-of-month date string `offset` months from `base` (0 = this month). */
export function monthStart(base: Date, offset: number): string {
  const d = new Date(base.getFullYear(), base.getMonth() + offset, 1);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-01`;
}

/**
 * Realistic SAMPLE bill: 14 rows over the last 3 months, always relative to
 * today so it never goes stale. Latest month is itemised (8 resources);
 * the two earlier months are provider account totals, the way a real
 * console export summarises history. Every row is labelled sample:true.
 */
export function makeSample(now: Date = new Date()): Row[] {
  const cur = monthStart(now, 0);
  const prev = monthStart(now, -1);
  const old = monthStart(now, -2);
  const r = (p: Partial<Row> & Pick<Row, 'date' | 'provider' | 'service' | 'resource' | 'amount'>): Row => ({
    id: uid(), currency: 'USD', team: '', product: '', env: '',
    utilization: null, tags: '', sample: true, ...p,
  });
  return [
    r({ date: cur, provider: 'AWS', service: 'EC2', resource: 'api-prod-1', amount: 1240, team: 'Platform', product: 'Core API', env: 'prod', utilization: 72, tags: 'team=platform;env=prod' }),
    r({ date: cur, provider: 'AWS', service: 'RDS', resource: 'db-prod', amount: 860, team: 'Platform', product: 'Core API', env: 'prod', utilization: 64, tags: 'team=platform;env=prod' }),
    r({ date: cur, provider: 'AWS', service: 'EC2', resource: 'old-worker', amount: 420, utilization: 3 }),
    r({ date: cur, provider: 'GCP', service: 'Compute Engine', resource: 'ml-train', amount: 980, team: 'Data', product: 'ML Pipeline', env: 'dev', utilization: 18, tags: 'team=data;env=dev' }),
    r({ date: cur, provider: 'Azure', service: 'Storage', resource: 'backups', amount: 210, currency: 'EUR', team: 'Ops', product: 'Backup', env: 'prod', tags: 'team=ops;env=prod' }),
    r({ date: cur, provider: 'AWS', service: 'S3', resource: 'assets-cdn', amount: 145, team: 'Web', product: 'Storefront', env: 'prod', tags: 'team=web;env=prod' }),
    r({ date: cur, provider: 'AWS', service: 'Lambda', resource: 'checkout-fn', amount: 96, team: 'Payments', product: 'Checkout', env: 'prod', utilization: 41, tags: 'team=payments;env=prod' }),
    r({ date: cur, provider: 'GCP', service: 'BigQuery', resource: 'analytics-warehouse', amount: 530, team: 'Data', product: 'Analytics', env: 'prod', utilization: 58, tags: 'team=data;env=prod' }),
    r({ date: prev, provider: 'AWS', service: 'Account total', resource: 'AWS — all services (sample aggregate)', amount: 2590, team: 'Platform', product: 'Core API', env: 'prod' }),
    r({ date: prev, provider: 'GCP', service: 'Account total', resource: 'GCP — all services (sample aggregate)', amount: 1380, team: 'Data', product: 'ML Pipeline', env: 'prod' }),
    r({ date: prev, provider: 'Azure', service: 'Account total', resource: 'Azure — all services (sample aggregate)', amount: 198, currency: 'EUR', team: 'Ops', product: 'Backup', env: 'prod' }),
    r({ date: old, provider: 'AWS', service: 'Account total', resource: 'AWS — all services (sample aggregate)', amount: 2410, team: 'Platform', product: 'Core API', env: 'prod' }),
    r({ date: old, provider: 'GCP', service: 'Account total', resource: 'GCP — all services (sample aggregate)', amount: 1215, team: 'Data', product: 'ML Pipeline', env: 'prod' }),
    r({ date: old, provider: 'Azure', service: 'Account total', resource: 'Azure — all services (sample aggregate)', amount: 186, currency: 'EUR', team: 'Ops', product: 'Backup', env: 'prod' }),
  ];
}

/** Back-compat snapshot; prefer makeSample() so months stay relative. */
export const sample: Row[] = makeSample();

/* ---------------- CSV parsing ---------------- */

/** Split CSV text into records, honouring quoted fields, "" escapes,
 *  embedded commas/newlines, CRLF and a UTF-8 BOM. */
export function splitCSV(text: string, delimiter = ','): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field.trim() === '') {
      inQuotes = true;
      field = '';
    } else if (ch === delimiter) {
      record.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      record.push(field.trim());
      field = '';
      if (record.some(c => c !== '')) records.push(record);
      record = [];
    } else field += ch;
  }
  record.push(field.trim());
  if (record.some(c => c !== '')) records.push(record);
  return records;
}

function detectDelimiter(headerLine: string): string {
  const counts = [',', ';', '\t'].map(d => [d, headerLine.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

/** Normalise a header from any real export shape to snake_case:
 *  lineItem/UnblendedCost, line_item_unblended_cost, CostInBillingCurrency,
 *  service.description, invoice.month, resourceTags/user:team … */
export const normHeader = (h: string) =>
  h.replace(/^\uFEFF/, '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')   // SKUDescription -> SKU_Description
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')       // lineItem -> line_Item
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/** Parse a bill amount. Null for anything that is not a positive, finite
 *  charge: blanks, text, zero, negatives / (accounting credits), NaN.
 *  Accepts $1,240.50, 1240.5 and 1.240,50 style decimals. */
export function parseAmount(raw: string): number | null {
  if (!raw) return null;
  let s = raw.trim();
  if (/^\(.*\)$/.test(s)) return null; // accounting negative = credit, not a charge
  s = s.replace(/[$€£₹¥\s]/g, '')
    .replace(/^(USD|EUR|GBP|INR|JPY|AUD|CAD)/i, '')
    .replace(/(USD|EUR|GBP|INR|JPY|AUD|CAD)$/i, '');
  if (/^[+-]?[\d.]+[eE][+-]?\d+$/.test(s)) { // CUR tiny charges: 1.23E-4
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (!s || !/^[+-]?[\d.,]+$/.test(s)) return null;
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseUtilization(raw: string): number | null {
  if (!raw) return null;
  const n = Number(raw.trim().replace(/%$/, ''));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

const CURRENCY_SYMBOLS: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '¥': 'JPY' };
export function parseCurrency(raw: string): string {
  const s = (raw || '').trim();
  if (CURRENCY_SYMBOLS[s]) return CURRENCY_SYMBOLS[s];
  const code = s.toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : 'USD';
}

/** Normalise a bill date to YYYY-MM-DD; null when unparseable. */
export function parseDate(raw: string): string | null {
  const s = (raw || '').trim();
  let m = s.match(/^(\d{4})(\d{2})$/); // GCP invoice.month: 202612
  if (m) return validDate(+m[1], +m[2], 1);
  m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (m) return validDate(+m[1], +m[2], m[3] ? +m[3] : 1);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // MM/DD/YYYY (US console exports)
  if (m) return validDate(+m[3], +m[1], +m[2]);
  m = s.match(/^(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?$/);
  if (m) return validDate(+m[1], +m[2], m[3] ? +m[3] : 1);
  return null;
}
function validDate(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export type ImportReport = { rows: Row[]; skipped: number; duplicates: number };

export function rowKey(r: Row): string {
  return [r.date, r.provider, r.service, r.resource, r.amount.toFixed(6), r.currency, r.team, r.product, r.env, r.ref ?? '']
    .map(x => String(x).trim().toLowerCase()).join('|');
}

/** Drop exact-duplicate bill lines, keeping the first occurrence. */
export function dedupeRows(rows: Row[]): { rows: Row[]; duplicates: number } {
  const seen = new Set<string>();
  const out: Row[] = [];
  let duplicates = 0;
  for (const r of rows) {
    const k = rowKey(r);
    if (seen.has(k)) { duplicates++; continue; }
    seen.add(k);
    out.push(r);
  }
  return { rows: out, duplicates };
}

/** Owner value from a tags/labels cell: `team=core;env=prod`, JSON object
 *  `{"team":"core"}` (Azure/GCP), or JSON array `[{"key":"team","value":"core"}]`. */
export function tagValue(tags: string, key: string): string {
  if (!tags) return '';
  const t = tags.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const parsed = JSON.parse(t);
      if (Array.isArray(parsed)) {
        const hit = parsed.find(x => x && String(x.key ?? x.Key ?? '').toLowerCase() === key);
        if (hit) return String(hit.value ?? hit.Value ?? '').trim();
      } else if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (k.toLowerCase() === key) return String(v).trim();
        }
      }
      return '';
    } catch { /* fall through to key=value parsing */ }
  }
  const m = t.match(new RegExp(key + '\\s*[=:]\\s*([^;|,]+)', 'i'));
  return m ? m[1].trim() : '';
}

/** GCP credits: cost is pre-credit, so net = cost + credits (credits <= 0).
 *  Accepts a numeric total or a JSON array of {amount} objects. */
export function parseCredits(raw: string): number {
  if (!raw) return 0;
  const t = raw.trim();
  if (t.startsWith('[')) {
    try {
      const arr = JSON.parse(t);
      if (Array.isArray(arr)) {
        return arr.reduce((sum, x) => {
          const n = Number(x?.amount);
          return Number.isFinite(n) ? sum + n : sum;
        }, 0);
      }
    } catch { return 0; }
    return 0;
  }
  const n = Number(t.replace(/[$€£₹¥,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function normalizeProvider(raw: string, headers: string[]): string {
  const v = (raw || '').trim();
  if (/amazon|aws/i.test(v)) return 'AWS';
  if (/google|gcp/i.test(v)) return 'GCP';
  if (/microsoft|azure/i.test(v)) return 'Azure';
  if (v) return v;
  // No provider column: infer from the export's header signature.
  if (headers.some(h => h.startsWith('line_item_') || h.startsWith('resource_tags_') || h === 'product_product_name')) return 'AWS';
  if (headers.some(h => ['service_description', 'sku_description', 'invoice_month', 'usage_start_time'].includes(h))) return 'GCP';
  if (headers.some(h => ['cost_in_billing_currency', 'meter_category', 'billing_currency', 'consumed_service'].includes(h))) return 'Azure';
  return 'Unknown';
}

export function parseCSVWithReport(text: string): ImportReport {
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] || '';
  const records = splitCSV(text, detectDelimiter(firstLine));
  if (records.length < 2) return { rows: [], skipped: 0, duplicates: 0 };
  const h = records[0].map(normHeader);
  const get = (v: string[], ...ks: string[]) => {
    for (const k of ks) { const i = h.indexOf(k); if (i >= 0 && v[i]) return v[i]; }
    return '';
  };
  // Per-tag columns: resourceTags/user:team, costCategory/Team, label_team…
  const tagColumn = (v: string[], key: string) => {
    const suffixes = key === 'env' ? ['env', 'environment'] : [key];
    for (let i = 0; i < h.length; i++) {
      if (!v[i]) continue;
      if (suffixes.some(suf =>
        h[i] === `resource_tags_user_${suf}` || h[i] === `cost_category_${suf}` ||
        h[i] === `label_${suf}` || h[i] === `labels_${suf}` ||
        h[i] === `tag_${suf}` || h[i] === `tags_${suf}`)) return v[i];
    }
    return '';
  };
  let skipped = 0;
  const parsed: Row[] = [];
  for (const v of records.slice(1)) {
    // Real export shapes: AWS CUR (legacy + snake_case), GCP BigQuery
    // billing export, Azure Cost Management, FOCUS. Prefer the billing-
    // currency cost; cost_in_usd is only a fallback (and forces USD).
    let amount = parseAmount(get(v,
      'line_item_unblended_cost', 'unblended_cost', 'cost_in_billing_currency',
      'billed_cost', 'pre_tax_cost', 'amount', 'cost', 'total', 'charge', 'charges',
      'cost_usd', 'amount_usd'));
    const usdOnly = amount !== null &&
      !get(v, 'line_item_unblended_cost', 'unblended_cost', 'cost_in_billing_currency', 'billed_cost', 'pre_tax_cost', 'amount', 'cost', 'total') &&
      !!get(v, 'cost_in_usd', 'cost_usd', 'amount_usd');
    if (amount === null) amount = parseAmount(get(v, 'cost_in_usd'));
    const rawDate = get(v,
      'line_item_usage_start_date', 'usage_start_time', 'usage_start', 'date',
      'charge_period_start', 'billing_date', 'invoice_month', 'month',
      'billing_period', 'billing_period_start_date', 'bill_billing_period_start_date', 'usage_date');
    const date = parseDate(rawDate);
    if (amount === null || date === null) { skipped++; continue; }
    // GCP: cost is before credits — net them so totals match the invoice.
    const credits = parseCredits(get(v, 'credits_total', 'total_credits', 'discount_credits', 'credits'));
    if (credits) {
      amount = amount + credits;
      if (!(amount > 0)) { skipped++; continue; }
    }
    const tags = get(v, 'tags', 'tag', 'labels', 'resource_tags');
    const owner = (key: string, ...cols: string[]) =>
      get(v, ...cols) || tagColumn(v, key) || tagValue(tags, key) ||
      (key === 'env' ? tagValue(tags, 'environment') : '');
    // Dedupe discriminator: identical hourly CUR lines (same resource,
    // same amount, different hour/meter/SKU) are legit, not duplicates.
    const ref = [
      rawDate,
      get(v, 'identity_line_item_id', 'line_item_id'),
      get(v, 'line_item_usage_type', 'usage_type', 'line_item_operation', 'operation'),
      get(v, 'meter_id', 'sku_id', 'charge_type', 'cost_type'),
      get(v, 'quantity', 'line_item_usage_amount', 'usage_amount'),
      get(v, 'line_item_usage_account_id', 'project_id', 'subscription_id', 'account_id'),
    ].filter(Boolean).join('/');
    parsed.push({
      id: uid(),
      date,
      provider: normalizeProvider(get(v, 'provider', 'provider_name', 'cloud', 'vendor'), h),
      service: get(v,
        'service', 'service_description', 'service_name', 'product_product_name',
        'consumed_service', 'meter_category', 'product_name', 'line_item_product_code',
        'meter_sub_category') || 'Service',
      resource: get(v,
        'resource', 'resource_name', 'resource_id', 'line_item_resource_id',
        'name', 'sku_description', 'meter_name', 'resource_group') || 'resource',
      amount,
      currency: usdOnly ? 'USD' : parseCurrency(get(v,
        'currency', 'currency_code', 'line_item_currency_code',
        'billing_currency', 'billing_currency_code')),
      team: owner('team', 'team', 'owner', 'cost_center', 'cost_centre'),
      product: owner('product', 'product', 'app', 'application', 'project_name', 'project_id', 'subscription_name'),
      env: owner('env', 'env', 'environment'),
      utilization: parseUtilization(get(v, 'utilization', 'utilisation', 'cpu', 'usage_pct', 'utilization_pct')),
      tags,
      ref: ref || undefined,
    });
  }
  const { rows, duplicates } = dedupeRows(parsed);
  return { rows, skipped, duplicates };
}

export function parseCSV(text: string): Row[] {
  return parseCSVWithReport(text).rows;
}

/** Spreadsheet formula-injection guard for exported cells. */
export const guard = (s: string) => (/^\s*[=+\-@\t\r]/.test(s) ? "'" + s : s);

export function toCSV(rows: Row[]): string {
  const cell = (x: unknown) => `"${guard(String(x)).replace(/"/g, '""')}"`;
  return 'date,provider,service,resource,amount,currency,team,product,env,utilization,tags\n' +
    rows.map(r => [r.date, r.provider, r.service, r.resource, r.amount, r.currency, r.team, r.product, r.env, r.utilization ?? '', r.tags].map(cell).join(',')).join('\n');
}

/* ---------------- FX ---------------- */

export type Rates = Record<string, number>;

/** Keep only finite, positive rates; coerce numeric strings from storage.
 *  USD is the Frankfurter base, so it is always exactly 1. */
export function sanitizeRates(input: unknown): Rates {
  const out: Rates = {};
  if (input && typeof input === 'object') {
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      const n = typeof v === 'string' ? Number(v) : v;
      if (/^[A-Z]{3}$/.test(k) && typeof n === 'number' && Number.isFinite(n) && n > 0) out[k] = n;
    }
  }
  out.USD = 1;
  return out;
}

/** Convert a row into the home currency. Null = no trustworthy rate;
 *  such rows are excluded from totals, never guessed. */
export function convert(r: Row, home: string, rates: Rates): number | null {
  if (!Number.isFinite(r.amount)) return null;
  if (r.currency === home) return r.amount;
  const from = rates[r.currency];
  const to = rates[home];
  if (!from || !to || !Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0) return null;
  const v = (r.amount / from) * to;
  return Number.isFinite(v) ? v : null;
}

/** Currencies requested from Frankfurter: the v1 ECB set (29), so a bill in
 *  AUD/CAD/CHF/... converts too, not only the home-currency five. */
export const FX_QUOTES = [
  'AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD',
  'HUF', 'IDR', 'ILS', 'INR', 'ISK', 'JPY', 'KRW', 'MXN', 'MYR', 'NOK',
  'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'ZAR',
] as const;
const FX_CORE = ['INR', 'EUR', 'GBP', 'JPY'];

export interface FxPayload { rates: Rates; date: string }

function isRealISODate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Frankfurter v2: [{date, base:'USD', quote, rate}, ...] — primary source
 *  (v1 carries a Deprecation header pointing at v2 and lags by ECB
 *  business days). Date returned is the oldest rate date in the set, so
 *  the label never claims fresher than the stalest rate used. Any bad
 *  core row rejects the whole payload; a bad non-core row is dropped. */
export function parseFxV2(j: unknown): FxPayload | null {
  if (!Array.isArray(j) || !j.length) return null;
  const rates: Rates = { USD: 1 };
  let date = '';
  for (const row of j as Record<string, unknown>[]) {
    if (!row || row.base !== 'USD' || typeof row.quote !== 'string') continue;
    const quote = row.quote;
    if (!(FX_QUOTES as readonly string[]).includes(quote)) continue;
    const ok = typeof row.rate === 'number' && Number.isFinite(row.rate) && row.rate > 0
      && isRealISODate(row.date);
    if (!ok) {
      if (FX_CORE.includes(quote)) return null;
      continue;
    }
    rates[quote] = row.rate as number;
    const d = row.date as string;
    if (!date || d < date) date = d;
  }
  return FX_CORE.every(c => rates[c] > 0) && date ? { rates, date } : null;
}

/** Frankfurter v1 fallback: {amount:1, base:'USD', date, rates:{...}} —
 *  USD itself is absent from rates (it is the base), so USD is pinned to 1. */
export function parseFxV1(j: unknown): FxPayload | null {
  const d = j as { base?: unknown; amount?: unknown; date?: unknown; rates?: unknown } | null;
  if (!d || d.base !== 'USD' || d.amount !== 1 || !isRealISODate(d.date)) return null;
  const rates = sanitizeRates({ USD: 1, ...((d.rates ?? {}) as Record<string, unknown>) });
  return FX_CORE.every(c => rates[c] > 0) ? { rates, date: d.date } : null;
}

/* ---------------- Storage migration (CostLedger -> CloudBill) ---------------- */

export const STORAGE_KEYS = {
  rows: 'cloudbill-rows',
  home: 'cloudbill-home',
  rates: 'cloudbill-rates',
  fxDate: 'cloudbill-fxdate',
  onboarded: 'cloudbill-onboarded',
} as const;

const LEGACY_KEYS: Record<string, string> = {
  'cloudbill-rows': 'cl-rows',
  'cloudbill-home': 'cl-home',
  'cloudbill-rates': 'cl-rates',
  'cloudbill-fxdate': 'cl-fxdate',
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Copy any legacy CostLedger (cl-*) values to the CloudBill keys, once,
 *  then remove the old keys so an imported bill survives the rename. */
export function migrateStorage(storage: StorageLike): void {
  for (const [next, legacy] of Object.entries(LEGACY_KEYS)) {
    try {
      const old = storage.getItem(legacy);
      if (old !== null) {
        if (storage.getItem(next) === null) storage.setItem(next, old);
        storage.removeItem(legacy);
      }
    } catch { /* storage unavailable — app still runs in-memory */ }
  }
}

/* ---------------- Analysis ---------------- */

export function analyze(rows: Row[], home: string, rates: Rates) {
  const safeRates = sanitizeRates(rates);
  const conv = rows
    .map(r => ({ ...r, home: convert(r, home, safeRates) }))
    .filter(r => r.home !== null) as (Row & { home: number })[];
  const months = [...new Set(conv.map(r => r.date.slice(0, 7)))].sort();
  const latest = months[months.length - 1] || '';
  const cur = conv.filter(r => r.date.startsWith(latest));
  const total = cur.reduce((s, r) => s + r.home, 0);
  const by = (k: 'team' | 'product' | 'env' | 'provider' | 'service') => {
    const m = new Map<string, number>();
    cur.forEach(r => m.set(r[k] || 'Untagged', (m.get(r[k] || 'Untagged') || 0) + r.home));
    return [...m]
      .map(([name, amount]) => ({ name, amount, pct: total ? (amount / total) * 100 : 0 }))
      .sort((a, b) => b.amount - a.amount);
  };
  const untagged = cur.filter(r => !r.team || !r.product || !r.env);
  const idle = cur.filter(r => r.utilization !== null && r.utilization < 10);
  const low = cur.filter(r => r.utilization !== null && r.utilization >= 10 && r.utilization < 30);
  const dev = cur.filter(r => /dev|test|staging/i.test(r.env));
  const findings = [
    ...untagged.map(r => ({ sev: 'HIGH', cost: r.home, text: `Untagged ${r.resource} (${r.provider} ${r.service}) — ${home} ${r.home.toFixed(0)}/mo missing ${[!r.team && 'team', !r.product && 'product', !r.env && 'env'].filter(Boolean).join('/')}` })),
    ...idle.map(r => ({ sev: 'HIGH', cost: r.home, text: `Idle ${r.resource} at ${r.utilization}% utilisation — ${home} ${r.home.toFixed(0)}/mo, stop or downsize` })),
    ...low.map(r => ({ sev: 'MEDIUM', cost: r.home, text: `Low use ${r.resource} at ${r.utilization}% — ${home} ${r.home.toFixed(0)}/mo, rightsizing candidate` })),
    ...dev.filter(r => total && r.home > total * 0.15).map(r => ({ sev: 'MEDIUM', cost: r.home, text: `Non-prod ${r.resource} (${r.env}) is ${home} ${r.home.toFixed(0)}/mo — schedule off-hours shutdown` })),
  ].sort((a, b) => (a.sev === b.sev ? b.cost - a.cost : a.sev === 'HIGH' ? -1 : 1));
  const monthly = months.map(m => ({
    month: m,
    total: conv.filter(r => r.date.startsWith(m)).reduce((s, r) => s + r.home, 0),
  }));
  let growth = 0;
  if (monthly.length > 1 && monthly[monthly.length - 2].total > 0) {
    growth = (monthly[monthly.length - 1].total / monthly[monthly.length - 2].total - 1) * 100;
  }
  const capped = Math.max(-20, Math.min(30, growth));
  const forecast = Array.from({ length: 6 }, (_, i) => ({
    month: `+${i + 1} mo`,
    total: total * Math.pow(1 + capped / 100, i + 1),
  }));
  return {
    total, latest,
    byTeam: by('team'), byProduct: by('product'), byEnv: by('env'),
    byProvider: by('provider'), byService: by('service'),
    untagged: untagged.reduce((s, r) => s + r.home, 0),
    idleCost: idle.reduce((s, r) => s + r.home, 0),
    findings, monthly, growth, forecast,
    excluded: rows.length - conv.length,
    currentRows: cur.length,
  };
}
