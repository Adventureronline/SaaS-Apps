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

export const APP_VERSION = '0.3.0';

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
      sample: /^(true|yes|1)$/i.test(get(v, 'sample')) || undefined,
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
  return 'date,provider,service,resource,amount,currency,team,product,env,utilization,tags,sample\n' +
    rows.map(r => [r.date, r.provider, r.service, r.resource, r.amount, r.currency, r.team, r.product, r.env, r.utilization ?? '', r.tags, r.sample ? 'true' : 'false'].map(cell).join(',')).join('\n');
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
  actions: 'cloudbill-actions',
  fxSource: 'cloudbill-fxsource',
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

/* ---------------- Analysis ----------------
 *
 * Partial-month maths (v0.3.0). A month's coverage is inferred from its
 * rows: rows all dated the 1st are monthly bill totals covering the whole
 * month (the long-standing import convention); dated line items (hourly
 * CUR, daily exports) cover the span from their first to last dated row.
 * Growth is therefore a daily run-rate ratio, never partial-vs-full:
 *   growth = (latestTotal / latestCoveredDays)
 *          / (prevTotal   / prevCoveredDays) - 1
 * e.g. 10 days into Feb at $1,200 vs a full Jan at $3,100:
 *   (1200/10) / (3100/31) - 1 = 120/100 - 1 = +20%, not the -61% a raw
 *   month-total comparison would claim. The projected full current month
 *   is dailyRate x daysInMonth, and the forecast grows that daily rate
 *   (capped -20%..+30%/mo) across each future month's real day count.
 * With only one month there is no growth figure at all: growth is null
 * (unknown), the forecast is a flat run-rate, and confidence is low.
 */

export function daysInMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

export interface MonthCoverage {
  month: string;          // YYYY-MM
  total: number;
  coveredDays: number;    // days the rows actually cover
  daysInMonth: number;
  partial: boolean;       // coveredDays < daysInMonth
  monthlyAggregate: boolean; // all rows dated the 1st = monthly totals
  dailyRate: number;
  monthlyEquivalent: number; // dailyRate x daysInMonth (run-rate)
  firstDay: number;
  lastDay: number;
}

type ConvRow = Row & { home: number };

export function monthCoverage(month: string, rows: ConvRow[]): MonthCoverage {
  const [y, m] = month.split('-').map(Number);
  const dim = daysInMonth(y, m);
  const days = rows.map(r => Number(r.date.slice(8, 10)) || 1);
  const firstDay = days.length ? Math.min(...days) : 1;
  const lastDay = days.length ? Math.max(...days) : dim;
  const monthlyAggregate = rows.length > 0 && days.every(d => d === 1);
  const coveredDays = monthlyAggregate ? dim : Math.max(1, lastDay - firstDay + 1);
  const total = rows.reduce((s, r) => s + r.home, 0);
  const dailyRate = coveredDays > 0 ? total / coveredDays : 0;
  return {
    month, total, coveredDays, daysInMonth: dim,
    partial: coveredDays < dim, monthlyAggregate,
    dailyRate, monthlyEquivalent: dailyRate * dim, firstDay, lastDay,
  };
}

export interface Finding {
  key: string;            // stable id for the savings tracker
  kind: 'untagged' | 'idle' | 'low-use' | 'non-prod';
  sev: 'HIGH' | 'MEDIUM';
  provider: string;
  service: string;
  resource: string;
  lines: number;          // line items aggregated into this finding
  cost: number;           // cost over the covered period (not assumed /mo)
  monthlyEquivalent: number; // run-rate: cost / coveredDays x daysInMonth
  periodDays: number;
  partial: boolean;
  text: string;
}

export const ANOMALY_PCT = 50;          // spike threshold, % daily-rate rise
export const ANOMALY_MIN_MONTHLY = 50;  // ...and at least this much /mo

export interface Anomaly {
  key: string;
  provider: string;
  service: string;
  resource: string;
  status: 'spike' | 'ok' | 'unknown'; // unknown = no prior-period data
  pct: number | null;                 // daily-rate change %, null if unknown
  currentDaily: number;
  previousDaily: number | null;
  deltaMonthly: number | null;        // run-rate change per month
}

const groupKeyOf = (r: Row) =>
  [r.provider, r.service, r.resource].map(x => x.trim().toLowerCase()).join('|');

function groupRows(rows: ConvRow[]): Map<string, ConvRow[]> {
  const m = new Map<string, ConvRow[]>();
  for (const r of rows) {
    const k = groupKeyOf(r);
    const arr = m.get(k);
    if (arr) arr.push(r); else m.set(k, [r]);
  }
  return m;
}

export function analyze(rows: Row[], home: string, rates: Rates) {
  const safeRates = sanitizeRates(rates);
  const conv = rows
    .map(r => ({ ...r, home: convert(r, home, safeRates) }))
    .filter(r => r.home !== null) as ConvRow[];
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

  const monthly = months.map(mo => monthCoverage(mo, conv.filter(r => r.date.startsWith(mo))));
  const curCov: MonthCoverage = monthly[monthly.length - 1] ??
    { month: '', total: 0, coveredDays: 0, daysInMonth: 30, partial: false, monthlyAggregate: false, dailyRate: 0, monthlyEquivalent: 0, firstDay: 1, lastDay: 1 };
  const prevCov: MonthCoverage | null = monthly.length > 1 ? monthly[monthly.length - 2] : null;

  // Like-for-like growth: daily run-rate vs daily run-rate. Null (unknown)
  // when there is no previous month to compare against — never 0 or a crash.
  const growth: number | null =
    prevCov && prevCov.dailyRate > 0 && curCov.coveredDays > 0
      ? (curCov.dailyRate / prevCov.dailyRate - 1) * 100
      : null;
  const cappedGrowth = growth === null ? 0 : Math.max(-20, Math.min(30, growth));
  const confidence: 'high' | 'medium' | 'low' | 'unknown' =
    !months.length ? 'unknown'
    : !prevCov ? 'low'
    : curCov.partial && curCov.coveredDays < 7 ? 'low'
    : curCov.partial || prevCov.partial ? 'medium'
    : 'high';
  // Same-days comparison figure for display: what the previous month cost
  // over an equivalent number of covered days (actual dated sum when the
  // previous month is dated line items starting on the 1st, else its
  // daily rate x covered days).
  let comparablePrevious: number | null = null;
  if (prevCov) {
    const prevRows = conv.filter(r => r.date.startsWith(prevCov.month));
    comparablePrevious = !prevCov.monthlyAggregate && curCov.firstDay === 1 && prevCov.firstDay === 1
      ? prevRows.filter(r => Number(r.date.slice(8, 10)) <= curCov.coveredDays).reduce((s, r) => s + r.home, 0)
      : prevCov.dailyRate * curCov.coveredDays;
  }

  // Forecast: grow the daily run-rate, priced over each future month's
  // real day count. Unknown growth = flat run-rate, labelled low confidence.
  const forecast = Array.from({ length: 6 }, (_, i) => {
    if (!latest) return { month: `+${i + 1} mo`, total: 0 };
    const [y, m] = latest.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + i + 1, 1));
    const label = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const dim = daysInMonth(d.getUTCFullYear(), d.getUTCMonth() + 1);
    return { month: label, total: curCov.dailyRate * dim * Math.pow(1 + cappedGrowth / 100, i + 1) };
  });

  /* Findings: line items are grouped by provider+service+resource first,
   * so 240 hourly CUR rows for one idle VM are ONE finding priced over the
   * covered period, with a run-rate monthly equivalent — never 240 "/mo"
   * findings. Utilisation is cost-weighted and only claimed when every
   * line in the group carries it (unknown is never treated as idle). */
  const periodLabel = (cost: number, monthlyEq: number) => curCov.partial
    ? `${home} ${cost.toFixed(0)} over ${curCov.coveredDays} days (≈${home} ${monthlyEq.toFixed(0)}/mo run-rate)`
    : `${home} ${cost.toFixed(0)}/mo`;
  const findings: Finding[] = [];
  for (const [gk, lines] of groupRows(cur)) {
    const head = lines[0];
    const groupCost = lines.reduce((s, r) => s + r.home, 0);
    const monthlyEq = (c: number) => curCov.coveredDays > 0 ? (c / curCov.coveredDays) * curCov.daysInMonth : c;
    const mk = (kind: Finding['kind'], sev: Finding['sev'], cost: number, n: number, text: string): Finding => ({
      key: `${kind}|${gk}`, kind, sev, provider: head.provider, service: head.service,
      resource: head.resource, lines: n, cost, monthlyEquivalent: monthlyEq(cost),
      periodDays: curCov.coveredDays, partial: curCov.partial, text,
    });
    const untaggedLines = lines.filter(r => !r.team || !r.product || !r.env);
    if (untaggedLines.length) {
      const cost = untaggedLines.reduce((s, r) => s + r.home, 0);
      const missing = [
        untaggedLines.some(r => !r.team) && 'team',
        untaggedLines.some(r => !r.product) && 'product',
        untaggedLines.some(r => !r.env) && 'env',
      ].filter(Boolean).join('/');
      findings.push(mk('untagged', 'HIGH', cost, untaggedLines.length,
        `Untagged ${head.resource} (${head.provider} ${head.service}) — ${periodLabel(cost, monthlyEq(cost))} missing ${missing}`));
    }
    if (lines.every(r => r.utilization !== null) && groupCost > 0) {
      const util = lines.reduce((s, r) => s + (r.utilization as number) * r.home, 0) / groupCost;
      if (util < 10) {
        findings.push(mk('idle', 'HIGH', groupCost, lines.length,
          `Idle ${head.resource} at ${util.toFixed(0)}% utilisation — ${periodLabel(groupCost, monthlyEq(groupCost))}, stop or downsize`));
      } else if (util < 30) {
        findings.push(mk('low-use', 'MEDIUM', groupCost, lines.length,
          `Low use ${head.resource} at ${util.toFixed(0)}% — ${periodLabel(groupCost, monthlyEq(groupCost))}, rightsizing candidate`));
      }
    }
    const devLines = lines.filter(r => /dev|test|staging/i.test(r.env));
    const devCost = devLines.reduce((s, r) => s + r.home, 0);
    if (devLines.length && total > 0 && devCost > total * 0.15) {
      findings.push(mk('non-prod', 'MEDIUM', devCost, devLines.length,
        `Non-prod ${head.resource} (${devLines[0].env}) is ${periodLabel(devCost, monthlyEq(devCost))} — schedule off-hours shutdown`));
    }
  }
  findings.sort((a, b) => (a.sev === b.sev
    ? b.monthlyEquivalent - a.monthlyEquivalent
    : a.sev === 'HIGH' ? -1 : 1));

  /* Month-over-month anomaly per resource: daily-rate spike vs the
   * previous comparable month. No prior data = unknown, never "ok". */
  const anomalies: Anomaly[] = [];
  const prevGroups = prevCov
    ? groupRows(conv.filter(r => r.date.startsWith(prevCov.month)))
    : new Map<string, ConvRow[]>();
  for (const [gk, lines] of groupRows(cur)) {
    const head = lines[0];
    const currentDaily = curCov.coveredDays > 0
      ? lines.reduce((s, r) => s + r.home, 0) / curCov.coveredDays : 0;
    const prevLines = prevGroups.get(gk);
    if (!prevCov || !prevLines || prevCov.coveredDays === 0) {
      anomalies.push({
        key: gk, provider: head.provider, service: head.service, resource: head.resource,
        status: 'unknown', pct: null, currentDaily, previousDaily: null, deltaMonthly: null,
      });
      continue;
    }
    const previousDaily = prevLines.reduce((s, r) => s + r.home, 0) / prevCov.coveredDays;
    const pct = previousDaily > 0 ? (currentDaily / previousDaily - 1) * 100 : null;
    const deltaMonthly = (currentDaily - previousDaily) * curCov.daysInMonth;
    anomalies.push({
      key: gk, provider: head.provider, service: head.service, resource: head.resource,
      status: pct !== null && pct >= ANOMALY_PCT && deltaMonthly >= ANOMALY_MIN_MONTHLY ? 'spike' : 'ok',
      pct, currentDaily, previousDaily, deltaMonthly,
    });
  }
  anomalies.sort((a, b) => (b.deltaMonthly ?? -Infinity) - (a.deltaMonthly ?? -Infinity));

  const untagged = cur.filter(r => !r.team || !r.product || !r.env);
  const idle = cur.filter(r => r.utilization !== null && r.utilization < 10);
  return {
    total, latest,
    byTeam: by('team'), byProduct: by('product'), byEnv: by('env'),
    byProvider: by('provider'), byService: by('service'),
    untagged: untagged.reduce((s, r) => s + r.home, 0),
    idleCost: idle.reduce((s, r) => s + r.home, 0),
    findings, monthly, growth, cappedGrowth, confidence, forecast,
    coverage: curCov, previousCoverage: prevCov, comparablePrevious,
    projectedMonth: curCov.monthlyEquivalent,
    anomalies,
    spikes: anomalies.filter(x => x.status === 'spike'),
    anomalyUnknown: anomalies.filter(x => x.status === 'unknown').length,
    excluded: rows.length - conv.length,
    currentRows: cur.length,
  };
}

/* ---------------- Records: add / edit / merge (sample hygiene) ---------------- */

const cap = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** Validate an untrusted record (manual add, edit, backup restore).
 *  Null when the charge itself is untrustworthy (bad date/amount/currency). */
export function sanitizeRow(input: unknown): Row | null {
  if (!input || typeof input !== 'object') return null;
  const r = input as Record<string, unknown>;
  const date = parseDate(cap(r.date, 40));
  const amount = typeof r.amount === 'number' ? r.amount : parseAmount(cap(r.amount, 40));
  const currency = cap(r.currency, 8).toUpperCase() || 'USD';
  if (!date || amount === null || !Number.isFinite(amount) || amount <= 0) return null;
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const util = r.utilization === null || r.utilization === undefined || r.utilization === ''
    ? null
    : Number(r.utilization);
  return {
    id: cap(r.id, 64) || uid(),
    date,
    provider: cap(r.provider, 80) || 'Unknown',
    service: cap(r.service, 120) || 'Service',
    resource: cap(r.resource, 200) || 'resource',
    amount,
    currency,
    team: cap(r.team, 80),
    product: cap(r.product, 80),
    env: cap(r.env, 40),
    utilization: util !== null && Number.isFinite(util) && util >= 0 && util <= 100 ? util : null,
    tags: cap(r.tags, 500),
    sample: r.sample === true || undefined,
    ref: cap(r.ref, 200) || undefined,
  };
}

/** First real record clears the sample bill — sample and real rows are
 *  never mixed in totals or exports. */
export function addRow(rows: Row[], input: unknown): { rows: Row[]; added: boolean; duplicate: boolean; clearedSample: number } {
  const row = sanitizeRow(input);
  if (!row) return { rows, added: false, duplicate: false, clearedSample: 0 };
  row.sample = undefined;
  const base = rows.filter(r => !r.sample);
  if (base.some(r => rowKey(r) === rowKey(row))) {
    return { rows, added: false, duplicate: true, clearedSample: 0 };
  }
  return { rows: [...base, row], added: true, duplicate: false, clearedSample: rows.length - base.length };
}

/** Edit a record in place. Editing a sample row adopts it as a real record
 *  and clears the remaining sample. Edits that would duplicate another
 *  record are rejected, leaving the original untouched. */
export function updateRow(rows: Row[], id: string, patch: Partial<Row>): { rows: Row[]; ok: boolean; error?: string } {
  const target = rows.find(r => r.id === id);
  if (!target) return { rows, ok: false, error: 'record not found' };
  const edited = sanitizeRow({ ...target, ...patch, id: target.id, sample: undefined });
  if (!edited) return { rows, ok: false, error: 'invalid date, amount or currency' };
  const others = rows.filter(r => r.id !== id && !r.sample);
  if (others.some(r => rowKey(r) === rowKey(edited))) {
    return { rows, ok: false, error: 'that edit duplicates another record' };
  }
  return { rows: [...others, edited], ok: true };
}

/** Merge an import into existing rows: real imports clear the sample,
 *  re-importing the same file dedupes instead of doubling totals, and
 *  sample-labelled rows are never merged into a real bill. */
export function mergeImport(rows: Row[], imported: Row[]): { rows: Row[]; added: number; duplicates: number; clearedSample: number; droppedSample: number } {
  const real = imported.filter(r => !r.sample);
  const sampleRows = imported.filter(r => r.sample);
  if (!real.length) {
    if (rows.some(r => !r.sample)) {
      return { rows, added: 0, duplicates: 0, clearedSample: 0, droppedSample: sampleRows.length };
    }
    const d = dedupeRows(sampleRows);
    return { rows: d.rows, added: d.rows.length, duplicates: d.duplicates, clearedSample: 0, droppedSample: 0 };
  }
  const base = rows.filter(r => !r.sample);
  const merged = dedupeRows([...base, ...real]);
  return {
    rows: merged.rows,
    added: merged.rows.length - base.length,
    duplicates: merged.duplicates,
    clearedSample: rows.length - base.length,
    droppedSample: sampleRows.length,
  };
}

/* ---------------- Savings tracker ---------------- */

export type ActionStatus = 'open' | 'done' | 'dismissed';
export interface SavingsAction {
  id: string;
  findingKey: string;
  title: string;
  owner: string;
  status: ActionStatus;
  expectedMonthly: number;        // expected saving /mo, user-editable
  realisedMonthly: number | null; // entered on done; null = unknown, never 0
  createdAt: string;
  updatedAt: string;
}

export function sanitizeActions(input: unknown): SavingsAction[] {
  if (!Array.isArray(input)) return [];
  const out: SavingsAction[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const title = cap(a.title, 300);
    const expected = Number(a.expectedMonthly);
    if (!title || !Number.isFinite(expected) || expected < 0) continue;
    const realised = a.realisedMonthly === null || a.realisedMonthly === undefined
      ? null : Number(a.realisedMonthly);
    out.push({
      id: cap(a.id, 64) || uid(),
      findingKey: cap(a.findingKey, 300),
      title,
      owner: cap(a.owner, 80),
      status: a.status === 'done' || a.status === 'dismissed' ? a.status : 'open',
      expectedMonthly: expected,
      realisedMonthly: realised !== null && Number.isFinite(realised) && realised >= 0 ? realised : null,
      createdAt: cap(a.createdAt, 40) || new Date().toISOString(),
      updatedAt: cap(a.updatedAt, 40) || new Date().toISOString(),
    });
  }
  return out;
}

export function createActionFromFinding(f: Finding, owner = '', now = new Date()): SavingsAction {
  return {
    id: uid(), findingKey: f.key, title: f.text, owner: owner.slice(0, 80),
    status: 'open', expectedMonthly: Math.round(f.monthlyEquivalent),
    realisedMonthly: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
  };
}

export function updateAction(actions: SavingsAction[], id: string, patch: Partial<SavingsAction>, now = new Date()): SavingsAction[] {
  return actions.map(a => {
    if (a.id !== id) return a;
    const next = { ...a };
    if (patch.owner !== undefined) next.owner = String(patch.owner).slice(0, 80);
    if (patch.title !== undefined && String(patch.title).trim()) next.title = String(patch.title).trim().slice(0, 300);
    if (patch.status === 'open' || patch.status === 'done' || patch.status === 'dismissed') next.status = patch.status;
    if (patch.expectedMonthly !== undefined && Number.isFinite(patch.expectedMonthly) && patch.expectedMonthly >= 0) {
      next.expectedMonthly = patch.expectedMonthly;
    }
    if (patch.realisedMonthly !== undefined) {
      next.realisedMonthly = patch.realisedMonthly !== null
        && Number.isFinite(patch.realisedMonthly) && patch.realisedMonthly >= 0
        ? patch.realisedMonthly : null;
    }
    next.updatedAt = now.toISOString();
    return next;
  });
}

export function savingsTotals(actions: SavingsAction[]) {
  const open = actions.filter(a => a.status === 'open');
  const done = actions.filter(a => a.status === 'done');
  return {
    openCount: open.length,
    doneCount: done.length,
    dismissedCount: actions.filter(a => a.status === 'dismissed').length,
    expectedOpenMonthly: open.reduce((s, a) => s + a.expectedMonthly, 0),
    expectedDoneMonthly: done.reduce((s, a) => s + a.expectedMonthly, 0),
    realisedMonthly: done.reduce((s, a) => s + (a.realisedMonthly ?? 0), 0),
    realisedUnknown: done.filter(a => a.realisedMonthly === null).length,
  };
}

export function actionsToCSV(actions: SavingsAction[]): string {
  const cell = (x: unknown) => `"${guard(String(x)).replace(/"/g, '""')}"`;
  return 'title,owner,status,expected_monthly,realised_monthly,created_at,updated_at\n' +
    actions.map(a => [a.title, a.owner, a.status, a.expectedMonthly, a.realisedMonthly ?? '', a.createdAt, a.updatedAt].map(cell).join(',')).join('\n');
}

/* ---------------- Backup export / restore (round-trip) ---------------- */

export interface BackupData {
  rows: Row[];
  actions: SavingsAction[];
  home: string;
  fx: { source: string; date: string } | null;
  droppedSample: number;
  skipped: number;
}

/** Backup carries provenance (FX source/date) and sample labels, and no
 *  secrets — CloudBill holds no API keys to leak. */
export function makeBackup(rows: Row[], actions: SavingsAction[], home: string,
  fx: { source: string; date: string } | null, now = new Date()): string {
  return JSON.stringify({
    app: 'cloudbill', version: APP_VERSION, exportedAt: now.toISOString(),
    home, fx, sampleRows: rows.filter(r => r.sample).length, rows, actions,
  }, null, 2);
}

export function parseBackup(text: string): BackupData | null {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  const obj = (Array.isArray(j) ? { rows: j } : j) as Record<string, unknown> | null;
  if (!obj || !Array.isArray(obj.rows)) return null;
  if (!Array.isArray(j) && obj.app !== undefined && obj.app !== 'cloudbill') return null;
  const sanitized = (obj.rows as unknown[]).map(sanitizeRow);
  const valid = sanitized.filter((r): r is Row => r !== null);
  const deduped = dedupeRows(valid).rows;
  const hasReal = deduped.some(r => !r.sample);
  const rows = hasReal ? deduped.filter(r => !r.sample) : deduped;
  const fxRaw = obj.fx as Record<string, unknown> | null;
  return {
    rows,
    actions: sanitizeActions(obj.actions),
    home: ['USD', 'INR', 'EUR', 'GBP', 'JPY'].includes(cap(obj.home, 8)) ? cap(obj.home, 8) : 'USD',
    fx: fxRaw && typeof fxRaw === 'object'
      ? { source: cap(fxRaw.source, 120), date: cap(fxRaw.date, 40) } : null,
    droppedSample: deduped.length - rows.length,
    skipped: sanitized.length - valid.length,
  };
}

/** Only plain http(s) links without embedded credentials are renderable. */
export function safeHttpUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    return u.href;
  } catch { return null; }
}

/* ---------------- Azure Retail Prices (rightsizing) ----------------
 * Live, no-key lookup: https://prices.azure.com/api/retail/prices
 * AWS Price List is bulk-file / signed-API only, so it is not embedded —
 * see README honest limits. A failed lookup is an unknown price, never an
 * invented saving. */

export const AZURE_PRICE_SOURCE = 'Azure Retail Prices API (prices.azure.com)';

export function buildAzurePriceUrl(sku: string, region: string, currency = 'USD'): string | null {
  const s = sku.trim();
  const r = region.trim().toLowerCase();
  const c = currency.trim().toUpperCase();
  // Strict allowlists: no quotes/operators can reach the OData filter.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(s)) return null;
  if (!/^[a-z][a-z0-9]{1,29}$/.test(r)) return null;
  if (!/^[A-Z]{3}$/.test(c)) return null;
  const filter = `armSkuName eq '${s}' and armRegionName eq '${r}' and priceType eq 'Consumption' and isPrimaryMeterRegion eq true`;
  const params = new URLSearchParams({
    'api-version': '2023-01-01-preview', currencyCode: c, $filter: filter,
  });
  return `https://prices.azure.com/api/retail/prices?${params.toString()}`;
}

/** Monthly equivalent of a retail unit price; null when the unit is not a
 *  time unit we can honestly annualise (per-GB, per-execution, ...). */
export function monthlyFromUnit(price: number, unitOfMeasure: string): number | null {
  const m = unitOfMeasure.trim().match(/^(\d+(?:\.\d+)?)\s*(hours?|days?|months?)$/i);
  if (!m || !Number.isFinite(price) || price < 0) return null;
  const qty = Number(m[1]);
  if (!(qty > 0)) return null;
  const unit = m[2].toLowerCase();
  const perUnit = price / qty;
  if (unit.startsWith('hour')) return perUnit * 730;   // Azure's own month = 730h
  if (unit.startsWith('day')) return perUnit * (365 / 12);
  return perUnit;
}

export interface AzurePrice {
  sku: string;
  region: string;
  meterName: string;
  productName: string;
  serviceName: string;
  retailPrice: number;
  unitOfMeasure: string;
  currencyCode: string;
  effectiveStartDate: string;
  monthlyEstimate: number | null; // null = unknown, not 0
  source: string;
  checkedAt: string;
}

export function parseAzurePrices(j: unknown, checkedAt: string, expectedCurrency?: string): AzurePrice[] {
  const items = (j as { Items?: unknown })?.Items;
  if (!Array.isArray(items)) return [];
  const out: AzurePrice[] = [];
  for (const raw of items.slice(0, 200)) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as Record<string, unknown>;
    const price = Number(it.retailPrice);
    const currency = cap(it.currencyCode, 8).toUpperCase();
    const type = cap(it.type ?? it.priceType, 40);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    if (expectedCurrency && currency !== expectedCurrency.toUpperCase()) continue;
    if (type && type !== 'Consumption') continue;
    const sku = cap(it.armSkuName, 120) || cap(it.skuName, 120);
    const region = cap(it.armRegionName, 60);
    if (!sku || !region) continue;
    const unit = cap(it.unitOfMeasure, 60);
    const eff = cap(it.effectiveStartDate, 40).slice(0, 10);
    out.push({
      sku, region,
      meterName: cap(it.meterName, 160),
      productName: cap(it.productName, 160),
      serviceName: cap(it.serviceName, 120),
      retailPrice: price,
      unitOfMeasure: unit,
      currencyCode: currency,
      effectiveStartDate: isRealISODate(eff) ? eff : '',
      monthlyEstimate: monthlyFromUnit(price, unit),
      source: AZURE_PRICE_SOURCE,
      checkedAt,
    });
  }
  out.sort((a, b) => (a.monthlyEstimate ?? Infinity) - (b.monthlyEstimate ?? Infinity)
    || a.retailPrice - b.retailPrice);
  return out;
}

/** Rightsizing saving; null (unknown) unless both monthly figures are real. */
export function rightsizingSaving(currentMonthly: number | null, candidateMonthly: number | null): number | null {
  if (currentMonthly === null || candidateMonthly === null) return null;
  if (!Number.isFinite(currentMonthly) || !Number.isFinite(candidateMonthly)) return null;
  if (currentMonthly <= 0 || candidateMonthly < 0) return null;
  return currentMonthly - candidateMonthly;
}
