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
  return now.toISOString().slice(0, 10);
}

/** Exact whole days from `fromISO` to `toISO` (negative = past). Null if invalid/empty. */
export function daysUntil(toISO: string, fromISO = todayISO()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return null;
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
  sunsetDate: string; replacement: string; sourceUrl: string; owner: string; notes: string;
}

const blankRow = (): ImportRow => ({ name: '', provider: '', kind: 'other', version: '', sunsetDate: '', replacement: '', sourceUrl: '', owner: '', notes: '' });

/** Clean a semver range like ^18.2.0 / >=3.11,<3.13 / ~=2.31 to a plain version. */
export function cleanVersion(raw: string): string {
  const m = raw.match(/(\d+(?:\.\d+){0,3})/);
  return m ? m[1] : raw.trim();
}

/** Parse package.json text -> dependency rows. Throws on invalid JSON. */
export function parsePackageJson(text: string): ImportRow[] {
  const data = JSON.parse(text);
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
    const line = rawLine.split('#')[0].trim();
    if (!line || line.startsWith('-')) continue;
    const m = line.match(/^([A-Za-z0-9_.\-]+)\s*(?:\[[^\]]*\])?\s*(.*)$/);
    if (!m) continue;
    const row = blankRow();
    row.name = m[1];
    row.kind = 'sdk';
    row.version = m[2] ? cleanVersion(m[2]) : '';
    row.notes = 'from requirements.txt';
    rows.push(row);
  }
  return rows;
}

// ---------- CSV ----------

const CSV_COLS = ['name', 'provider', 'kind', 'version', 'deprecatedDate', 'sunsetDate', 'replacement', 'sourceUrl', 'owner', 'status', 'notes'] as const;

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
      version: r.version ?? '', sunsetDate: /^\d{4}-\d{2}-\d{2}$/.test(r.sunsetDate ?? '') ? r.sunsetDate : '',
      replacement: r.replacement ?? '', sourceUrl: r.sourceUrl ?? '', owner: r.owner ?? '', notes: r.notes ?? '',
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
  const ts = v.match(/^@?(\d{9,})$/); // RFC 9745 allows @<unix-seconds>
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
  python: 'python', django: 'django', flask: 'flask',
  react: 'react', angular: 'angular', vue: 'vue', 'vue.js': 'vue',
  php: 'php', laravel: 'laravel', ruby: 'ruby', rails: 'rails',
  go: 'go', golang: 'go', java: 'java', dotnet: 'dotnet', '.net': 'dotnet',
  postgresql: 'postgresql', postgres: 'postgresql', mysql: 'mysql',
  mongodb: 'mongodb', redis: 'redis', elasticsearch: 'elasticsearch',
  kubernetes: 'kubernetes', docker: 'docker-engine',
  ubuntu: 'ubuntu', debian: 'debian', android: 'android',
  typescript: 'typescript', webpack: 'webpack', vite: 'vite',
  wordpress: 'wordpress', drupal: 'drupal', joomla: 'joomla',
  mariadb: 'mariadb', sqlite: 'sqlite', nginx: 'nginx', apache: 'apache-http-server',
};

export function eolSlugFor(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (EOL_PRODUCTS[key]) return EOL_PRODUCTS[key];
  const scope = key.match(/^@([^/]+)\//)?.[1];
  if (scope && EOL_PRODUCTS[scope]) return EOL_PRODUCTS[scope];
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

export function eolDateOf(cycle: EolCycle | null): string {
  if (!cycle || typeof cycle.eol !== 'string') return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(cycle.eol) ? cycle.eol : '';
}

// ---------- samples (opt-in, labelled) ----------

export function sampleItems(now = new Date()): Tracked[] {
  const mk = (p: Partial<Tracked>): Tracked => ({
    id: uid(), name: '', provider: '', kind: 'other', version: '', deprecatedDate: '',
    sunsetDate: '', replacement: '', sourceUrl: '', owner: '', status: 'watching',
    notes: '', checklist: [], history: [{ at: now.toISOString(), note: 'Sample record added' }],
    sample: true, lastChecked: '', createdAt: now.toISOString(), updatedAt: now.toISOString(), ...p,
  });
  const inDays = (d: number) => new Date(now.getTime() + d * 86400000).toISOString().slice(0, 10);
  return [
    mk({ name: 'Sample: Payments API v1', provider: 'ExamplePay', kind: 'api', version: 'v1', sunsetDate: inDays(24), replacement: 'Payments API v2', owner: 'You', notes: 'SAMPLE — delete me. Shows a critical countdown.' }),
    mk({ name: 'Sample: Node.js', provider: 'OpenJS Foundation', kind: 'runtime', version: '20', sunsetDate: inDays(128), replacement: 'Node.js 22 LTS', owner: 'You', notes: 'SAMPLE — run the live EOL check for the real date.' }),
    mk({ name: 'Sample: Legacy Maps SDK', provider: 'ExampleMaps', kind: 'sdk', version: '3.x', sunsetDate: inDays(-9), replacement: 'Maps SDK 4', owner: 'You', status: 'migrating', notes: 'SAMPLE — already sunset, migration in progress.' }),
  ];
}
