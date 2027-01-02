// OwnerAtlas core: service ownership catalog. Advance standards: sample
// labelled, auto-purged on first real data, excluded from metrics/exports;
// unknown tier/lifecycle/review never reads as covered or 0; deprecated
// services are excluded (inverse: no owner on a deprecated service is not an
// orphan finding); an owner who left the company is not effective ownership;
// secrets redacted/refused; links http/https only; dedupe; provenance.

export type Tier = 'critical' | 'high' | 'medium' | 'low' | 'unknown';
export type Lifecycle = 'active' | 'deprecated' | 'experimental' | 'unknown';
export type Category = 'orphan' | 'at-risk' | 'covered' | 'unknown' | 'deprecated';
export type OwnerStatus = 'active' | 'left' | 'unknown';

export interface Service {
  id: string; name: string;
  ownerTeam: string; ownerPerson: string; ownerStatus: OwnerStatus;
  oncall: string; tier: Tier; lifecycle: Lifecycle;
  repo: string; runbook: string; dashboard: string;
  dependencies: string[]; description: string; tags: string[];
  lastReviewedAt: string | null;
  source: string; checkedAt: string; sample?: boolean;
}
export interface State { services: Service[] }
export interface Deduction { label: string; points: number }
export interface Assessment {
  category: Category; score: number | null; deductions: Deduction[]; reasons: string[];
  reviewAgeDays: number | null; effectiveOwner: string;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const DAY = 86400000;
export const nowIso = () => new Date().toISOString();
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function parseDate(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : v > 1e9 ? v * 1000 : NaN;
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms); return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = String(v).trim(); if (!s) return null;
  if (/^\d{10}(\.\d+)?$/.test(s) || /^\d{13}$/.test(s)) return parseDate(Number(s));
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (m) {
    const [, y, mo, da, h = '0', mi = '0', se = '0'] = m;
    const probe = new Date(Date.UTC(+y, +mo - 1, +da));
    if (probe.getUTCFullYear() !== +y || probe.getUTCMonth() !== +mo - 1 || probe.getUTCDate() !== +da) return null;
    if (+h > 23 || +mi > 59 || +se > 59) return null;
    const d = new Date(s.replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) || !/\d{4}/.test(s) ? null : d.toISOString();
}
export const daysBetween = (fromIso: string, now: Date) =>
  Math.floor((now.getTime() - new Date(fromIso).getTime()) / DAY);

const SECRET_FIELD = /(api[_-]?key|sdk[_-]?key|access[_-]?token|auth|secret|password|passwd|credential|private[_-]?key|bearer)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|sdk[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{8,})/i;
export const isSecretField = (k: string) => SECRET_FIELD.test(k);
export const looksSecret = (v: string) => SECRET_VALUE.test(v);
export function redactSecrets(s: string): { text: string; redacted: boolean } {
  if (!looksSecret(s)) return { text: s, redacted: false };
  return { text: s.replace(/\S*(sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]+|xox[baprs]-[A-Za-z0-9-]+)\S*/gi, '[redacted]')
    .replace(/(api[_-]?key|sdk[_-]?key|bearer)\s*[:=]?\s*\S+/gi, '$1 [redacted]'), redacted: true };
}
export function safeLink(v: unknown): string {
  const s = String(v ?? '').trim(); if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    return u.toString();
  } catch { return ''; }
}

export const effectiveOwner = (s: Service): string =>
  s.ownerStatus === 'left' ? '' : (s.ownerTeam.trim() || s.ownerPerson.trim());

export function assess(s: Service, now = new Date()): Assessment {
  const reviewAgeDays = s.lastReviewedAt ? daysBetween(s.lastReviewedAt, now) : null;
  const owner = effectiveOwner(s);
  const base = { deductions: [] as Deduction[], reasons: [] as string[], reviewAgeDays, effectiveOwner: owner };
  if (s.lifecycle === 'deprecated') return { ...base, category: 'deprecated', score: null,
    reasons: ['Deprecated — excluded from ownership coverage; missing owner is not an orphan finding'] };
  const d: Deduction[] = []; const reasons: string[] = [];
  if (s.ownerStatus === 'left' && (s.ownerPerson.trim() || s.ownerTeam.trim()))
    d.push({ label: `Named owner (${s.ownerPerson || s.ownerTeam}) has left — not effective ownership`, points: 35 });
  else if (!owner) d.push({ label: 'No owner team or person', points: 35 });
  if (s.ownerStatus === 'unknown' && owner)
    reasons.push('Owner employment status unknown — verify they are still here');
  if (!s.oncall.trim()) d.push({ label: 'No on-call rotation / contact', points: 25 });
  if (s.tier === 'unknown') d.push({ label: 'Tier/criticality unknown — never assumed low', points: 15 });
  if (s.lifecycle === 'unknown') d.push({ label: 'Lifecycle unknown (active/deprecated not stated)', points: 10 });
  if (s.lifecycle === 'experimental') reasons.push('Experimental lifecycle — ownership still required');
  if (!s.runbook) d.push({ label: 'No runbook link', points: s.tier === 'critical' || s.tier === 'high' ? 15 : 10 });
  if (!s.repo) d.push({ label: 'No repo link', points: 5 });
  if (!s.dashboard) d.push({ label: 'No dashboard link', points: 5 });
  if (reviewAgeDays == null) d.push({ label: 'Ownership review date unknown', points: 10 });
  else if (reviewAgeDays < -1) reasons.push('Review date is in the future (clock skew?) — verify');
  else if (reviewAgeDays > 180) d.push({ label: `Ownership review stale (${reviewAgeDays}d > 180d)`, points: 15 });
  else if (reviewAgeDays > 90) d.push({ label: `Ownership review ageing (${reviewAgeDays}d > 90d)`, points: 10 });
  const score = Math.max(0, Math.min(100, 100 - d.reduce((a, x) => a + x.points, 0)));
  let category: Category;
  if (!owner) category = 'orphan';
  else if (s.tier === 'unknown' || s.lifecycle === 'unknown' || (reviewAgeDays != null && reviewAgeDays < -1))
    category = 'unknown';
  else if (!s.oncall.trim() || d.length > 0) category = 'at-risk';
  else category = 'covered';
  if (category === 'orphan') reasons.push('Orphan — nobody effectively owns this service');
  if (category === 'covered') reasons.push('Owner, on-call, tier, lifecycle and fresh review all present');
  return { ...base, category, score: category === 'unknown' ? null : score, deductions: d, reasons };
}

export const realServices = (s: State) => s.services.filter(x => !x.sample);
export function metrics(s: State, now = new Date()) {
  const real = realServices(s);
  if (!real.length) return null;
  const counts: Record<Category, number> = { orphan: 0, 'at-risk': 0, covered: 0, unknown: 0, deprecated: 0 };
  for (const x of real) counts[assess(x, now).category]++;
  const eligible = real.length - counts.deprecated;
  const coverage = eligible > 0 ? Math.round((counts.covered / eligible) * 100) : null;
  const dc = new Map<string, number>();
  for (const x of real) for (const dd of assess(x, now).deductions) {
    const k = dd.label.replace(/\(\d+d[^)]*\)/g, '(stale)');
    dc.set(k, (dc.get(k) ?? 0) + 1);
  }
  return { total: real.length, counts, eligible, coverage,
    topDeductions: [...dc.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count) };
}

export function singlePointOfKnowledge(s: State, threshold = 3) {
  const byPerson = new Map<string, Service[]>();
  for (const x of realServices(s)) {
    if (x.lifecycle === 'deprecated' || x.ownerStatus === 'left') continue;
    if (x.tier !== 'critical' && x.tier !== 'high') continue;
    const p = x.ownerPerson.trim(); if (!p) continue;
    byPerson.set(p, [...(byPerson.get(p) ?? []), x]);
  }
  return [...byPerson.entries()].filter(([, v]) => v.length >= threshold)
    .map(([person, services]) => ({ person, services }))
    .sort((a, b) => b.services.length - a.services.length);
}

export function staleReviews(s: State, now = new Date(), days = 180) {
  return realServices(s).filter(x => x.lifecycle !== 'deprecated')
    .map(x => ({ service: x, age: assess(x, now).reviewAgeDays }))
    .filter(x => x.age == null || x.age > days)
    .sort((a, b) => (b.age ?? 1e9) - (a.age ?? 1e9));
}

const normName = (n: string) => n.trim().toLowerCase();
export function blastRadius(s: State, name: string) {
  const real = realServices(s);
  const byName = new Map(real.map(x => [normName(x.name), x]));
  const direct = real.filter(x => x.dependencies.some(dep => normName(dep) === normName(name)));
  const seen = new Set<string>([normName(name)]);
  const transitive: Service[] = [];
  const queue = [...direct];
  while (queue.length) {
    const cur = queue.shift()!;
    if (seen.has(normName(cur.name))) continue;
    seen.add(normName(cur.name)); transitive.push(cur);
    queue.push(...real.filter(x => x.dependencies.some(dep => normName(dep) === normName(cur.name))));
  }
  const unresolved = [...new Set(real.flatMap(x => x.dependencies)
    .filter(dep => !byName.has(normName(dep))))].sort();
  return { direct, transitive, unresolved };
}

export function ownerChase(s: State, now = new Date()) {
  const groups = new Map<string, Service[]>();
  for (const x of realServices(s)) {
    const c = assess(x, now).category;
    if (c === 'covered' || c === 'deprecated') continue;
    const key = effectiveOwner(x) || x.oncall.trim() || '(orphan — no owner/on-call)';
    groups.set(key, [...(groups.get(key) ?? []), x]);
  }
  return [...groups.entries()].map(([owner, services]) => ({ owner, services }))
    .sort((a, b) => (a.owner.startsWith('(orphan') ? -1 : b.owner.startsWith('(orphan') ? 1
      : b.services.length - a.services.length));
}

const ALIASES: Record<string, string[]> = {
  name: ['name', 'service', 'service_name', 'component', 'title', 'id'],
  ownerTeam: ['owner_team', 'team', 'owning_team', 'squad', 'group'],
  ownerPerson: ['owner_person', 'person', 'maintainer', 'tech_lead', 'lead', 'owner_name', 'contact'],
  owner: ['owner', 'owned_by', 'ownership'],
  ownerStatus: ['owner_status', 'owner_left', 'owner_departed', 'departed', 'left_company'],
  oncall: ['oncall', 'on_call', 'oncall_rotation', 'rotation', 'pager', 'escalation'],
  tier: ['tier', 'criticality', 'priority_tier', 'service_tier', 'importance'],
  lifecycle: ['lifecycle', 'status', 'state', 'stage'],
  repo: ['repo', 'repository', 'repo_url', 'source', 'code', 'github'],
  runbook: ['runbook', 'runbook_url', 'playbook', 'docs', 'documentation'],
  dashboard: ['dashboard', 'dashboard_url', 'grafana', 'metrics', 'observability'],
  dependencies: ['dependencies', 'depends_on', 'dependson', 'deps', 'requires'],
  description: ['description', 'desc', 'notes', 'summary'],
  tags: ['tags', 'labels', 'tag'],
  lastReviewedAt: ['last_reviewed_at', 'last_reviewed', 'reviewed_at', 'ownership_reviewed', 'review_date', 'last_verified'],
};
const normKey = (k: string) => k.toLowerCase().replace(/[\s-]+/g, '_');
function pick(row: Record<string, unknown>, field: string): unknown {
  const byNorm = new Map(Object.entries(row).map(([k, v]) => [normKey(k), v]));
  for (const a of ALIASES[field]) {
    const v = byNorm.get(normKey(a));
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
function parseTier(v: unknown): Tier {
  const s = String(v ?? '').toLowerCase().trim();
  if (['critical', 'tier-0', 'tier0', 't0', 'p0', 'sev1', 'mission-critical'].includes(s)) return 'critical';
  if (['high', 'tier-1', 'tier1', 't1', 'p1'].includes(s)) return 'high';
  if (['medium', 'med', 'tier-2', 'tier2', 't2', 'p2', 'normal'].includes(s)) return 'medium';
  if (['low', 'tier-3', 'tier3', 't3', 'p3', 'tier-4', 't4'].includes(s)) return 'low';
  return 'unknown';
}
function parseLifecycle(v: unknown): Lifecycle {
  const s = String(v ?? '').toLowerCase().trim();
  if (['active', 'production', 'prod', 'live', 'ga'].includes(s)) return 'active';
  if (['deprecated', 'decommissioned', 'retired', 'sunset', 'archived', 'end-of-life', 'eol'].includes(s)) return 'deprecated';
  if (['experimental', 'beta', 'alpha', 'preview', 'incubating'].includes(s)) return 'experimental';
  return 'unknown';
}
function parseOwnerStatus(v: unknown): OwnerStatus {
  if (v === true) return 'left';
  const s = String(v ?? '').toLowerCase().trim();
  if (['left', 'departed', 'gone', 'former', 'ex-employee', 'true', 'yes'].includes(s)) return 'left';
  if (['active', 'present', 'current', 'false', 'no'].includes(s)) return 'active';
  return 'unknown';
}
export const cleanRef = (r: string) => r.replace(/^[a-z]+:(?:[a-z0-9_-]+\/)?/i, '').trim();
function parseList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(x => {
    if (x && typeof x === 'object') { const o = x as any; return String(o.name ?? o.ref ?? o.value ?? ''); }
    return String(x);
  }).map(cleanRef).filter(Boolean);
  return String(v ?? '').split(/[;,|]/).map(x => cleanRef(x.trim())).filter(Boolean);
}
function ownerText(v: unknown): string {
  if (v && typeof v === 'object') { const o = v as any; return String(o.name ?? o.email ?? o.key ?? o.summary ?? ''); }
  return cleanRef(String(v ?? ''));
}

function flattenBackstage(raw: Record<string, unknown>): Record<string, unknown> {
  const meta = (raw.metadata ?? {}) as Record<string, any>;
  const spec = (raw.spec ?? {}) as Record<string, any>;
  if (!meta.name && !spec.owner && !spec.lifecycle) return raw;
  const ann = (meta.annotations ?? {}) as Record<string, string>;
  const links = Array.isArray(meta.links) ? meta.links : [];
  const linkBy = (words: string[]) => {
    const hit = links.find((l: any) => words.some(w =>
      String(l?.title ?? '').toLowerCase().includes(w) || String(l?.url ?? '').toLowerCase().includes(w)));
    return hit?.url ?? '';
  };
  const slug = ann['github.com/project-slug'];
  const ownerRef = String(spec.owner ?? '');
  const isGroup = /^group:/i.test(ownerRef);
  return {
    name: meta.name ?? meta.title,
    description: meta.description ?? '',
    tags: meta.tags ?? [],
    owner_team: isGroup ? cleanRef(ownerRef) : '',
    owner_person: ownerRef && !isGroup ? cleanRef(ownerRef) : '',
    lifecycle: spec.lifecycle ?? '',
    tier: spec.tier ?? ann['owneratlas/tier'] ?? ann['tier'] ?? '',
    oncall: ann['owneratlas/oncall'] ?? ann['oncall'] ?? '',
    repo: linkBy(['repo', 'source', 'github', 'code'])
      || (slug && /^[\w.-]+\/[\w.-]+$/.test(slug) ? `https://github.com/${slug}` : ''),
    runbook: linkBy(['runbook', 'playbook', 'docs']),
    dashboard: linkBy(['dashboard', 'grafana', 'metrics']),
    dependencies: spec.dependsOn ?? [],
    last_reviewed_at: ann['owneratlas/last-reviewed'] ?? '',
  };
}

export interface ImportResult { services: Service[]; skipped: number; reasons: string[]; redacted: number; duplicates: number }
export function rowsToServices(rows: unknown[], source: string): ImportResult {
  const out: Service[] = []; const reasons: string[] = []; let skipped = 0, redacted = 0, duplicates = 0;
  const seen = new Map<string, number>();
  rows.forEach((raw0, i) => {
    if (!raw0 || typeof raw0 !== 'object') { skipped++; reasons.push(`Row ${i + 1}: not an object`); return; }
    const row = flattenBackstage({ ...(raw0 as Record<string, unknown>) });
    for (const k of Object.keys(row)) if (isSecretField(k)) { delete row[k]; redacted++; }
    const name = String(pick(row, 'name') ?? '').trim();
    if (!name) { skipped++; reasons.push(`Row ${i + 1}: missing service name`); return; }
    if (looksSecret(name)) { skipped++; redacted++; reasons.push(`Row ${i + 1}: name looked like a secret — refused`); return; }
    const clean = (v: unknown) => { const r = redactSecrets(String(v ?? '')); if (r.redacted) redacted++; return r.text; };
    const genericOwner = ownerText(pick(row, 'owner'));
    const link = (field: string) => {
      const rawLink = String(pick(row, field) ?? '').trim();
      const safe = safeLink(rawLink);
      if (rawLink && !safe) { redacted++; reasons.push(`Row ${i + 1} (${name}): ${field} link dropped — not a safe http/https URL`); }
      return safe;
    };
    const svc: Service = {
      id: uid(), name: clean(name),
      ownerTeam: clean(ownerText(pick(row, 'ownerTeam')) || genericOwner),
      ownerPerson: clean(ownerText(pick(row, 'ownerPerson'))),
      ownerStatus: parseOwnerStatus(pick(row, 'ownerStatus')),
      oncall: clean(ownerText(pick(row, 'oncall'))),
      tier: parseTier(pick(row, 'tier')),
      lifecycle: parseLifecycle(pick(row, 'lifecycle')),
      repo: link('repo'), runbook: link('runbook'), dashboard: link('dashboard'),
      dependencies: parseList(pick(row, 'dependencies')).map(x => clean(x)),
      description: clean(pick(row, 'description') ?? ''),
      tags: parseList(pick(row, 'tags')).map(x => clean(x)),
      lastReviewedAt: parseDate(pick(row, 'lastReviewedAt')),
      source, checkedAt: nowIso(),
    };
    const dupAt = seen.get(normName(svc.name));
    if (dupAt !== undefined) {
      duplicates++;
      const prev = out[dupAt];
      if ((svc.lastReviewedAt ?? '') >= (prev.lastReviewedAt ?? '')) out[dupAt] = { ...svc, id: prev.id };
      return;
    }
    seen.set(normName(svc.name), out.length); out.push(svc);
  });
  return { services: out, skipped, reasons, redacted, duplicates };
}

export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];
  const delim = ['\t', ';', ','].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const split = (line: string) => {
    const cells: string[] = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === delim) { cells.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    cells.push(cur.trim()); return cells;
  };
  const head = split(lines[0]);
  return lines.slice(1).map(l => Object.fromEntries(head.map((h, i) => [h, split(l)[i] ?? ''])));
}

export function parseImport(text: string, source = 'import'): ImportResult {
  const t = text.trim();
  if (!t) return { services: [], skipped: 0, reasons: ['Empty import'], redacted: 0, duplicates: 0 };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data = JSON.parse(t);
      const rows = Array.isArray(data) ? data
        : data.services ?? data.entities ?? data.items ?? data.components ?? data.data ?? data.results ?? [data];
      return rowsToServices(Array.isArray(rows) ? rows : [rows], source);
    } catch { return { services: [], skipped: 1, reasons: ['Invalid JSON'], redacted: 0, duplicates: 0 }; }
  }
  if (t.split('\n').every(l => !l.trim() || l.trim().startsWith('{'))) {
    const rows: unknown[] = []; let bad = 0;
    for (const l of t.split('\n')) { if (!l.trim()) continue; try { rows.push(JSON.parse(l)); } catch { bad++; } }
    const r = rowsToServices(rows, source); r.skipped += bad; return r;
  }
  return rowsToServices(parseCsv(t), source);
}

export interface Diff { added: string[]; removed: string[]; changed: string[]; unchanged: number }
const comparable = (s: Service) => JSON.stringify([s.ownerTeam, s.ownerPerson, s.ownerStatus, s.oncall,
  s.tier, s.lifecycle, s.repo, s.runbook, s.dashboard, s.dependencies, s.lastReviewedAt]);
export function diffServices(current: Service[], incoming: Service[]): Diff {
  const cur = new Map(current.filter(x => !x.sample).map(x => [normName(x.name), x]));
  const inc = new Map(incoming.map(x => [normName(x.name), x]));
  const added: string[] = [], changed: string[] = []; let unchanged = 0;
  for (const [k, x] of inc) {
    const prev = cur.get(k);
    if (!prev) added.push(x.name);
    else if (comparable(prev) !== comparable(x)) changed.push(x.name);
    else unchanged++;
  }
  const removed = [...cur.values()].filter(x => !inc.has(normName(x.name))).map(x => x.name);
  return { added, removed, changed, unchanged };
}
export function mergeImport(state: State, incoming: Service[], fullSnapshot = false): { state: State; diff: Diff } {
  const diff = diffServices(state.services, incoming);
  const byName = new Map(realServices(state).map(x => [normName(x.name), x]));
  const merged: Service[] = [];
  for (const x of incoming) {
    const prev = byName.get(normName(x.name));
    merged.push(prev ? { ...x, id: prev.id } : x);
    byName.delete(normName(x.name));
  }
  if (!fullSnapshot) merged.push(...byName.values());
  return { state: { services: merged }, diff };
}
export function addService(state: State, s: Service): State {
  return { services: [...realServices(state), s] };
}

export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export function chaseExport(s: State, now = new Date()): string {
  const real = realServices(s);
  const m = metrics(s, now);
  const lines = ['# OwnerAtlas — ownership chase list', '',
    `Generated ${now.toISOString()} · ${real.length} real services (sample excluded) · coverage ${m?.coverage == null ? 'unknown' : m.coverage + '%'}`, ''];
  for (const g of ownerChase(s, now)) {
    lines.push(`## ${escMd(g.owner)} (${g.services.length})`, '');
    for (const x of g.services) {
      const a = assess(x, now);
      lines.push(`- **${escMd(x.name)}** — ${a.category}, tier ${x.tier}, lifecycle ${x.lifecycle}, on-call ${escMd(x.oncall || '(none)')}, review ${a.reviewAgeDays == null ? 'unknown' : a.reviewAgeDays + 'd ago'}`);
      for (const dd of a.deductions) lines.push(`  - −${dd.points} ${escMd(dd.label)}`);
      for (const r of a.reasons) lines.push(`  - ${escMd(r)}`);
      const links = [['repo', x.repo], ['runbook', x.runbook], ['dashboard', x.dashboard]]
        .filter(([, u]) => u).map(([k, u]) => `[${k}](${u})`).join(' · ');
      if (links) lines.push(`  - ${links}`);
    }
    lines.push('');
  }
  const spok = singlePointOfKnowledge(s);
  if (spok.length) {
    lines.push('## Single point of knowledge', '');
    for (const g of spok) lines.push(`- **${escMd(g.person)}** owns ${g.services.length} critical/high: ${g.services.map(x => escMd(x.name)).join(', ')}`);
    lines.push('');
  }
  const dep = real.filter(x => x.lifecycle === 'deprecated');
  lines.push(`## Deprecated (excluded, ${dep.length})`, '', ...dep.map(x => `- ${escMd(x.name)}`), '');
  return lines.join('\n');
}
export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'owneratlas', version: 1, exportedAt: nowIso(), services: realServices(s) }, null, 2);
}
export function sanitizeService(raw: any): Service | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim();
  if (!name || looksSecret(name)) return null;
  const clean = (v: unknown) => redactSecrets(String(v ?? '')).text;
  return {
    id: String(raw.id || uid()), name: clean(name),
    ownerTeam: clean(raw.ownerTeam), ownerPerson: clean(raw.ownerPerson),
    ownerStatus: ['active', 'left'].includes(raw.ownerStatus) ? raw.ownerStatus : 'unknown',
    oncall: clean(raw.oncall),
    tier: ['critical', 'high', 'medium', 'low'].includes(raw.tier) ? raw.tier : 'unknown',
    lifecycle: ['active', 'deprecated', 'experimental'].includes(raw.lifecycle) ? raw.lifecycle : 'unknown',
    repo: safeLink(raw.repo), runbook: safeLink(raw.runbook), dashboard: safeLink(raw.dashboard),
    dependencies: Array.isArray(raw.dependencies) ? raw.dependencies.map((x: unknown) => clean(x)).filter(Boolean) : [],
    description: clean(raw.description),
    tags: Array.isArray(raw.tags) ? raw.tags.map((t: unknown) => clean(t)) : [],
    lastReviewedAt: parseDate(raw.lastReviewedAt),
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso(),
    sample: raw.sample === true,
  };
}
export function importBackup(text: string): State | null {
  try {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.services;
    if (!Array.isArray(rows)) return null;
    const services = rows.map(sanitizeService).filter(Boolean) as Service[];
    const real = services.filter(x => !x.sample);
    return { services: real.length ? real : services };
  } catch { return null; }
}
export function sanitizeState(raw: any): State {
  if (!raw || !Array.isArray(raw.services)) return sampleState();
  const services = raw.services.map(sanitizeService).filter(Boolean) as Service[];
  const real = services.filter(x => !x.sample);
  return { services: real.length ? real : services.length ? services : sampleState().services };
}

export function sampleState(now = new Date()): State {
  const ago = (d: number) => new Date(now.getTime() - d * DAY).toISOString();
  const mk = (p: Partial<Service> & { name: string }): Service => ({
    id: uid(), ownerTeam: '', ownerPerson: '', ownerStatus: 'unknown', oncall: '',
    tier: 'unknown', lifecycle: 'active', repo: '', runbook: '', dashboard: '',
    dependencies: [], description: '', tags: [], lastReviewedAt: null,
    source: 'SAMPLE', checkedAt: nowIso(), sample: true, ...p,
  });
  const full = { repo: 'https://example.com/repo', runbook: 'https://example.com/runbook',
    dashboard: 'https://example.com/dash', lastReviewedAt: ago(20), ownerStatus: 'active' as OwnerStatus };
  return { services: [
    mk({ name: 'SAMPLE-payments-api', ownerTeam: 'payments', ownerPerson: 'priya', oncall: 'payments-oncall',
      tier: 'critical', dependencies: ['SAMPLE-ledger-db'], ...full }),
    mk({ name: 'SAMPLE-ledger-db', ownerTeam: 'payments', ownerPerson: 'priya', oncall: 'payments-oncall',
      tier: 'critical', ...full }),
    mk({ name: 'SAMPLE-checkout-web', ownerTeam: 'growth', ownerPerson: 'priya', oncall: 'growth-oncall',
      tier: 'high', dependencies: ['SAMPLE-payments-api'], ...full }),
    mk({ name: 'SAMPLE-orphan-cron', tier: 'high', lastReviewedAt: ago(400) }),
    mk({ name: 'SAMPLE-owner-left', ownerPerson: 'former-dev', tier: 'critical',
      oncall: 'platform-oncall', ...full, ownerStatus: 'left' }),
    mk({ name: 'SAMPLE-mystery-service', ownerTeam: 'platform', oncall: 'platform-oncall' }),
    mk({ name: 'SAMPLE-old-monolith', lifecycle: 'deprecated', tier: 'low' }),
    mk({ name: 'SAMPLE-search-beta', ownerTeam: 'search', oncall: 'search-oncall', tier: 'medium',
      lifecycle: 'experimental', dependencies: ['SAMPLE-payments-api', 'SAMPLE-ghost-dep'], ...full }),
  ] };
}
