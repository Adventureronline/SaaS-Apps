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
  sourceUrl: string; owner: string; status: Status; notes: string; sample?: boolean;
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
      row.notes = dev ? 'devDependency (from package.json)' : 'dependency (from package.json)';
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
    row.version = cleanVersion(node); row.notes = 'engines.node (from package.json)';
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
    row.notes = 'from requirements.txt';
    rows.push(row);
  }
  return rows;
}

// ---------- CSV ----------

const CSV_COLS = ['name', 'provider', 'kind', 'version', 'deprecatedDate', 'sunsetDate', 'replacement', 'sourceUrl', 'owner', 'status', 'notes', 'sample'] as const;

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

export function toCsv(items: Tracked[]): string {
  const lines = [CSV_COLS.join(',')];
  for (const it of items) lines.push(CSV_COLS.map(c => csvCell(String(it[c] ?? ''))).join(','));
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
      replacement: r.replacement ?? '', sourceUrl: r.sourceUrl ?? '', owner: r.owner ?? '',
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

/** Pick the cycle matching a version in use ("20.11.0" -> cycle "20"; "3.11.4" -> "3.11"). */
export function matchCycle(cycles: EolCycle[], version: string): EolCycle | null {
  if (!cycles.length) return null;
  const v = cleanVersion(version);
  const parts = v.split('.');
  for (let n = parts.length; n >= 1; n--) {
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
    replacement: str(r.replacement), sourceUrl: str(r.sourceUrl), owner: str(r.owner),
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
    sample: Boolean(r.sample), lastChecked: str(r.lastChecked),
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
