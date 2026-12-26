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
// severityOf drives the SLA clock only: unknown CVSS uses the medium clock
// until scored (labelled as unknown everywhere it is displayed).
export const severityOf = (cvss: number | null): Severity =>
  cvss == null ? 'medium' : cvss >= 9 ? 'critical' : cvss >= 7 ? 'high' : cvss >= 4 ? 'medium' : cvss > 0 ? 'low' : 'none';
export const severityBand = (cvss: number | null): Severity | 'unknown' =>
  cvss == null ? 'unknown' : severityOf(cvss);
const DAY = 86400000;
export const parseDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  // reject rollovers like 2026-02-30 or 2026-13-01
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t : null;
};
export const isValidDate = (s: string) => parseDate(s) != null;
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
  else add(`EPSS ${(f.epss * 100).toFixed(1)}% exploit probability`, f.epss >= .5 ? 20 : f.epss >= .1 ? 14 : f.epss >= .01 ? 7 : f.epss >= .001 ? 2 : 0);
  // kev=false means "not flagged on this finding", which is NOT proof the CVE
  // is absent from KEV (CSV/manual findings may never have been checked).
  add(f.kev ? 'CISA KEV - known exploited' : 'KEV not flagged - verify with CVE lookup', f.kev ? 25 : 0);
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
const BAND_RANK: Record<string, number> = { P1: 0, P2: 1, P3: 2, P4: 3 };
export const queueOrder = (fs: Finding[], sla: SlaPolicy, today = todayISO()) =>
  [...fs].sort((a, b) => {
    const pa = priority(a, sla, today), pb = priority(b, sla, today);
    return Number(isOpen(b)) - Number(isOpen(a)) ||
      BAND_RANK[pa.band] - BAND_RANK[pb.band] || // P1 (incl. every KEV) before P2...
      pb.score - pa.score ||
      (daysLeft(a, sla, today) ?? 9999) - (daysLeft(b, sla, today) ?? 9999) ||
      a.discovered.localeCompare(b.discovered);
  });
export function cvssFromVector(vector: string): number | null {
  // CVSS v3.x base-score formula only. v2/v4 vectors return null (unknown),
  // never a wrong number computed with the wrong formula.
  if (/^CVSS:(2|4)\./.test(vector.trim())) return null;
  const m: Record<string, string> = {};
  for (const part of vector.split('/')) { const [k, v] = part.split(':'); if (k && v) m[k] = v; }
  const AV: Record<string, number> = { N: .85, A: .62, L: .55, P: .2 };
  const AC: Record<string, number> = { L: .77, H: .44 };
  const UI: Record<string, number> = { N: .85, R: .62 };
  const CIA: Record<string, number> = { H: .56, L: .22, N: 0 };
  if (!(m.AV in AV) || !(m.AC in AC) || !(m.UI in UI) || !(m.C in CIA) || !(m.I in CIA) || !(m.A in CIA)) return null;
  if (m.S !== 'C' && m.S !== 'U') return null;
  const scope = m.S === 'C';
  const PR: Record<string, number> = scope ? { N: .85, L: .68, H: .5 } : { N: .85, L: .62, H: .27 };
  if (!(m.PR in PR)) return null;
  const iss = 1 - (1 - CIA[m.C]) * (1 - CIA[m.I]) * (1 - CIA[m.A]);
  const impact = scope ? 7.52 * (iss - .029) - 3.25 * Math.pow(Math.max(iss - .02, 0), 15) : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploit = 8.22 * AV[m.AV] * AC[m.AC] * PR[m.PR] * UI[m.UI];
  const raw = scope ? Math.min(1.08 * (impact + exploit), 10) : Math.min(impact + exploit, 10);
  return Math.ceil(raw * 10) / 10;
}
export interface CveIntel { cve: string; title: string; summary: string; cvss: number | null; vector: string; cvssSeverity: string; published: string; references: string[]; sources: string[]; epss: number | null; epssPercentile: number | null; kev: boolean | null; kevDue: string; kevName: string }
export const emptyIntel = (cve: string): CveIntel => ({ cve, title: '', summary: '', cvss: null, vector: '', cvssSeverity: '', published: '', references: [], sources: [], epss: null, epssPercentile: null, kev: null, kevDue: '', kevName: '' });
export function parseNvd(json: any, cve: string): Partial<CveIntel> | null {
  // Exact ID match only - never show another CVE's record as this one's.
  const c = (json?.vulnerabilities ?? []).find((v: any) => v?.cve?.id === cve)?.cve;
  if (!c) return null;
  const desc = (c.descriptions ?? []).find((d: any) => d.lang === 'en')?.value ?? '';
  const metrics = c.metrics ?? {};
  const order: [string, string][] = [['cvssMetricV31', 'Primary'], ['cvssMetricV40', 'Primary'], ['cvssMetricV31', 'Secondary'], ['cvssMetricV40', 'Secondary'], ['cvssMetricV30', 'Primary'], ['cvssMetricV30', 'Secondary'], ['cvssMetricV2', 'Primary'], ['cvssMetricV2', 'Secondary']];
  let chosen: any = null;
  for (const [key, type] of order) { chosen = (metrics[key] ?? []).find((m: any) => m.type === type); if (chosen) break; }
  if (!chosen) for (const key of Object.keys(metrics)) { if (metrics[key]?.[0]?.cvssData) { chosen = metrics[key][0]; break; } }
  const data = chosen?.cvssData ?? {};
  const title = desc.split(/(?<=[.!?])\s/)[0]?.slice(0, 140) ?? '';
  const score = typeof data.baseScore === 'number' && data.baseScore >= 0 && data.baseScore <= 10 ? data.baseScore : null;
  return { cve, title, summary: desc.slice(0, 900), cvss: score,
    vector: data.vectorString ?? '', cvssSeverity: data.baseSeverity ?? '',
    published: String(c.published ?? '').slice(0, 10),
    references: (c.references ?? []).map((r: any) => r.url).filter((u: any) => typeof u === 'string' && /^https?:\/\//i.test(u)).slice(0, 8), sources: ['NVD'] };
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
    else if (!out.vector && p.vector) { out.vector = p.vector; used = true; }
    if (!out.published && p.published) { out.published = p.published; used = true; }
    if (p.references?.length) {
      const merged = [...out.references, ...p.references.filter(u => !out.references.includes(u))].slice(0, 8);
      if (merged.length !== out.references.length) { out.references = merged; used = true; }
    }
    if (used && !out.sources.includes(source)) out.sources.push(source);
  };
  fill(nvd, 'NVD'); fill(osv, 'OSV.dev');
  return out;
}
export function parseOsv(json: any, cve: string): Partial<CveIntel> {
  const sevs = json?.severity ?? [];
  // Prefer a v3 vector (the formula we can compute); v4-only stays unknown.
  const sev = sevs.find((s: any) => String(s.type).toUpperCase().includes('V3'))
    ?? sevs.find((s: any) => String(s.type).startsWith('CVSS'));
  const vector = sev?.score ?? '';
  return { cve, title: json?.summary ?? '', summary: String(json?.details ?? '').slice(0, 600),
    vector, cvss: vector ? cvssFromVector(vector) : null, published: String(json?.published ?? '').slice(0, 10),
    references: (json?.references ?? []).map((r: any) => r.url).filter((u: any) => typeof u === 'string' && /^https?:\/\//i.test(u)).slice(0, 8) };
}
export function parseEpss(json: any, cve: string): { epss: number | null; percentile: number | null } {
  const row = (json?.data ?? []).find((d: any) => d.cve === cve);
  const num = (v: any) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null; };
  return row ? { epss: num(row.epss), percentile: num(row.percentile) } : { epss: null, percentile: null };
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
  if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export function parseCsv(text: string): string[][] {
  text = text.replace(/^\uFEFF/, ''); // Excel BOM would hide the first header
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
const pick = (h: string[], names: string[]) => h.findIndex(x => names.includes(x.trim().toLowerCase().replace(/[\s_-]/g, '')));
export function findingsFromCsv(text: string, existing: Finding[], today = todayISO()): { rows: Finding[]; skipped: string[]; warnings: string[] } {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], skipped: ['No data rows found'], warnings: [] };
  const h = table[0];
  const ix = {
    cve: pick(h, ['cve', 'cveid', 'vulnerability', 'vulnid']),
    title: pick(h, ['title', 'name', 'vulnerabilityname', 'summary', 'pluginname']),
    asset: pick(h, ['asset', 'host', 'hostname', 'ip', 'ipaddress', 'target', 'system']),
    cvss: pick(h, ['cvss', 'cvssscore', 'cvssv3', 'cvss3score']),
    severity: pick(h, ['severity', 'risk']),
    owner: pick(h, ['owner', 'assignee', 'team']),
    discovered: pick(h, ['discovered', 'firstseen', 'found', 'discoverydate']),
    status: pick(h, ['status', 'state']),
    exposure: pick(h, ['exposure', 'internetfacing', 'zone']),
    epss: pick(h, ['epss']),
    kev: pick(h, ['kev', 'knownexploited']),
    due: pick(h, ['due', 'duedate', 'sla', 'sladue']),
    fix: pick(h, ['fix', 'remediation', 'solution']),
    sample: pick(h, ['sample']),
  };
  const seen = new Set(existing.map(f => `${f.cve.toUpperCase()}|${f.asset.trim().toLowerCase()}`));
  const rows: Finding[] = [], skipped: string[] = [], warnings: string[] = [];
  const strictNum = (s: string, lo: number, hi: number) => {
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    const n = Number(s);
    return n >= lo && n <= hi ? n : null;
  };
  table.slice(1).forEach((r, i) => {
    const get = (k: number) => (k >= 0 ? (r[k] ?? '').trim() : '');
    const notes: string[] = [];
    const cve = normalizeCve(get(ix.cve));
    if (get(ix.cve) && !cve) notes.push(`"${get(ix.cve)}" is not a CVE ID, kept as title-only finding`);
    const asset = get(ix.asset) || 'unknown-asset';
    if (!cve && !get(ix.title)) { skipped.push(`Row ${i + 2}: skipped - no CVE or title`); return; }
    const key = `${cve}|${asset.toLowerCase()}`;
    if (seen.has(key)) { skipped.push(`Row ${i + 2}: skipped - duplicate ${cve || get(ix.title)} on ${asset}`); return; }
    seen.add(key);
    // Never invent a precise CVSS from a severity word: unknown stays unknown,
    // the scanner's severity word is kept in history instead.
    let cvss: number | null = strictNum(get(ix.cvss), 0, 10);
    if (get(ix.cvss) && cvss == null) notes.push(`CVSS "${get(ix.cvss)}" invalid/out of range, left unknown`);
    const sevWord = get(ix.severity).toLowerCase();
    if (cvss == null && sevWord && sevWord !== 'unknown') notes.push(`scanner severity "${sevWord}" (no CVSS in file - run CVE lookup to score)`);
    const epss = strictNum(get(ix.epss), 0, 1);
    if (get(ix.epss) && epss == null) notes.push(`EPSS "${get(ix.epss)}" invalid, left unknown`);
    const kevRaw = get(ix.kev).toLowerCase();
    const kev = kevRaw === 'yes' || kevRaw === 'true' || kevRaw === '1';
    if (!kev && kevRaw !== 'no' && kevRaw !== 'false' && kevRaw !== '0') notes.push('KEV not checked');
    const discRaw = get(ix.discovered).slice(0, 10);
    let disc = discRaw;
    if (!isValidDate(discRaw)) { disc = today; if (get(ix.discovered)) notes.push(`discovered date "${get(ix.discovered)}" unreadable, used today`); }
    else if (discRaw > today) { disc = today; notes.push(`discovered date ${discRaw} is in the future, used today`); }
    const dueRaw = get(ix.due).slice(0, 10);
    const dueOverride = isValidDate(dueRaw) ? dueRaw : '';
    if (get(ix.due) && !dueOverride) notes.push(`due date "${get(ix.due)}" unreadable, SLA policy used`);
    const st = get(ix.status).toLowerCase().replace(/[\s_]/g, '-');
    const known: Status[] = ['new', 'triaged', 'in-progress', 'fixed', 'verified', 'risk-accepted', 'false-positive'];
    const status: Status = known.includes(st as Status) ? st as Status
      : st === 'open' ? 'new' : st === 'closed' || st === 'resolved' ? 'fixed'
      : st === 'accepted' ? 'risk-accepted' : 'new';
    if (st && !known.includes(st as Status) && !['open', 'closed', 'resolved', 'accepted'].includes(st))
      notes.push(`status "${get(ix.status)}" not recognised, set to new`);
    const exp = get(ix.exposure).toLowerCase();
    const exposure: Exposure = exp.includes('internet') || exp === 'yes' || exp === 'true' || exp === 'external' ? 'internet'
      : exp.includes('isolated') || exp.includes('air') ? 'isolated' : 'internal';
    if (exp && exposure === 'internal' && !exp.includes('internal')) notes.push(`exposure "${get(ix.exposure)}" not recognised, set to internal`);
    const sampleRaw = get(ix.sample).toLowerCase();
    rows.push({
      id: 'f' + Math.random().toString(36).slice(2, 9), cve, title: get(ix.title) || cve, asset,
      cvss, epss, kev, kevDue: '',
      importance: 'normal', exposure,
      owner: get(ix.owner), status, discovered: disc, dueOverride, fix: get(ix.fix), evidence: '',
      source: 'CSV import',
      sample: sampleRaw === 'yes' || sampleRaw === 'true' || sampleRaw === '1' || undefined,
      history: [{ at: today, what: 'Imported from CSV' + (notes.length ? ` (${notes.join('; ')})` : '') }],
    });
    if (notes.length) warnings.push(`Row ${i + 2}: imported with notes - ${notes.join('; ')}`);
  });
  return { rows, skipped, warnings };
}
export function findingsToCsv(fs: Finding[], sla: SlaPolicy): string {
  const head = ['cve', 'title', 'asset', 'cvss', 'severity', 'epss', 'kev', 'exposure', 'owner', 'status', 'discovered', 'due', 'fix', 'sample'];
  const lines = fs.map(f => [f.cve, f.title, f.asset, f.cvss ?? '', severityBand(f.cvss), f.epss ?? '',
    f.kev ? 'yes' : 'not-flagged', f.exposure, f.owner, f.status, f.discovered, dueDate(f, sla), f.fix,
    f.sample ? 'yes' : 'no'].map(x => csvEscape(String(x))).join(','));
  return [head.join(','), ...lines].join('\n');
}
// Labelled SAMPLE queue: real, well-known CVEs on FICTIONAL assets/owners,
// discovered dates relative to today so SLA states (overdue / due soon /
// inside SLA / closed) always read the same. EPSS is left unknown on purpose
// (it changes daily) - run Lookup for current intel before acting.
export function samples(today = todayISO()): Finding[] {
  const mk = (p: Partial<Finding> & { title: string }): Finding => ({
    id: 's' + Math.random().toString(36).slice(2, 8), cve: '', asset: '', cvss: null, epss: null, kev: false, kevDue: '',
    exposure: 'internal', importance: 'normal', owner: '', status: 'new', discovered: today, dueOverride: '', fix: '',
    evidence: 'SAMPLE - fictional asset and owner for demo. Verify current CVE intel with Lookup before acting.',
    source: 'SAMPLE data', history: [{ at: today, what: 'Sample loaded (fictional asset/owner, relative dates)' }], sample: true, ...p,
  });
  return [
    mk({ cve: 'CVE-2021-44228', title: 'SAMPLE - Apache Log4j2 RCE (Log4Shell)', asset: 'web-prod-01 (sample)', cvss: 10, kev: true, kevDue: '2021-12-24', exposure: 'internet', importance: 'critical', owner: 'Platform (sample)', status: 'in-progress', discovered: addDays(today, -9), fix: 'Upgrade log4j-core to 2.17.1 or later, then rescan' }),
    mk({ cve: 'CVE-2023-22515', title: 'SAMPLE - Atlassian Confluence broken access control', asset: 'wiki-internal (sample)', cvss: 10, kev: true, exposure: 'internal', importance: 'critical', owner: 'Collaboration (sample)', status: 'triaged', discovered: addDays(today, -12), fix: 'Upgrade Confluence to a fixed release or take it offline' }),
    mk({ cve: 'CVE-2024-4577', title: 'SAMPLE - PHP CGI argument injection', asset: 'checkout-web-02 (sample)', cvss: 9.8, kev: true, exposure: 'internet', importance: 'critical', owner: 'Web (sample)', status: 'new', discovered: addDays(today, -1), fix: 'Upgrade PHP to a fixed release; check for webshells' }),
    mk({ cve: 'CVE-2023-44487', title: 'SAMPLE - HTTP/2 Rapid Reset', asset: 'edge-proxy (sample)', cvss: 7.5, kev: true, kevDue: '2023-10-31', exposure: 'internet', importance: 'high', owner: 'Network (sample)', status: 'triaged', discovered: addDays(today, -20), fix: 'Apply vendor HTTP/2 mitigation / rate limits at the edge' }),
    mk({ cve: 'CVE-2024-3094', title: 'SAMPLE - XZ Utils malicious code in tarballs', asset: 'build-runner-02 (sample)', cvss: 10, exposure: 'internal', importance: 'high', owner: '', status: 'new', discovered: addDays(today, -2), fix: 'Downgrade xz to 5.4.x and rebuild affected images' }),
    mk({ cve: 'CVE-2022-22965', title: 'SAMPLE - Spring Framework RCE (Spring4Shell)', asset: 'api-orders-03 (sample)', cvss: 9.8, exposure: 'internet', importance: 'high', owner: 'Orders API (sample)', status: 'in-progress', discovered: addDays(today, -6), fix: 'Upgrade Spring Framework to a fixed release' }),
    mk({ cve: 'CVE-2023-4911', title: 'SAMPLE - glibc dynamic loader buffer overflow (Looney Tunables)', asset: 'app-server-04 (sample)', cvss: 7.8, exposure: 'internal', importance: 'normal', owner: 'Platform (sample)', status: 'new', discovered: addDays(today, -16), fix: 'Apply distro glibc security update and reboot' }),
    mk({ cve: 'CVE-2024-6387', title: 'SAMPLE - OpenSSH sshd race condition (regreSSHion)', asset: 'bastion-01 (sample)', cvss: 8.1, exposure: 'internet', importance: 'high', owner: 'Infrastructure (sample)', status: 'in-progress', discovered: addDays(today, -5), fix: 'Upgrade OpenSSH to 9.8p1 or later (or set LoginGraceTime 0)' }),
    mk({ title: 'SAMPLE - TLS 1.0/1.1 still enabled (no CVE, scanner config finding)', asset: 'legacy-portal (sample)', cvss: null, exposure: 'internet', importance: 'normal', owner: 'Web (sample)', status: 'new', discovered: addDays(today, -25), fix: 'Disable TLS 1.0/1.1, keep TLS 1.2+' }),
    mk({ cve: 'CVE-2022-0778', title: 'SAMPLE - OpenSSL infinite loop in certificate parsing', asset: 'test-laptop-7 (sample)', cvss: 7.5, exposure: 'isolated', importance: 'normal', owner: 'IT (sample)', status: 'fixed', discovered: addDays(today, -60), fix: 'Updated OpenSSL; awaiting rescan to verify' }),
    mk({ cve: 'CVE-2021-34527', title: 'SAMPLE - Windows Print Spooler RCE (PrintNightmare)', asset: 'print-server-01 (sample)', cvss: 8.8, kev: true, kevDue: '2021-08-03', exposure: 'internal', importance: 'normal', owner: 'IT (sample)', status: 'verified', discovered: addDays(today, -45), fix: 'Patched and verified by rescan' }),
    mk({ title: 'SAMPLE - Self-signed certificate on internal dashboard', asset: 'ops-dashboard (sample)', cvss: 2.6, exposure: 'internal', importance: 'normal', owner: 'IT (sample)', status: 'risk-accepted', discovered: addDays(today, -80), fix: 'Accepted until internal CA rollout; review date set by owner' }),
    mk({ title: 'SAMPLE - Scanner flagged end-of-life banner (checked: backported patches)', asset: 'db-replica-02 (sample)', cvss: null, exposure: 'internal', importance: 'high', owner: 'Data (sample)', status: 'false-positive', discovered: addDays(today, -14), fix: 'No fix - vendor backport confirmed, evidence attached by owner' }),
  ];
}
