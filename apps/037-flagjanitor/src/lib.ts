// FlagJanitor core: feature-flag cleanup. Advance standards: sample labelled,
// auto-purged on first real data, excluded from metrics/exports; unknown never
// cleanup-ready/safe-to-delete; permanent never stale; archived excluded;
// secrets redacted/refused; dedupe; provenance source + checked-at.

export type FlagKind = 'temporary' | 'permanent' | 'unknown';
export type Category = 'cleanup-ready' | 'review' | 'keep' | 'unknown' | 'archived';
export interface Checklist { removeCode: boolean; removeConfig: boolean; verify: boolean }
export interface Flag {
  id: string; key: string; name: string; kind: FlagKind;
  createdAt: string | null; lastEvaluatedAt: string | null; lastModifiedAt: string | null;
  expiryAt: string | null; owner: string; tags: string[]; archived: boolean;
  description: string; source: string; checkedAt: string; sample?: boolean;
  checklist: Checklist;
}
export interface State { flags: Flag[] }
export interface Deduction { label: string; points: number }
export interface Assessment {
  category: Category; score: number | null; deductions: Deduction[]; reasons: string[];
  ageDays: number | null; idleDays: number | null;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const DAY = 86400000;
export const nowIso = () => new Date().toISOString();
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const emptyChecklist = (): Checklist => ({ removeCode: false, removeConfig: false, verify: false });

/** Strict date parse: ISO, epoch s/ms, offset-aware; impossible dates rejected. */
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

// ---- secrets -------------------------------------------------------------
const SECRET_FIELD = /(api[_-]?key|sdk[_-]?key|access[_-]?token|auth|secret|password|passwd|credential|private[_-]?key|bearer)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|sdk[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{8,})/i;
export const isSecretField = (k: string) => SECRET_FIELD.test(k);
export const looksSecret = (v: string) => SECRET_VALUE.test(v);
export function redactSecrets(s: string): { text: string; redacted: boolean } {
  if (!looksSecret(s)) return { text: s, redacted: false };
  return { text: s.replace(/\S*(sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]+|xox[baprs]-[A-Za-z0-9-]+)\S*/gi, '[redacted]')
    .replace(/(api[_-]?key|sdk[_-]?key|bearer)\s*[:=]?\s*\S+/gi, '$1 [redacted]'), redacted: true };
}

// ---- scoring -------------------------------------------------------------
export function assess(f: Flag, now = new Date()): Assessment {
  const base = { deductions: [] as Deduction[], reasons: [] as string[],
    ageDays: f.createdAt ? daysBetween(f.createdAt, now) : null,
    idleDays: f.lastEvaluatedAt ? daysBetween(f.lastEvaluatedAt, now) : null };
  if (f.archived) return { ...base, category: 'archived', score: null,
    reasons: ['Archived — excluded from cleanup scoring'] };
  if (f.kind === 'permanent') return { ...base, category: 'keep', score: 0,
    reasons: ['Permanent flag — excluded from stale cleanup, never stale'] };
  if (f.kind === 'unknown') return { ...base, category: 'unknown', score: null,
    reasons: ['Kind unknown (temporary/permanent not stated) — never cleanup-ready'] };
  if (!f.createdAt) return { ...base, category: 'unknown', score: null,
    reasons: ['Created date unknown — age cannot be judged'] };
  if (!f.lastEvaluatedAt) return { ...base, category: 'unknown', score: null,
    reasons: ['Last evaluated unknown — never safe to delete on missing data'] };
  if (base.ageDays! < -1 || base.idleDays! < -1) return { ...base, category: 'unknown', score: null,
    reasons: ['Future-dated created/last-evaluated (clock skew?) — verify before cleanup'] };

  const d: Deduction[] = [];
  const age = Math.max(0, base.ageDays!), idle = Math.max(0, base.idleDays!);
  if (age >= 365) d.push({ label: `Age ${age}d (≥365d)`, points: 35 });
  else if (age >= 180) d.push({ label: `Age ${age}d (≥180d)`, points: 25 });
  else if (age >= 90) d.push({ label: `Age ${age}d (≥90d)`, points: 15 });
  else if (age >= 30) d.push({ label: `Age ${age}d (≥30d)`, points: 5 });
  if (idle >= 180) d.push({ label: `Not evaluated for ${idle}d (≥180d)`, points: 40 });
  else if (idle >= 90) d.push({ label: `Not evaluated for ${idle}d (≥90d)`, points: 30 });
  else if (idle >= 30) d.push({ label: `Not evaluated for ${idle}d (≥30d)`, points: 15 });
  else if (idle >= 7) d.push({ label: `Not evaluated for ${idle}d (≥7d)`, points: 5 });
  if (!f.owner.trim()) d.push({ label: 'Ownerless — nobody to confirm removal', points: 15 });
  if (f.expiryAt && new Date(f.expiryAt).getTime() < now.getTime())
    d.push({ label: 'Expiry date passed', points: 20 });
  else if (!f.expiryAt) d.push({ label: 'No expiry date set', points: 10 });

  const score = Math.min(100, d.reduce((a, x) => a + x.points, 0));
  let category: Category = score >= 70 ? 'cleanup-ready' : score >= 40 ? 'review' : 'keep';
  const reasons: string[] = [];
  if (category === 'cleanup-ready' && idle < 90) {
    category = 'review';
    reasons.push(`Evaluated ${idle}d ago (<90d) — capped at review, not cleanup-ready`);
  }
  if (category === 'keep') reasons.push('Recent / low staleness — keep');
  return { ...base, category, score, deductions: d, reasons };
}

export const realFlags = (s: State) => s.flags.filter(f => !f.sample);
export function metrics(s: State, now = new Date()) {
  const real = realFlags(s);
  if (!real.length) return null;
  const counts: Record<Category, number> = { 'cleanup-ready': 0, review: 0, keep: 0, unknown: 0, archived: 0 };
  for (const f of real) counts[assess(f, now).category]++;
  return { total: real.length, counts };
}
export function ageBuckets(s: State, now = new Date()) {
  const buckets = { '<30d': 0, '30–90d': 0, '90–180d': 0, '180–365d': 0, '365d+': 0, unknown: 0 };
  for (const f of realFlags(s)) {
    if (f.archived) continue;
    const a = assess(f, now).ageDays;
    if (a == null || a < 0) buckets.unknown++;
    else if (a < 30) buckets['<30d']++;
    else if (a < 90) buckets['30–90d']++;
    else if (a < 180) buckets['90–180d']++;
    else if (a < 365) buckets['180–365d']++;
    else buckets['365d+']++;
  }
  return buckets;
}
export function ownerChase(s: State, now = new Date()) {
  const groups = new Map<string, Flag[]>();
  for (const f of realFlags(s)) {
    const c = assess(f, now).category;
    if (c !== 'cleanup-ready' && c !== 'review') continue;
    const owner = f.owner.trim() || '(ownerless)';
    groups.set(owner, [...(groups.get(owner) ?? []), f]);
  }
  return [...groups.entries()].map(([owner, flags]) => ({ owner, flags }))
    .sort((a, b) => (a.owner === '(ownerless)' ? -1 : b.owner === '(ownerless)' ? 1 : b.flags.length - a.flags.length));
}
export const checklistProgress = (f: Flag) =>
  [f.checklist.removeCode, f.checklist.removeConfig, f.checklist.verify].filter(Boolean).length;

// ---- import --------------------------------------------------------------
const ALIASES: Record<string, string[]> = {
  key: ['key', 'flag_key', 'flagkey', 'id', 'name', 'flag_name', 'feature', 'feature_name'],
  name: ['name', 'flag_name', 'display_name', 'title', 'key'],
  kind: ['kind', 'type', 'flag_type', 'temporary', 'permanent', 'lifecycle'],
  createdAt: ['createdat', 'created_at', 'created', 'creationdate', 'creation_date', 'date_created'],
  lastEvaluatedAt: ['lastevaluatedat', 'last_evaluated_at', 'last_evaluated', 'lastevaluated', 'lastseenat', 'last_seen_at', 'last_seen', 'lastusedat', 'last_used_at', 'last_used'],
  lastModifiedAt: ['lastmodifiedat', 'last_modified_at', 'last_modified', 'modifiedat', 'updatedat', 'updated_at', 'updated'],
  expiryAt: ['expiryat', 'expiry_at', 'expiry', 'expiresat', 'expires_at', 'expiration', 'sunsetat', 'sunset_date'],
  owner: ['owner', 'maintainer', 'createdby', 'created_by', 'assignee', 'team', 'maintainer_email'],
  tags: ['tags', 'labels', 'tag'],
  archived: ['archived', 'is_archived', 'archivedat', 'archived_at', 'deleted'],
  description: ['description', 'desc', 'notes'],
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
function parseKind(row: Record<string, unknown>): FlagKind {
  const byNorm = new Map(Object.entries(row).map(([k, v]) => [normKey(k), v]));
  if (byNorm.get('permanent') === true || byNorm.get('permanent') === 'true') return 'permanent';
  if (byNorm.get('temporary') === true || byNorm.get('temporary') === 'true') return 'temporary';
  const s = String(pick(row, 'kind') ?? '').toLowerCase().trim();
  if (['permanent', 'perm', 'kill-switch', 'killswitch', 'ops', 'operational', 'permission'].includes(s)) return 'permanent';
  if (['temporary', 'temp', 'release', 'experiment', 'feature', 'boolean'].includes(s)) return 'temporary';
  return 'unknown';
}
function parseTags(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(x => typeof x === 'object' && x ? String((x as any).name ?? (x as any).value ?? '') : String(x)).filter(Boolean);
  return String(v ?? '').split(/[;,|]/).map(x => x.trim()).filter(Boolean);
}
function ownerText(v: unknown): string {
  if (v && typeof v === 'object') {
    const o = v as any;
    return String(o.email ?? o.name ?? o.key ?? o.summary ?? '');
  }
  return String(v ?? '');
}

export interface ImportResult { flags: Flag[]; skipped: number; reasons: string[]; redacted: number; duplicates: number }
export function rowsToFlags(rows: unknown[], source: string): ImportResult {
  const out: Flag[] = []; const reasons: string[] = []; let skipped = 0, redacted = 0, duplicates = 0;
  const seen = new Map<string, number>();
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { skipped++; reasons.push(`Row ${i + 1}: not an object`); return; }
    const row = { ...(raw as Record<string, unknown>) };
    for (const k of Object.keys(row)) if (isSecretField(k)) { delete row[k]; redacted++; }
    const keyRaw = String(pick(row, 'key') ?? '').trim();
    if (!keyRaw) { skipped++; reasons.push(`Row ${i + 1}: missing flag key/name`); return; }
    if (looksSecret(keyRaw)) { skipped++; redacted++; reasons.push(`Row ${i + 1}: key looked like a secret — refused`); return; }
    const clean = (v: unknown) => { const r = redactSecrets(String(v ?? '')); if (r.redacted) redacted++; return r.text; };
    const archivedRaw = pick(row, 'archived');
    const flag: Flag = {
      id: uid(), key: keyRaw, name: clean(pick(row, 'name') ?? keyRaw), kind: parseKind(row),
      createdAt: parseDate(pick(row, 'createdAt')),
      lastEvaluatedAt: parseDate(pick(row, 'lastEvaluatedAt')),
      lastModifiedAt: parseDate(pick(row, 'lastModifiedAt')),
      expiryAt: parseDate(pick(row, 'expiryAt')),
      owner: clean(ownerText(pick(row, 'owner'))),
      tags: parseTags(pick(row, 'tags')).map(t => clean(t)),
      archived: archivedRaw === true || ['true', 'yes', '1'].includes(String(archivedRaw ?? '').toLowerCase().trim())
        || (typeof archivedRaw === 'string' && !!parseDate(archivedRaw)),
      description: clean(pick(row, 'description') ?? ''),
      source, checkedAt: nowIso(), checklist: emptyChecklist(),
    };
    const dupAt = seen.get(flag.key.toLowerCase());
    if (dupAt !== undefined) {
      duplicates++;
      const prev = out[dupAt];
      if ((flag.lastModifiedAt ?? '') >= (prev.lastModifiedAt ?? '')) out[dupAt] = { ...flag, id: prev.id, checklist: prev.checklist };
      return;
    }
    seen.set(flag.key.toLowerCase(), out.length); out.push(flag);
  });
  return { flags: out, skipped, reasons, redacted, duplicates };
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
  if (!t) return { flags: [], skipped: 0, reasons: ['Empty import'], redacted: 0, duplicates: 0 };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data = JSON.parse(t);
      const rows = Array.isArray(data) ? data
        : data.flags ?? data.items ?? data.features ?? data.data ?? data.results ?? [data];
      return rowsToFlags(Array.isArray(rows) ? rows : [rows], source);
    } catch { return { flags: [], skipped: 1, reasons: ['Invalid JSON'], redacted: 0, duplicates: 0 }; }
  }
  if (t.split('\n').every(l => !l.trim() || l.trim().startsWith('{'))) {
    const rows: unknown[] = []; let bad = 0;
    for (const l of t.split('\n')) { if (!l.trim()) continue; try { rows.push(JSON.parse(l)); } catch { bad++; } }
    const r = rowsToFlags(rows, source); r.skipped += bad; return r;
  }
  return rowsToFlags(parseCsv(t), source);
}

// ---- merge / diff ----------------------------------------------------------
export interface Diff { added: string[]; removed: string[]; changed: string[]; unchanged: number }
const comparable = (f: Flag) => JSON.stringify([f.name, f.kind, f.createdAt, f.lastEvaluatedAt,
  f.lastModifiedAt, f.expiryAt, f.owner, f.tags, f.archived]);
export function diffFlags(current: Flag[], incoming: Flag[]): Diff {
  const cur = new Map(current.filter(f => !f.sample).map(f => [f.key.toLowerCase(), f]));
  const inc = new Map(incoming.map(f => [f.key.toLowerCase(), f]));
  const added: string[] = [], changed: string[] = []; let unchanged = 0;
  for (const [k, f] of inc) {
    const prev = cur.get(k);
    if (!prev) added.push(f.key);
    else if (comparable(prev) !== comparable(f)) changed.push(f.key);
    else unchanged++;
  }
  const removed = [...cur.values()].filter(f => !inc.has(f.key.toLowerCase())).map(f => f.key);
  return { added, removed, changed, unchanged };
}
export function mergeImport(state: State, incoming: Flag[], fullSnapshot = false): { state: State; diff: Diff } {
  const diff = diffFlags(state.flags, incoming);
  const byKey = new Map(realFlags(state).map(f => [f.key.toLowerCase(), f]));
  const merged: Flag[] = [];
  for (const f of incoming) {
    const prev = byKey.get(f.key.toLowerCase());
    merged.push(prev ? { ...f, id: prev.id, checklist: prev.checklist } : f);
    byKey.delete(f.key.toLowerCase());
  }
  if (!fullSnapshot) merged.push(...byKey.values());
  return { state: { flags: merged }, diff };
}
export function addFlag(state: State, f: Flag): State {
  return { flags: [...realFlags(state), f] };
}

// ---- export / backup -------------------------------------------------------
export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export function cleanupPlan(s: State, now = new Date()): string {
  const real = realFlags(s);
  const lines = ['# FlagJanitor cleanup plan', '', `Generated ${now.toISOString()} · ${real.length} real flags (sample excluded)`, ''];
  for (const cat of ['cleanup-ready', 'review', 'unknown', 'keep'] as Category[]) {
    const group = real.filter(f => assess(f, now).category === cat);
    lines.push(`## ${cat} (${group.length})`, '');
    for (const f of group) {
      const a = assess(f, now);
      lines.push(`- **${escMd(f.key)}** (${escMd(f.name)}) — score ${a.score ?? 'unknown'}, owner ${escMd(f.owner || '(ownerless)')}, age ${a.ageDays ?? 'unknown'}d, idle ${a.idleDays ?? 'unknown'}d, checklist ${checklistProgress(f)}/3`);
      for (const d of a.deductions) lines.push(`  - +${d.points} ${escMd(d.label)}`);
      for (const r of a.reasons) lines.push(`  - ${escMd(r)}`);
      lines.push(`  - [${f.checklist.removeCode ? 'x' : ' '}] remove code · [${f.checklist.removeConfig ? 'x' : ' '}] remove config · [${f.checklist.verify ? 'x' : ' '}] verify`);
    }
    lines.push('');
  }
  const archived = real.filter(f => f.archived);
  lines.push(`## archived (excluded, ${archived.length})`, '', ...archived.map(f => `- ${escMd(f.key)}`), '');
  return lines.join('\n');
}
export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'flagjanitor', version: 1, exportedAt: nowIso(), flags: realFlags(s) }, null, 2);
}
export function sanitizeFlag(raw: any): Flag | null {
  if (!raw || typeof raw !== 'object') return null;
  const key = String(raw.key ?? '').trim();
  if (!key || looksSecret(key)) return null;
  const clean = (v: unknown) => redactSecrets(String(v ?? '')).text;
  return {
    id: String(raw.id || uid()), key, name: clean(raw.name ?? key),
    kind: ['temporary', 'permanent'].includes(raw.kind) ? raw.kind : 'unknown',
    createdAt: parseDate(raw.createdAt), lastEvaluatedAt: parseDate(raw.lastEvaluatedAt),
    lastModifiedAt: parseDate(raw.lastModifiedAt), expiryAt: parseDate(raw.expiryAt),
    owner: clean(raw.owner), tags: Array.isArray(raw.tags) ? raw.tags.map((t: unknown) => clean(t)) : [],
    archived: raw.archived === true, description: clean(raw.description),
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso(),
    sample: raw.sample === true,
    checklist: { removeCode: !!raw.checklist?.removeCode, removeConfig: !!raw.checklist?.removeConfig, verify: !!raw.checklist?.verify },
  };
}
export function importBackup(text: string): State | null {
  try {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.flags;
    if (!Array.isArray(rows)) return null;
    const flags = rows.map(sanitizeFlag).filter(Boolean) as Flag[];
    const real = flags.filter(f => !f.sample);
    return { flags: real.length ? real : flags };
  } catch { return null; }
}
export function sanitizeState(raw: any): State {
  if (!raw || !Array.isArray(raw.flags)) return sampleState();
  const flags = raw.flags.map(sanitizeFlag).filter(Boolean) as Flag[];
  const real = flags.filter(f => !f.sample);
  return { flags: real.length ? real : flags.length ? flags : sampleState().flags };
}

// ---- sample ------------------------------------------------------------------
export function sampleState(now = new Date()): State {
  const ago = (d: number) => new Date(now.getTime() - d * DAY).toISOString();
  const mk = (p: Partial<Flag> & { key: string }): Flag => ({
    id: uid(), name: p.key, kind: 'temporary', createdAt: ago(200), lastEvaluatedAt: ago(150),
    lastModifiedAt: ago(150), expiryAt: null, owner: '', tags: [], archived: false, description: '',
    source: 'SAMPLE', checkedAt: nowIso(), sample: true, checklist: emptyChecklist(), ...p,
  });
  return { flags: [
    mk({ key: 'SAMPLE-old-checkout', createdAt: ago(420), lastEvaluatedAt: ago(300), owner: '' }),
    mk({ key: 'SAMPLE-new-search', createdAt: ago(20), lastEvaluatedAt: ago(1), owner: 'priya', expiryAt: ago(-40) }),
    mk({ key: 'SAMPLE-kill-switch-payments', kind: 'permanent', createdAt: ago(900), lastEvaluatedAt: ago(400), owner: 'ops' }),
    mk({ key: 'SAMPLE-mystery-flag', kind: 'unknown', lastEvaluatedAt: null }),
    mk({ key: 'SAMPLE-archived-promo', archived: true, createdAt: ago(600), lastEvaluatedAt: ago(500) }),
    mk({ key: 'SAMPLE-beta-dashboard', createdAt: ago(160), lastEvaluatedAt: ago(100), owner: 'sam' }),
  ] };
}
