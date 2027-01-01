// VersionDusk core logic — pure, tested, no network here.

export type Status = 'watching' | 'migrating' | 'done' | 'ignored';
export type Kind = 'api' | 'runtime' | 'framework' | 'sdk' | 'other';

export interface CheckItem { id: string; label: string; done: boolean }
export interface HistoryEntry { at: string; note: string }

export interface Tracked {
  id: string;
  name: string;          // e.g. "Node.js", "Stripe API"
  provider: string;      // e.g. "OpenJS", "Stripe"
  kind: Kind;
  version: string;       // version in use, e.g. "20", "2024-06-20"
  deprecatedDate: string; // ISO yyyy-mm-dd or ''
  sunsetDate: string;     // ISO yyyy-mm-dd or '' (unknown)
  replacement: string;
  sourceUrl: string;
  owner: string;
  status: Status;
  notes: string;
  checklist: CheckItem[];
  history: HistoryEntry[];
  sample?: boolean;
  origin?: string; // import source label, e.g. 'package-lock.json' (re-import diff scope)
  lastChecked: string; // ISO timestamp of last live EOL/header check, '' if never
  createdAt: string;
  updatedAt: string;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function todayISO(now = new Date()): string {
  // Local calendar date (not UTC): at 00:30 IST the user's "today" is not yesterday.
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** True only for a real calendar date in yyyy-mm-dd form (2027-02-30 is not). */
export function isValidISODate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Display a version without doubling the v or prefixing date-style API versions. */
export function formatVersion(v: string): string {
  const t = v.trim();
  if (!t) return '';
  if (/^v\d/i.test(t) || /^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  return `v${t}`;
}

/** A live check older than `days` should be re-run before anyone trusts the date. */
export function isStaleCheck(lastChecked: string, days = 90, now = new Date()): boolean {
  if (!lastChecked) return false;
  const t = Date.parse(lastChecked);
  return !Number.isNaN(t) && now.getTime() - t > days * 86400000;
}

/** Exact whole days from `fromISO` to `toISO` (negative = past). Null if invalid/empty. */
export function daysUntil(toISO: string, fromISO = todayISO()): number | null {
  if (!isValidISODate(toISO)) return null;
  const a = Date.parse(fromISO + 'T00:00:00Z');
  const b = Date.parse(toISO + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

export type Band = 'sunset' | 'critical' | 'soon' | 'watch' | 'calm' | 'unknown';
export function bandFor(item: Pick<Tracked, 'sunsetDate' | 'status'>, fromISO = todayISO()): Band {
  if (item.status === 'done' || item.status === 'ignored') return 'calm';
  const d = daysUntil(item.sunsetDate, fromISO);
  if (d === null) return 'unknown';
  if (d < 0) return 'sunset';
  if (d <= 30) return 'critical';
  if (d <= 90) return 'soon';
  if (d <= 365) return 'watch';
  return 'calm';
}

export const BAND_LABEL: Record<Band, string> = {
  sunset: 'Already sunset', critical: '≤30 days', soon: '≤90 days',
  watch: '≤1 year', calm: 'Calm', unknown: 'No date yet',
};

export function countdownText(item: Pick<Tracked, 'sunsetDate'>, fromISO = todayISO()): string {
  const d = daysUntil(item.sunsetDate, fromISO);
  if (d === null) return 'sunset date unknown';
  if (d === 0) return 'sunsets today';
  if (d === 1) return 'sunsets tomorrow';
  if (d > 1) return `${d} days left`;
  if (d === -1) return 'sunset yesterday';
  return `sunset ${-d} days ago`;
}

// ---------- import parsing ----------

export interface ImportRow {
  name: string; provider: string; kind: Kind; version: string;
  deprecatedDate: string; sunsetDate: string; replacement: string;
  sourceUrl: string; owner: string; status: Status; notes: string; sample?: boolean; origin?: string;
}

const blankRow = (): ImportRow => ({ name: '', provider: '', kind: 'other', version: '', deprecatedDate: '', sunsetDate: '', replacement: '', sourceUrl: '', owner: '', status: 'watching', notes: '' });

/** Clean a semver range like ^18.2.0 / >=3.11,<3.13 / ~=2.31 to a plain version. */
export function cleanVersion(raw: string): string {
  const t = raw.trim();
  // Non-registry specs carry no trustworthy version: workspace:*, file:../x,
  // git+https://…, latest, *. Extracting digits from a URL would invent one.
  if (/^(workspace|file|link|portal|git\+|https?:|npm:)/i.test(t) || /^(latest|\*|x)$/i.test(t)) return '';
  const m = t.match(/(\d+(?:\.\d+){0,3})/);
  return m ? m[1] : t;
}

/** Parse package.json text -> dependency rows. Throws on invalid JSON. */
export function parsePackageJson(text: string): ImportRow[] {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('package.json must be a JSON object with dependencies.');
  }
  const rows: ImportRow[] = [];
  const add = (deps: unknown, dev: boolean) => {
    if (!deps || typeof deps !== 'object') return;
    for (const [name, ver] of Object.entries(deps as Record<string, unknown>)) {
      const row = blankRow();
      row.name = name;
      row.provider = name.startsWith('@') ? name.split('/')[0].slice(1) : '';
      row.kind = 'sdk';
      row.version = cleanVersion(String(ver));
      row.notes = dev ? 'devDependency (from package.json)' : 'dependency (from package.json)'; row.origin = 'package.json';
      rows.push(row);
    }
  };
  add(data.dependencies, false);
  add(data.devDependencies, true);
  add(data.peerDependencies, false);
  add(data.optionalDependencies, false);
  // engines.node is a real runtime dependency worth tracking
  const node = data.engines?.node;
  if (typeof node === 'string' && node.trim()) {
    const row = blankRow();
    row.name = 'Node.js'; row.provider = 'OpenJS Foundation'; row.kind = 'runtime';
    row.version = cleanVersion(node); row.notes = 'engines.node (from package.json)'; row.origin = 'package.json';
    rows.unshift(row);
  }
  return rows;
}

/** Parse requirements.txt-style lines: name==1.2.3, name>=2,<3, name~=1.4, bare name. */
export function parseRequirements(text: string): ImportRow[] {
  const rows: ImportRow[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].split(';')[0].trim(); // drop env markers: ; python_version>"3.8" is not the package version
    if (!line || line.startsWith('-')) continue;
    const m = line.match(/^([A-Za-z0-9_.\-]+)\s*(?:\[[^\]]*\])?\s*(.*)$/);
    if (!m) continue;
    const row = blankRow();
    row.name = m[1];
    row.kind = 'sdk';
    row.version = m[2] && !m[2].trim().startsWith('@') ? cleanVersion(m[2]) : ''; // name @ https://… direct reference: no version
    row.notes = 'from requirements.txt'; row.origin = 'requirements.txt';
    rows.push(row);
  }
  return rows;
}


/**
 * Only http(s) evidence links survive import/restore/export. javascript:/data:/
 * file: links are dropped, and embedded credentials or secret-looking query
 * params (token/api_key/password/…) are stripped so a pasted vendor URL can
 * never leak a secret into a CSV/backup export.
 */
export function safeUrl(raw: string): string {
  const t = (raw ?? '').trim();
  if (!/^https?:\/\//i.test(t)) return '';
  try {
    const u = new URL(t);
    u.username = ''; u.password = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/token|api[-_]?key|secret|password|passwd|auth|credential|signature/i.test(k)) u.searchParams.delete(k);
    }
    return u.toString();
  } catch { return ''; }
}

/** Replacement is usually text ("Django 5.2"); if it is a link, hold it to safeUrl. */
export function safeReplacement(raw: string): string {
  const t = (raw ?? '').trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return safeUrl(t);
  return t;
}

// ---------- CSV ----------

const CSV_COLS = ['name', 'provider', 'kind', 'version', 'deprecatedDate', 'sunsetDate', 'replacement', 'sourceUrl', 'owner', 'status', 'notes', 'sample'] as const;

function csvCell(v: string): string {
  // Spreadsheet formula injection: a cell starting = + - @ must not execute.
  const guarded = /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  return /[",\n]/.test(guarded) ? '"' + guarded.replace(/"/g, '""') + '"' : guarded;
}

export function toCsv(items: Tracked[]): string {
  const lines = [CSV_COLS.join(',')];
  for (const it of items) lines.push(CSV_COLS.map(c => csvCell(c === 'sourceUrl' ? safeUrl(String(it[c] ?? '')) : c === 'replacement' ? safeReplacement(String(it[c] ?? '')) : String(it[c] ?? ''))).join(','));
  return lines.join('\n') + '\n';
}

/** Minimal RFC4180-ish parser: quoted cells, escaped quotes, CRLF. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function csvToImportRows(text: string): ImportRow[] {
  return parseCsv(text)
    .filter(r => (r.name ?? '').trim() !== '')
    .map(r => ({
      name: r.name.trim(), provider: r.provider ?? '',
      kind: (['api', 'runtime', 'framework', 'sdk', 'other'].includes(r.kind) ? r.kind : 'other') as Kind,
      version: r.version ?? '',
      deprecatedDate: isValidISODate(r.deprecatedDate ?? '') ? r.deprecatedDate : '',
      sunsetDate: isValidISODate(r.sunsetDate ?? '') ? r.sunsetDate : '',
      replacement: safeReplacement(r.replacement ?? ''), sourceUrl: safeUrl(r.sourceUrl ?? ''), owner: r.owner ?? '', origin: 'CSV',
      status: (['watching', 'migrating', 'done', 'ignored'].includes(r.status) ? r.status : 'watching') as Status,
      notes: r.notes ?? '', sample: /^(true|yes|1)$/i.test(r.sample ?? ''),
    }));
}

// ---------- Deprecation / Sunset headers (RFC 9745 / RFC 8594) ----------

export interface SunsetHeaders {
  deprecation: string | null;  // ISO date or raw value
  sunset: string | null;       // ISO date or raw value
  links: { rel: string; url: string }[];
}

/** Parse an HTTP-date or @unix-timestamp header value to ISO yyyy-mm-dd (UTC). */
export function headerDateToISO(value: string): string | null {
  const v = value.trim();
  const ts = v.match(/^@?(\d{9,})(?:\.\d+)?$/); // RFC 9745 allows @<unix-seconds>
  if (ts) return new Date(Number(ts[1]) * 1000).toISOString().slice(0, 10);
  const t = Date.parse(v);
  if (!Number.isNaN(t)) return new Date(t).toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
}

export function parseSunsetHeaders(headers: Record<string, string | null | undefined>): SunsetHeaders {
  const get = (k: string) => headers[k] ?? headers[k.toLowerCase()] ?? null;
  const dep = get('deprecation');
  const sun = get('sunset');
  const link = get('link');
  const links: { rel: string; url: string }[] = [];
  if (link) {
    for (const part of link.split(/,\s*(?=<)/)) {
      const m = part.match(/<([^>]+)>\s*;\s*rel="?([^";]+)"?/);
      if (m) links.push({ url: m[1], rel: m[2] });
    }
  }
  return {
    deprecation: dep ? (headerDateToISO(dep) ?? dep) : null,
    sunset: sun ? (headerDateToISO(sun) ?? sun) : null,
    links,
  };
}

// ---------- endoflife.date mapping ----------

/** Common dependency / product names -> endoflife.date product slugs. */
export const EOL_PRODUCTS: Record<string, string> = {
  node: 'nodejs', nodejs: 'nodejs', 'node.js': 'nodejs',
  python: 'python', django: 'django',
  react: 'react', 'react-dom': 'react', angular: 'angular', vue: 'vue', 'vue.js': 'vue',
  next: 'nextjs', nextjs: 'nextjs', 'next.js': 'nextjs',
  php: 'php', laravel: 'laravel', ruby: 'ruby', rails: 'rails',
  go: 'go', golang: 'go', dotnet: 'dotnet', '.net': 'dotnet',
  'oracle jdk': 'oracle-jdk', 'oracle-jdk': 'oracle-jdk', temurin: 'eclipse-temurin',
  'eclipse temurin': 'eclipse-temurin', corretto: 'amazon-corretto', 'amazon corretto': 'amazon-corretto',
  postgresql: 'postgresql', postgres: 'postgresql', mysql: 'mysql',
  mongodb: 'mongodb', redis: 'redis', elasticsearch: 'elasticsearch',
  kubernetes: 'kubernetes', docker: 'docker-engine',
  ubuntu: 'ubuntu', debian: 'debian', android: 'android',
  express: 'express', nestjs: 'nestjs', tailwindcss: 'tailwind-css', nuxt: 'nuxt',
  svelte: 'svelte', electron: 'electron', deno: 'deno', bun: 'bun', rust: 'rust',
  'spring-boot': 'spring-boot', 'spring boot': 'spring-boot', jquery: 'jquery',
  bootstrap: 'bootstrap', eslint: 'eslint', ionic: 'ionic', 'react-native': 'react-native',
  kafka: 'kafka', rabbitmq: 'rabbitmq', grafana: 'grafana', prometheus: 'prometheus',
  openssl: 'openssl', alpine: 'alpine-linux', fedora: 'fedora', haproxy: 'haproxy',
  memcached: 'memcached', cassandra: 'cassandra', neo4j: 'neo4j', influxdb: 'influxdb',
  gitlab: 'gitlab', jenkins: 'jenkins', magento: 'magento', kotlin: 'kotlin',
  wordpress: 'wordpress', drupal: 'drupal', joomla: 'joomla',
  mariadb: 'mariadb', sqlite: 'sqlite', nginx: 'nginx', apache: 'apache-http-server',
};

export function eolSlugFor(name: string): string | null {
  const key = name.trim().toLowerCase().replace(/^sample:\s*/, '');
  if (key === '@types/node') return 'nodejs';
  if (EOL_PRODUCTS[key]) return EOL_PRODUCTS[key];
  const scope = key.match(/^@([^/]+)\//)?.[1];
  // Only scopes that ARE the product: @angular/core, @nestjs/core.
  // @vue/cli, @types/* etc. are different products from their scope name.
  if (scope && (scope === 'angular' || scope === 'nestjs')) return EOL_PRODUCTS[scope];
  const bare = key.replace(/^@[^/]+\//, '');
  return EOL_PRODUCTS[bare] ?? null;
}

export interface EolCycle {
  cycle: string;
  releaseDate?: string;
  eol: string | boolean;
  latest?: string;
  support?: string | boolean;
  lts?: string | boolean;
}

/**
 * Pick the cycle matching a version in use ("20.11.0" -> cycle "20";
 * "3.11.4" -> "3.11").
 *
 * Cycle-match fix (v0.3.0): prefix fallback must never invent a match.
 * Products publish cycles at a consistent granularity (Node "22", Python
 * "3.11", Ubuntu "24.04"). Falling back BELOW that granularity — Python
 * 3.99.0 -> a stray "3" cycle, Django 5.3 -> "5" — returns a wrong EOL
 * date for a release line that does not exist. So a shorter prefix may
 * only match when its depth is at least the product's typical cycle
 * depth (the modal depth of its numeric cycles); otherwise the honest
 * answer is null = unknown. An exact full-version match always counts
 * (OpenSSL "1.1.1" among "3.5"-style cycles), and date-style API
 * versions ("2024-06-20") never match a numeric cycle.
 */
export function matchCycle(cycles: EolCycle[], version: string): EolCycle | null {
  if (!cycles.length) return null;
  const raw = version.trim();
  if (!raw || /^\d{4}-\d{2}-\d{2}/.test(raw)) return null;
  const v = cleanVersion(raw);
  if (!/^\d+(\.\d+)*$/.test(v)) return null;
  const exact = cycles.find(c => String(c.cycle) === v);
  if (exact) return exact;
  const depths = cycles.map(c => String(c.cycle)).filter(c => /^\d+(\.\d+)*$/.test(c))
    .map(c => c.split('.').length);
  if (!depths.length) return null;
  const freq = new Map<number, number>();
  for (const d of depths) freq.set(d, (freq.get(d) ?? 0) + 1);
  // Modal depth; ties resolve to the deeper granularity (safer: unknown
  // beats a wrong date).
  const typical = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const parts = v.split('.');
  for (let n = parts.length - 1; n >= typical; n--) {
    const prefix = parts.slice(0, n).join('.');
    const hit = cycles.find(c => String(c.cycle) === prefix);
    if (hit) return hit;
  }
  return null;
}

/**
 * Human label for a cycle's EOL field. endoflife.date uses three shapes:
 * a date string, false (no EOL published / still supported), and true
 * (already end-of-life, exact date not published). Never collapse true
 * into "not published" — that would hide a dead version.
 */
export function eolLabel(cycle: EolCycle | null): string {
  if (!cycle) return 'no matching cycle';
  if (typeof cycle.eol === 'string') return cycle.eol;
  if (cycle.eol === true) return 'already end-of-life (exact date not published)';
  return 'not published';
}

/** Known products endoflife.date does not track (verified live 2026-12-26). */
export function eolHintFor(name: string): string | null {
  const key = name.trim().toLowerCase().replace(/^sample:\s*/, '');
  if (key === 'java') return 'Java EOL depends on the distribution — track "Oracle JDK", "Eclipse Temurin" or "Amazon Corretto" for a live date.';
  if (['typescript', 'vite', 'webpack', 'flask', 'fastapi', 'lodash', 'axios'].includes(key)) {
    return `endoflife.date does not track ${name.trim()}, so there is no live EOL date to fetch. Add a vendor/source date manually if one exists — the date stays honestly unknown until then.`;
  }
  return null;
}

export function eolDateOf(cycle: EolCycle | null): string {
  if (!cycle || typeof cycle.eol !== 'string') return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(cycle.eol) ? cycle.eol : '';
}

// ---------- record hygiene (storage / backup restore) ----------

const KINDS: Kind[] = ['api', 'runtime', 'framework', 'sdk', 'other'];
const STATUSES: Status[] = ['watching', 'migrating', 'done', 'ignored'];
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Coerce an untrusted stored/restored record into a safe Tracked, or null. */
export function normalizeTracked(raw: unknown): Tracked | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!str(r.name).trim()) return null;
  const now = new Date().toISOString();
  return {
    id: str(r.id) || uid(), name: str(r.name).trim(), provider: str(r.provider),
    kind: KINDS.includes(r.kind as Kind) ? (r.kind as Kind) : 'other',
    version: str(r.version),
    deprecatedDate: isValidISODate(str(r.deprecatedDate)) ? str(r.deprecatedDate) : '',
    sunsetDate: isValidISODate(str(r.sunsetDate)) ? str(r.sunsetDate) : '',
    replacement: safeReplacement(str(r.replacement)), sourceUrl: safeUrl(str(r.sourceUrl)), owner: str(r.owner),
    status: STATUSES.includes(r.status as Status) ? (r.status as Status) : 'watching',
    notes: str(r.notes),
    checklist: Array.isArray(r.checklist)
      ? r.checklist.filter(c => c && typeof c === 'object' && str((c as CheckItem).label))
          .map(c => ({ id: str((c as CheckItem).id) || uid(), label: str((c as CheckItem).label), done: Boolean((c as CheckItem).done) }))
      : [],
    history: Array.isArray(r.history)
      ? r.history.filter(h => h && typeof h === 'object' && str((h as HistoryEntry).note))
          .map(h => ({ at: str((h as HistoryEntry).at) || now, note: str((h as HistoryEntry).note) }))
      : [],
    sample: Boolean(r.sample), origin: str(r.origin) || undefined, lastChecked: str(r.lastChecked),
    createdAt: str(r.createdAt) || now, updatedAt: str(r.updatedAt) || now,
  };
}

// ---------- samples (opt-in, labelled) ----------

export const SAMPLE_NOTE =
  'SAMPLE — illustrative date relative to today, not an official deadline. Run the live EOL check or replace it with the vendor notice, then clear samples in Vault.';

/**
 * A realistic small-product stack spanning every urgency band. Versions are
 * real releases people still run; dates are relative offsets (so the board
 * never looks stale) and are labelled illustrative, never authoritative.
 */
export function sampleItems(now = new Date()): Tracked[] {
  const inDays = (d: number) => new Date(now.getTime() + d * 86400000).toISOString().slice(0, 10);
  const steps = (...labels: [string, boolean][]) => labels.map(([label, done]) => ({ id: uid(), label, done }));
  const mk = (p: Partial<Tracked>): Tracked => ({
    id: uid(), name: '', provider: '', kind: 'other', version: '', deprecatedDate: '',
    sunsetDate: '', replacement: '', sourceUrl: '', owner: '', status: 'watching',
    notes: SAMPLE_NOTE, checklist: [], history: [{ at: now.toISOString(), note: 'Sample record added' }],
    sample: true, lastChecked: '', createdAt: now.toISOString(), updatedAt: now.toISOString(), ...p,
  });
  return [
    mk({ name: 'Django', provider: 'Django Software Foundation', kind: 'framework', version: '4.2.7',
      deprecatedDate: inDays(-210), sunsetDate: inDays(-18), replacement: 'Django 5.2 LTS', owner: 'Backend',
      status: 'migrating', sourceUrl: 'https://endoflife.date/django',
      checklist: steps(['Upgrade in staging', true], ['Run test suite on 5.2', true], ['Deploy + watch error rates', false]) }),
    mk({ name: 'Payments API', provider: 'ExamplePay (fictional vendor)', kind: 'api', version: '2024-06-20',
      deprecatedDate: inDays(-120), sunsetDate: inDays(24), replacement: 'Payments API 2025-09-30', owner: 'You',
      checklist: steps(['Read the vendor migration guide', true], ['Swap SDK + webhook signatures', false], ['Replay test webhooks', false]) }),
    mk({ name: 'Redis', provider: 'Redis Ltd.', kind: 'other', version: '7.2.4',
      sunsetDate: inDays(58), replacement: 'Redis 8 / Valkey 8', owner: 'Platform', sourceUrl: 'https://endoflife.date/redis',
      checklist: steps(['Snapshot + restore drill', false], ['Check client library support', false]) }),
    mk({ name: 'Node.js', provider: 'OpenJS Foundation', kind: 'runtime', version: '22.11.0',
      sunsetDate: inDays(125), replacement: 'Node.js 24 LTS', owner: 'Platform', sourceUrl: 'https://endoflife.date/nodejs',
      checklist: steps(['Bump engines + CI image', false], ['Rebuild native modules', false]) }),
    mk({ name: 'Python', provider: 'Python Software Foundation', kind: 'runtime', version: '3.11.9',
      sunsetDate: inDays(309), replacement: 'Python 3.13', owner: 'Backend', sourceUrl: 'https://endoflife.date/python',
      checklist: steps(['Pin 3.13 in Docker + CI', false]) }),
    mk({ name: 'PostgreSQL', provider: 'PostgreSQL Global Development Group', kind: 'other', version: '15.8',
      sunsetDate: inDays(560), replacement: 'PostgreSQL 17', owner: 'Data', sourceUrl: 'https://endoflife.date/postgresql' }),
    mk({ name: 'React', provider: 'Meta', kind: 'framework', version: '18.3.1', sunsetDate: '',
      replacement: 'React 19', owner: 'Frontend', sourceUrl: 'https://endoflife.date/react',
      notes: `${SAMPLE_NOTE} React publishes no EOL date for this cycle, so this stays honestly unknown until a live check or vendor notice says otherwise.` }),
    mk({ name: 'Express', provider: 'OpenJS Foundation', kind: 'framework', version: '5.1.0', sunsetDate: '',
      replacement: '—', owner: 'Backend', sourceUrl: 'https://endoflife.date/express',
      notes: `${SAMPLE_NOTE} Express publishes no EOL date for v5 yet, so this stays honestly unknown — the live check confirms that instead of inventing one.` }),
  ];
}

/** Add samples without duplicating ones already on the board. */
export function mergeSamples(existing: Tracked[], samples: Tracked[]): { items: Tracked[]; added: number } {
  const have = new Set(existing.filter(i => i.sample).map(i => `${i.name.toLowerCase()}@${i.version}`));
  const fresh = samples.filter(smp => !have.has(`${smp.name.toLowerCase()}@${smp.version}`));
  return { items: [...fresh, ...existing], added: fresh.length };
}

// ---------- lockfile import (package-lock / yarn / go.mod / Cargo / composer) ----------

export type LockfileFormat = 'package-lock.json' | 'yarn.lock' | 'go.mod' | 'Cargo.lock' | 'composer.lock';

export interface LockfileResult {
  format: LockfileFormat;
  rows: ImportRow[];      // deduped by name+version
  skipped: number;        // malformed entries skipped, never guessed
  duplicates: number;     // exact name+version repeats removed
}

const lockRow = (name: string, version: string, format: LockfileFormat, dev = false): ImportRow => ({
  ...blankRow(), name, version,
  provider: name.startsWith('@') ? name.split('/')[0].slice(1) : '',
  kind: 'sdk', origin: format,
  notes: `${dev ? 'dev dependency' : 'dependency'} (from ${format})`,
});

function finishLock(format: LockfileFormat, raw: ImportRow[], skipped: number): LockfileResult {
  const seen = new Set<string>(); const rows: ImportRow[] = []; let duplicates = 0;
  for (const r of raw) {
    const key = `${r.name.toLowerCase()}@${r.version}`;
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key); rows.push(r);
  }
  return { format, rows, skipped, duplicates };
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** npm package-lock.json (lockfile v2/v3 `packages`, legacy v1 `dependencies` tree). */
export function parsePackageLock(text: string): LockfileResult {
  const data: unknown = JSON.parse(text); // throws on malformed JSON — caller reports it
  if (!isObj(data) || (!isObj(data.packages) && !isObj(data.dependencies))) {
    throw new Error('Not a package-lock.json: no "packages" or "dependencies" object.');
  }
  const raw: ImportRow[] = []; let skipped = 0;
  if (isObj(data.packages)) {
    for (const [path, entry] of Object.entries(data.packages)) {
      if (path === '') continue; // the project itself, not a dependency
      const name = path.split('node_modules/').pop() ?? '';
      if (!isObj(entry) || !name || typeof entry.version !== 'string' || !entry.version.trim() || entry.link === true) { skipped++; continue; }
      raw.push(lockRow(name, entry.version.trim(), 'package-lock.json', entry.dev === true));
    }
  } else if (isObj(data.dependencies)) {
    const walk = (deps: Record<string, unknown>) => {
      for (const [name, entry] of Object.entries(deps)) {
        if (!isObj(entry) || typeof entry.version !== 'string' || !entry.version.trim()) { skipped++; continue; }
        raw.push(lockRow(name, entry.version.trim(), 'package-lock.json', entry.dev === true));
        if (isObj(entry.dependencies)) walk(entry.dependencies);
      }
    };
    walk(data.dependencies);
  }
  return finishLock('package-lock.json', raw, skipped);
}

/** yarn.lock — classic v1 blocks and Berry (YAML) blocks. */
export function parseYarnLock(text: string): LockfileResult {
  const raw: ImportRow[] = []; let skipped = 0;
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#'));
    if (!lines.length) continue;
    const head = lines[0].trim();
    if (head.startsWith('__metadata')) continue; // Berry metadata, not a dependency
    // Header keys: "react@^19.0.0":  /  react@^19:  /  "@scope/pkg@npm:^1":  (first key wins)
    const key = head.replace(/:$/, '').split(/,\s*/)[0].replace(/^"|"$/g, '');
    const nameMatch = key.match(/^(@[^/]+\/[^@]+|[^@]+)@/);
    const versionLine = lines.slice(1).map(l => l.trim()).find(l => /^version:?\s/.test(l));
    const version = versionLine?.replace(/^version:?\s*/, '').replace(/^"|"$/g, '').trim() ?? '';
    if (!nameMatch || !version || !/^\d/.test(version)) { skipped++; continue; }
    raw.push(lockRow(nameMatch[1], version, 'yarn.lock'));
  }
  if (!raw.length && !skipped) throw new Error('Not a yarn.lock: no dependency blocks found.');
  return finishLock('yarn.lock', raw, skipped);
}

/** go.mod — `require` lines only; module/go/replace/exclude are not dependencies. */
export function parseGoMod(text: string): LockfileResult {
  const raw: ImportRow[] = []; let skipped = 0; let inRequire = false; let sawModule = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('//')[0].trim();
    if (!line) continue;
    if (/^module\s+\S+/.test(line)) { sawModule = true; continue; }
    if (/^require\s*\(\s*$/.test(line)) { inRequire = true; continue; }
    if (inRequire && line === ')') { inRequire = false; continue; }
    const m = line.match(/^(?:require\s+)?(\S+)\s+(v\d[^\s]*)$/);
    if (inRequire || /^require\s/.test(line)) {
      if (m) raw.push(lockRow(m[1], m[2].replace(/^v/, ''), 'go.mod'));
      else skipped++; // a require entry we cannot read exactly is counted, not guessed
      continue;
    }
    // go/toolchain/replace/exclude/retract directives: not tracked dependencies.
  }
  if (!sawModule && !raw.length) throw new Error('Not a go.mod: no module line or require entries found.');
  return finishLock('go.mod', raw, skipped);
}

/** Cargo.lock — [[package]] blocks with name + version. */
export function parseCargoLock(text: string): LockfileResult {
  const raw: ImportRow[] = []; let skipped = 0;
  const blocks = text.split(/\[\[package\]\]/).slice(1);
  if (!blocks.length) throw new Error('Not a Cargo.lock: no [[package]] blocks found.');
  for (const block of blocks) {
    const body = block.split(/\[\[/)[0];
    const name = body.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
    const version = body.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];
    if (!name || !version) { skipped++; continue; }
    raw.push(lockRow(name, version, 'Cargo.lock'));
  }
  return finishLock('Cargo.lock', raw, skipped);
}

/** composer.lock — packages + packages-dev arrays. */
export function parseComposerLock(text: string): LockfileResult {
  const data: unknown = JSON.parse(text);
  if (!isObj(data) || (!Array.isArray(data.packages) && !Array.isArray(data['packages-dev']))) {
    throw new Error('Not a composer.lock: no "packages" array.');
  }
  const raw: ImportRow[] = []; let skipped = 0;
  const add = (list: unknown, dev: boolean) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!isObj(entry) || typeof entry.name !== 'string' || !entry.name.trim()
        || typeof entry.version !== 'string' || !entry.version.trim()) { skipped++; continue; }
      raw.push(lockRow(entry.name.trim(), entry.version.trim().replace(/^v(?=\d)/, ''), 'composer.lock', dev));
    }
  };
  add(data.packages, false); add(data['packages-dev'], true);
  return finishLock('composer.lock', raw, skipped);
}

/** Detect lockfile format by filename first, then by content shape. */
export function detectLockfile(text: string, filename = ''): LockfileFormat | null {
  const f = filename.toLowerCase();
  if (f.endsWith('package-lock.json')) return 'package-lock.json';
  if (f.endsWith('yarn.lock')) return 'yarn.lock';
  if (f.endsWith('go.mod')) return 'go.mod';
  if (f.endsWith('cargo.lock')) return 'Cargo.lock';
  if (f.endsWith('composer.lock')) return 'composer.lock';
  const t = text.trim();
  if (t.includes('[[package]]')) return 'Cargo.lock';
  if (/^module\s+\S+/m.test(t) && /^require[\s(]/m.test(t)) return 'go.mod';
  if (t.startsWith('{')) {
    try {
      const d: unknown = JSON.parse(t);
      if (isObj(d) && (isObj(d.packages) || 'lockfileVersion' in d)) return 'package-lock.json';
      if (isObj(d) && Array.isArray(d.packages)) return 'composer.lock';
    } catch { return null; }
    return null;
  }
  if (/^"?@?[\w./-]+@[^:\n]+":?\s*$/m.test(t) && /^\s+version:?\s/m.test(t)) return 'yarn.lock';
  return null;
}

export function parseLockfile(text: string, filename = ''): LockfileResult {
  const format = detectLockfile(text, filename);
  if (!format) throw new Error('Could not recognise that lockfile. Supported: package-lock.json, yarn.lock, go.mod, Cargo.lock, composer.lock.');
  switch (format) {
    case 'package-lock.json': return parsePackageLock(text);
    case 'yarn.lock': return parseYarnLock(text);
    case 'go.mod': return parseGoMod(text);
    case 'Cargo.lock': return parseCargoLock(text);
    case 'composer.lock': return parseComposerLock(text);
  }
}

// ---------- re-import diff ----------

/** -1/0/1 for dotted numeric versions; null when either side is not comparable. */
export function compareVersions(a: string, b: string): number | null {
  const pa = a.trim().replace(/^v(?=\d)/i, ''), pb = b.trim().replace(/^v(?=\d)/i, '');
  if (!/^\d+(\.\d+)*([-.+].*)?$/.test(pa) || !/^\d+(\.\d+)*([-.+].*)?$/.test(pb)) return null;
  const na = pa.split(/[-+]/)[0].split('.').map(Number);
  const nb = pb.split(/[-+]/)[0].split('.').map(Number);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const d = (na[i] ?? 0) - (nb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return pa === pb ? 0 : null; // same core, different suffix: direction unknown
}

export interface VersionChange { item: Tracked; row: ImportRow; direction: 'upgraded' | 'downgraded' | 'changed' }
export interface ImportDiff {
  added: ImportRow[];            // not tracked before
  changed: VersionChange[];      // tracked, version differs (direction from old -> new)
  unchanged: ImportRow[];        // same name+version already tracked
  removed: Tracked[];            // previously imported from the same origin, absent now
}

/** Origin of a stored record, incl. legacy records that only carry it in notes. */
export function originOf(item: Tracked): string {
  if (item.origin) return item.origin;
  const m = item.notes.match(/from (package-lock\.json|yarn\.lock|go\.mod|Cargo\.lock|composer\.lock|package\.json|requirements\.txt)/i);
  return m ? m[1] : '';
}

/**
 * Diff an incoming import against the ledger. Samples never participate.
 * "Removed" is scoped to records previously imported from the same origin
 * file, so manual records and other projects are never flagged as removed.
 */
export function diffImport(existing: Tracked[], rows: ImportRow[]): ImportDiff {
  const real = existing.filter(i => !i.sample);
  const byKey = new Map(real.map(i => [`${i.name.toLowerCase()}@${i.version}`, i]));
  const byName = new Map<string, Tracked[]>();
  for (const i of real) byName.set(i.name.toLowerCase(), [...(byName.get(i.name.toLowerCase()) ?? []), i]);
  const incomingByName = new Map<string, ImportRow[]>();
  for (const r of rows) incomingByName.set(r.name.toLowerCase(), [...(incomingByName.get(r.name.toLowerCase()) ?? []), r]);

  const diff: ImportDiff = { added: [], changed: [], unchanged: [], removed: [] };
  const changedIds = new Set<string>();
  for (const row of rows) {
    if (byKey.has(`${row.name.toLowerCase()}@${row.version}`)) { diff.unchanged.push(row); continue; }
    const sameName = byName.get(row.name.toLowerCase()) ?? [];
    // A version change is only unambiguous with one tracked + one incoming copy.
    if (sameName.length === 1 && (incomingByName.get(row.name.toLowerCase())?.length ?? 0) === 1) {
      const cmp = compareVersions(row.version, sameName[0].version);
      diff.changed.push({ item: sameName[0], row, direction: cmp === null || cmp === 0 ? 'changed' : cmp > 0 ? 'upgraded' : 'downgraded' });
      changedIds.add(sameName[0].id);
    } else diff.added.push(row);
  }
  const origins = new Set(rows.map(r => r.origin).filter(Boolean));
  if (origins.size) {
    const incomingKeys = new Set(rows.map(r => `${r.name.toLowerCase()}@${r.version}`));
    diff.removed = real.filter(i => origins.has(originOf(i))
      && !incomingKeys.has(`${i.name.toLowerCase()}@${i.version}`) && !changedIds.has(i.id));
  }
  return diff;
}

export interface ApplyImportResult {
  items: Tracked[]; added: number; updated: number; removed: number;
  unchanged: number; samplesCleared: number;
}

/**
 * Apply an import diff. New rows are added, version changes update the
 * existing record in place (checklist/owner/status preserved; the old
 * sunset date belonged to the old version, so it resets to unknown until
 * a live check re-dates it), removed rows are deleted only on request.
 * A real import auto-clears SAMPLE records.
 */
export function applyImport(existing: Tracked[], rows: ImportRow[],
  opts: { updateChanged?: boolean; removeMissing?: boolean; now?: string } = {}): ApplyImportResult {
  const now = opts.now ?? new Date().toISOString();
  const diff = diffImport(existing, rows);
  const realRows = rows.filter(r => !r.sample);
  const samplesCleared = realRows.length ? existing.filter(i => i.sample).length : 0;
  let items = realRows.length ? existing.filter(i => !i.sample) : [...existing];

  let updated = 0;
  if (opts.updateChanged !== false) {
    for (const c of diff.changed) {
      items = items.map(i => i.id !== c.item.id ? i : {
        ...i, version: c.row.version, origin: c.row.origin ?? i.origin,
        sunsetDate: c.row.sunsetDate || '', deprecatedDate: c.row.deprecatedDate || '',
        lastChecked: c.row.sunsetDate ? i.lastChecked : '',
        updatedAt: now,
        history: [...i.history, { at: now, note: `Re-import (${c.row.origin ?? 'import'}): ${c.direction} ${c.item.version || 'unpinned'} -> ${c.row.version || 'unpinned'}${c.row.sunsetDate ? `; sunset ${c.row.sunsetDate} from import` : '; sunset reset to unknown until a live check'}` }],
      });
      updated++;
    }
  }
  let removed = 0;
  if (opts.removeMissing) {
    const ids = new Set(diff.removed.map(i => i.id));
    removed = items.filter(i => ids.has(i.id)).length;
    items = items.filter(i => !ids.has(i.id));
  }
  const existingKeys = new Set(items.map(i => `${i.name.toLowerCase()}@${i.version}`));
  const fresh: Tracked[] = diff.added
    .filter(r => !r.sample || !existingKeys.has(`${r.name.toLowerCase()}@${r.version}`))
    .map(r => ({
    id: uid(), name: r.name, provider: r.provider, kind: r.kind, version: r.version,
    deprecatedDate: r.deprecatedDate, sunsetDate: r.sunsetDate, replacement: safeReplacement(r.replacement),
    sourceUrl: safeUrl(r.sourceUrl), owner: r.owner, status: r.status, notes: r.notes,
    checklist: [], history: [{ at: now, note: `Imported${r.origin ? ` from ${r.origin}` : ''}` }],
    sample: r.sample, origin: r.origin, lastChecked: '', createdAt: now, updatedAt: now,
  }));
  return { items: [...fresh, ...items], added: fresh.length, updated, removed, unchanged: diff.unchanged.length, samplesCleared };
}

/** First real action (add / import / live check) auto-clears SAMPLE records. */
export function clearSamplesForRealAction(items: Tracked[], keepId?: string): { items: Tracked[]; cleared: number } {
  const kept = items.filter(i => !i.sample || i.id === keepId)
    .map(i => i.id === keepId && i.sample ? { ...i, sample: false } : i);
  return { items: kept, cleared: items.length - kept.length };
}

// ---------- live EOL application (single + enrich-all share this) ----------

export type EolOutcome = 'dated' | 'unpublished' | 'already-eol' | 'no-cycle' | 'no-source' | 'failed';

export interface EolApplication { item: Tracked; outcome: EolOutcome; cycle: EolCycle | null; eol: string }

/**
 * Fold one successful endoflife.date response into a record. A published
 * date replaces the sunset and carries its source; an unpublished/already-
 * EOL/no-cycle result keeps any manual date and stays honestly unknown
 * from the live source — it never reads as safe or as a fabricated date.
 */
export function applyEolCheck(item: Tracked, cycles: EolCycle[], sourceUrl: string, checkedAt: string): EolApplication {
  const cycle = matchCycle(cycles, item.version);
  const eol = eolDateOf(cycle);
  const slug = sourceUrl.replace(/^https:\/\/endoflife\.date\//, '');
  const marker = cycle ? `endoflife.date cycle ${cycle.cycle}` : '';
  const outcome: EolOutcome = eol ? 'dated' : !cycle ? 'no-cycle' : cycle.eol === true ? 'already-eol' : 'unpublished';
  const next: Tracked = {
    ...item, lastChecked: checkedAt, updatedAt: checkedAt,
    sunsetDate: eol || item.sunsetDate,
    sourceUrl: eol ? sourceUrl : (item.sourceUrl || sourceUrl),
    notes: cycle && !item.notes.includes(marker)
      ? `${item.notes ? item.notes + ' · ' : ''}${marker}${cycle.latest ? `, latest ${cycle.latest}` : ''}${eol ? `, EOL ${eol}` : `, EOL ${eolLabel(cycle)}`}`
      : item.notes,
    history: [...item.history, { at: checkedAt, note: `Live EOL check (${slug}, source ${sourceUrl})${eol ? ` -> sunset ${eol}` : cycle ? ` -> cycle ${cycle.cycle}, EOL ${eolLabel(cycle)}` : ' -> no cycle matches this version (unknown)'}` }],
  };
  return { item: next, outcome, cycle, eol };
}

// ---------- backup export / restore (round-trip) ----------

/** Serialize a backup with unsafe links/secrets stripped, samples labelled. */
export function serializeBackup(items: Tracked[]): string {
  return JSON.stringify(items.map(i => ({
    ...i, sourceUrl: safeUrl(i.sourceUrl), replacement: safeReplacement(i.replacement),
  })), null, 2);
}

export interface RestoreResult { items: Tracked[]; skipped: number }

/** Parse a backup: invalid/duplicate records are skipped and counted. */
export function parseBackup(text: string): RestoreResult {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('Not a VersionDusk JSON backup (expected a list of records).');
  const seenIds = new Set<string>(); const items: Tracked[] = []; let skipped = 0;
  for (const raw of data) {
    const clean = normalizeTracked(raw);
    if (!clean || seenIds.has(clean.id)) { skipped++; continue; }
    seenIds.add(clean.id); items.push(clean);
  }
  return { items, skipped };
}
