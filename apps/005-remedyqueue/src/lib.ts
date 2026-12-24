// RemedyQueue core logic — pure, tested. No network here.
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'none';
export type Status = 'new' | 'triaged' | 'in-progress' | 'fixed' | 'verified' | 'risk-accepted' | 'false-positive';
export type Exposure = 'internet' | 'internal' | 'isolated';
export interface Finding {
  id: string; cve: string; title: string; asset: string;
  cvss: number | null; epss: number | null; kev: boolean; kevDue: string;
  exposure: Exposure; importance: 'critical' | 'high' | 'normal'; owner: string; status: Status;
  discovered: string; dueOverride: string;
  fix: string; evidence: string; source: string;
  history: { at: string; what: string }[];
  sample?: boolean;
}
export interface SlaPolicy { critical: number; high: number; medium: number; low: number; none: number }
export const DEFAULT_SLA: SlaPolicy = { critical: 7, high: 14, medium: 30, low: 90, none: 90 }; // recommended defaults, not compliance
export const OPEN: Status[] = ['new', 'triaged', 'in-progress'];
export const isOpen = (f: Finding) => OPEN.includes(f.status);
export const severityOf = (cvss: number | null): Severity =>
  cvss == null ? 'medium' : cvss >= 9 ? 'critical' : cvss >= 7 ? 'high' : cvss >= 4 ? 'medium' : cvss > 0 ? 'low' : 'none';
const DAY = 86400000;
export const parseDate = (s: string) => { const t = Date.parse(s + 'T00:00:00Z'); return Number.isNaN(t) ? null : t; };
export const addDays = (iso: string, days: number) => {
  const t = parseDate(iso); if (t == null) return '';
  return new Date(t + days * DAY).toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) => {
  const x = parseDate(a), y = parseDate(b);
  return x == null || y == null ? null : Math.round((y - x) / DAY);
};
export const todayISO = () => new Date().toISOString().slice(0, 10);
export function dueDate(f: Finding, sla: SlaPolicy): string {
  if (f.dueOverride) return f.dueOverride;
  let due = addDays(f.discovered, sla[severityOf(f.cvss)]);
  if (f.kev) { const t = addDays(f.discovered, 3); if (t && t < due) due = t; } // KEV target: 3 days
  if (f.kev && f.kevDue && due && f.kevDue >= f.discovered && f.kevDue < due) due = f.kevDue;
  return due;
}
export const daysLeft = (f: Finding, sla: SlaPolicy, today = todayISO()) => daysBetween(today, dueDate(f, sla));
export const isOverdue = (f: Finding, sla: SlaPolicy, today = todayISO()) =>
  isOpen(f) && (daysLeft(f, sla, today) ?? 1) < 0;
export const ageDays = (f: Finding, today = todayISO()) => daysBetween(f.discovered, today) ?? 0;
export const agingBucket = (f: Finding, today = todayISO()) => {
  const a = ageDays(f, today);
  return a <= 7 ? '0-7d' : a <= 30 ? '8-30d' : a <= 90 ? '31-90d' : '90d+';
};
export interface ScorePart { label: string; points: number }
export function priority(f: Finding, sla: SlaPolicy, today = todayISO()): { score: number; parts: ScorePart[]; band: string; why: string } {
  const parts: ScorePart[] = [];
  const add = (label: string, points: number) => parts.push({ label, points });
  if (f.cvss == null) add('CVSS unknown (not scored as zero risk)', 0);
  else add(`CVSS ${f.cvss}`, f.cvss >= 9 ? 25 : f.cvss >= 7 ? 18 : f.cvss >= 4 ? 10 : f.cvss > 0 ? 4 : 0);
  if (f.epss == null) add('EPSS unknown - run CVE lookup', 0);
  else add(`EPSS ${(f.epss * 100).toFixed(1)}% exploit probability`, f.epss >= .5 ? 20 : f.epss >= .1 ? 14 : f.epss >= .01 ? 7 : 2);
  add(f.kev ? 'CISA KEV - known exploited' : 'Not in CISA KEV (as last checked)', f.kev ? 25 : 0);
  add(`Exposure: ${f.exposure}`, f.exposure === 'internet' ? 15 : f.exposure === 'internal' ? 5 : 0);
  add(`Asset importance: ${f.importance}`, f.importance === 'critical' ? 15 : f.importance === 'high' ? 10 : 3);
  const score = Math.min(100, parts.reduce((t, p) => t + p.points, 0));
  let band = score >= 75 ? 'P1' : score >= 55 ? 'P2' : score >= 30 ? 'P3' : 'P4';
  if (f.kev) band = 'P1'; // override: known-exploited is always P1
  else if (f.exposure === 'internet' && (f.cvss ?? 0) >= 9 && (band === 'P3' || band === 'P4')) band = 'P2';
  const dl = daysLeft(f, sla, today);
  const why = [f.kev && 'actively exploited (KEV)', f.exposure === 'internet' && 'internet-facing',
    dl != null && dl < 0 && `overdue ${-dl}d`, (f.epss ?? 0) >= .5 && 'high exploit probability']
    .filter(Boolean).join(', ') || 'standard queue order';
  return { score, parts, band, why };
}
export const queueOrder = (fs: Finding[], sla: SlaPolicy, today = todayISO()) =>
  [...fs].sort((a, b) =>
    Number(isOpen(b)) - Number(isOpen(a)) ||
    priority(b, sla, today).score - priority(a, sla, today).score ||
    (daysLeft(a, sla, today) ?? 9999) - (daysLeft(b, sla, today) ?? 9999));
export function cvssFromVector(vector: string): number | null {
  const m: Record<string, string> = {};
  for (const part of vector.split('/')) { const [k, v] = part.split(':'); if (k && v) m[k] = v; }
  const AV: Record<string, number> = { N: .85, A: .62, L: .55, P: .2 };
  const AC: Record<string, number> = { L: .77, H: .44 };
  const UI: Record<string, number> = { N: .85, R: .62 };
  const CIA: Record<string, number> = { H: .56, L: .22, N: 0 };
  if (!(m.AV in AV) || !(m.AC in AC) || !(m.UI in UI) || !(m.C in CIA)) return null;
  const scope = m.S === 'C';
  const PR: Record<string, number> = scope ? { N: .85, L: .68, H: .5 } : { N: .85, L: .62, H: .27 };
  if (!(m.PR in PR)) return null;
  const iss = 1 - (1 - CIA[m.C]) * (1 - (CIA[m.I] ?? 0)) * (1 - (CIA[m.A] ?? 0));
  const impact = scope ? 7.52 * (iss - .029) - 3.25 * Math.pow(Math.max(iss - .02, 0), 15) : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploit = 8.22 * AV[m.AV] * AC[m.AC] * PR[m.PR] * UI[m.UI];
  const raw = scope ? Math.min(1.08 * (impact + exploit), 10) : Math.min(impact + exploit, 10);
  return Math.ceil(raw * 10) / 10;
}
export interface CveIntel { cve: string; title: string; summary: string; cvss: number | null; vector: string; cvssSeverity: string; published: string; references: string[]; sources: string[]; epss: number | null; epssPercentile: number | null; kev: boolean | null; kevDue: string; kevName: string }
export const emptyIntel = (cve: string): CveIntel => ({ cve, title: '', summary: '', cvss: null, vector: '', cvssSeverity: '', published: '', references: [], sources: [], epss: null, epssPercentile: null, kev: null, kevDue: '', kevName: '' });
export function parseNvd(json: any, cve: string): Partial<CveIntel> | null {
  const c = (json?.vulnerabilities ?? []).find((v: any) => v?.cve?.id === cve)?.cve ?? json?.vulnerabilities?.[0]?.cve;
  if (!c) return null;
  const desc = (c.descriptions ?? []).find((d: any) => d.lang === 'en')?.value ?? '';
  const metrics = c.metrics ?? {};
  const order: [string, string][] = [['cvssMetricV31', 'Primary'], ['cvssMetricV40', 'Primary'], ['cvssMetricV31', 'Secondary'], ['cvssMetricV40', 'Secondary'], ['cvssMetricV30', 'Primary'], ['cvssMetricV30', 'Secondary'], ['cvssMetricV2', 'Primary'], ['cvssMetricV2', 'Secondary']];
  let chosen: any = null;
  for (const [key, type] of order) { chosen = (metrics[key] ?? []).find((m: any) => m.type === type); if (chosen) break; }
  if (!chosen) for (const key of Object.keys(metrics)) { if (metrics[key]?.[0]?.cvssData) { chosen = metrics[key][0]; break; } }
  const data = chosen?.cvssData ?? {};
  const title = desc.split(/(?<=[.!?])\s/)[0]?.slice(0, 140) ?? '';
  return { cve, title, summary: desc.slice(0, 900), cvss: typeof data.baseScore === 'number' ? data.baseScore : null,
    vector: data.vectorString ?? '', cvssSeverity: data.baseSeverity ?? '',
    published: String(c.published ?? '').slice(0, 10),
    references: (c.references ?? []).map((r: any) => r.url).filter(Boolean).slice(0, 8), sources: ['NVD'] };
}
// Chain merge: NVD primary; OSV only fills gaps. Never overwrites real NVD data.
export function mergeIntel(cve: string, nvd: Partial<CveIntel> | null, osv: Partial<CveIntel> | null): CveIntel {
  const out = emptyIntel(cve);
  const fill = (p: Partial<CveIntel> | null, source: string) => {
    if (!p) return;
    let used = false;
    if (!out.title && p.title) { out.title = p.title; used = true; }
    if (!out.summary && p.summary) { out.summary = p.summary; used = true; }
    if (out.cvss == null && p.cvss != null) { out.cvss = p.cvss; out.vector = p.vector ?? out.vector; out.cvssSeverity = p.cvssSeverity ?? out.cvssSeverity; used = true; }
    if (!out.published && p.published) { out.published = p.published; used = true; }
    if (!out.references.length && p.references?.length) { out.references = p.references; used = true; }
    if (used && !out.sources.includes(source)) out.sources.push(source);
  };
  fill(nvd, 'NVD'); fill(osv, 'OSV.dev');
  return out;
}
export function parseOsv(json: any, cve: string): Partial<CveIntel> {
  const sev = (json?.severity ?? []).find((s: any) => String(s.type).startsWith('CVSS'));
  const vector = sev?.score ?? '';
  return { cve, title: json?.summary ?? '', summary: String(json?.details ?? '').slice(0, 600),
    vector, cvss: vector ? cvssFromVector(vector) : null, published: String(json?.published ?? '').slice(0, 10) };
}
export function parseEpss(json: any, cve: string): { epss: number | null; percentile: number | null } {
  const row = (json?.data ?? []).find((d: any) => d.cve === cve);
  return row ? { epss: parseFloat(row.epss), percentile: parseFloat(row.percentile) } : { epss: null, percentile: null };
}
export function parseKevCatalog(json: any): Map<string, { dueDate: string; name: string; dateAdded: string }> {
  const map = new Map<string, { dueDate: string; name: string; dateAdded: string }>();
  for (const v of json?.vulnerabilities ?? []) if (v.cveID) map.set(v.cveID, { dueDate: v.dueDate ?? '', name: v.vulnerabilityName ?? '', dateAdded: v.dateAdded ?? '' });
  return map;
}
export const kevCatalogMeta = (json: any) => ({ dateReleased: String(json?.dateReleased ?? '').slice(0, 10), catalogVersion: String(json?.catalogVersion ?? ''), count: Number(json?.count ?? json?.vulnerabilities?.length ?? 0) });
export const KEV_MIRROR_URL = 'https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json';
export const normalizeCve = (s: string) => {
  const m = s.trim().toUpperCase().match(/CVE-\d{4}-\d{4,}/);
  return m ? m[0] : '';
};
export const csvEscape = (v: string) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
const pick = (h: string[], names: string[]) => h.findIndex(x => names.includes(x.trim().toLowerCase().replace(/[\s_-]/g, '')));
export function findingsFromCsv(text: string, existing: Finding[], today = todayISO()): { rows: Finding[]; skipped: string[] } {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], skipped: ['No data rows found'] };
  const h = table[0];
  const ix = {
    cve: pick(h, ['cve', 'cveid', 'id', 'vulnerability', 'vulnid']),
    title: pick(h, ['title', 'name', 'vulnerabilityname', 'summary', 'pluginname']),
    asset: pick(h, ['asset', 'host', 'hostname', 'ip', 'ipaddress', 'target', 'system']),
    cvss: pick(h, ['cvss', 'cvssscore', 'score', 'cvssv3', 'cvss3score']),
    severity: pick(h, ['severity', 'risk', 'priority']),
    owner: pick(h, ['owner', 'assignee', 'team']),
    discovered: pick(h, ['discovered', 'firstseen', 'found', 'date', 'discoverydate']),
    status: pick(h, ['status', 'state']),
    exposure: pick(h, ['exposure', 'internetfacing', 'zone']),
  };
  const sevCvss: Record<string, number> = { critical: 9.5, high: 8, medium: 5.5, moderate: 5.5, low: 2.5, info: 0, none: 0 };
  const seen = new Set(existing.map(f => `${f.cve}|${f.asset.toLowerCase()}`));
  const rows: Finding[] = [], skipped: string[] = [];
  table.slice(1).forEach((r, i) => {
    const get = (k: number) => (k >= 0 ? (r[k] ?? '').trim() : '');
    const cve = normalizeCve(get(ix.cve)) || get(ix.cve).toUpperCase();
    const asset = get(ix.asset) || 'unknown-asset';
    if (!cve && !get(ix.title)) { skipped.push(`Row ${i + 2}: no CVE or title`); return; }
    const key = `${cve}|${asset.toLowerCase()}`;
    if (seen.has(key)) { skipped.push(`Row ${i + 2}: duplicate ${cve} on ${asset}`); return; }
    seen.add(key);
    let cvss: number | null = parseFloat(get(ix.cvss));
    if (Number.isNaN(cvss)) cvss = sevCvss[get(ix.severity).toLowerCase()] ?? null;
    const discRaw = get(ix.discovered);
    const disc = /^\d{4}-\d{2}-\d{2}/.test(discRaw) ? discRaw.slice(0, 10) : today;
    const st = get(ix.status).toLowerCase().replace(/[\s_]/g, '-');
    const status: Status = (['new', 'triaged', 'in-progress', 'fixed', 'verified', 'risk-accepted', 'false-positive'] as string[]).includes(st) ? st as Status
      : st === 'open' ? 'new' : st === 'closed' || st === 'resolved' ? 'fixed' : 'new';
    const exp = get(ix.exposure).toLowerCase();
    rows.push({
      id: 'f' + Math.random().toString(36).slice(2, 9), cve, title: get(ix.title) || cve, asset,
      cvss, epss: null, kev: false, kevDue: '',
      importance: 'normal', exposure: exp.includes('internet') || exp === 'yes' || exp === 'true' ? 'internet' : exp.includes('isolated') ? 'isolated' : 'internal',
      owner: get(ix.owner), status, discovered: disc, dueOverride: '', fix: '', evidence: '',
      source: 'CSV import', history: [{ at: today, what: 'Imported from CSV (KEV/EPSS not checked)' }],
    });
  });
  return { rows, skipped };
}
export function findingsToCsv(fs: Finding[], sla: SlaPolicy): string {
  const head = ['cve', 'title', 'asset', 'cvss', 'severity', 'epss', 'kev', 'exposure', 'owner', 'status', 'discovered', 'due', 'fix'];
  const lines = fs.map(f => [f.cve, f.title, f.asset, f.cvss ?? '', severityOf(f.cvss), f.epss ?? '', f.kev ? 'yes' : 'no', f.exposure, f.owner, f.status, f.discovered, dueDate(f, sla), f.fix].map(x => csvEscape(String(x))).join(','));
  return [head.join(','), ...lines].join('\n');
}
export function samples(today = todayISO()): Finding[] {
  const mk = (p: Partial<Finding> & { cve: string }): Finding => ({
    id: 's' + Math.random().toString(36).slice(2, 8), title: '', asset: '', cvss: null, epss: null, kev: false, kevDue: '',
    exposure: 'internal', importance: 'normal', owner: '', status: 'new', discovered: today, dueOverride: '', fix: '', evidence: '',
    source: 'Sample', history: [{ at: today, what: 'Sample loaded' }], sample: true, ...p,
  });
  return [
    mk({ cve: 'CVE-2021-44228', title: 'Sample: Apache Log4j2 RCE (Log4Shell)', asset: 'web-prod-01', cvss: 10, epss: 0.99999, kev: true, kevDue: '2021-12-24', exposure: 'internet', importance: 'critical', owner: 'Platform', status: 'in-progress', discovered: addDays(today, -9), fix: 'Upgrade log4j-core to 2.17.1+' }),
    mk({ cve: 'CVE-2024-3094', title: 'Sample: XZ Utils malicious code', asset: 'build-runner-02', cvss: 10, epss: 0.909, exposure: 'internal', owner: '', status: 'new', discovered: addDays(today, -2), fix: 'Downgrade xz to 5.4.x' }),
    mk({ cve: 'CVE-2023-44487', title: 'Sample: HTTP/2 Rapid Reset', asset: 'edge-proxy', cvss: 7.5, epss: 0.99999, kev: true, kevDue: '2023-10-31', exposure: 'internet', importance: 'high', owner: 'Network', status: 'triaged', discovered: addDays(today, -20) }),
    mk({ cve: 'CVE-2022-0778', title: 'Sample: OpenSSL infinite loop', asset: 'test-laptop-7', cvss: 7.5, exposure: 'isolated', owner: 'IT', status: 'fixed', discovered: addDays(today, -60) }),
  ];
}
