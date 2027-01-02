// ContractorWatch core: contractor access expiry. Advance standards: sample
// labelled, auto-purged on first real data, excluded from metrics/exports;
// unknown end date/status never safe; revoked/expired-status never alerts;
// extensions require recorded re-approval; secrets redacted/refused; dedupe;
// provenance source + checked-at.

export type AccessLevel = 'read' | 'write' | 'admin' | 'unknown';
export type GrantStatus = 'active' | 'revoked' | 'expired' | 'pending' | 'unknown';
export type EndState = 'dated' | 'none' | 'unknown';
export type Category = 'critical' | 'expiring' | 'attention' | 'ok' | 'pending' | 'closed';
export type Severity = 'critical' | 'high' | 'medium' | 'info';
export interface Extension {
  id: string; previousEndAt: string | null; newEndAt: string;
  approvedBy: string; approvedAt: string; reason: string;
}
export interface DeprovChecklist {
  disableAccount: boolean; revokeTokens: boolean; removeGroups: boolean; verify: boolean;
}
export interface Grant {
  id: string; person: string; company: string; sponsor: string;
  systems: string[]; accessLevel: AccessLevel;
  startAt: string | null; endAt: string | null; endState: EndState;
  lastUsedAt: string | null; status: GrantStatus; closedAt: string | null;
  extensions: Extension[]; source: string; checkedAt: string; sample?: boolean;
}
export interface State { grants: Grant[]; checklists: Record<string, DeprovChecklist> }
export interface Finding { code: string; severity: Severity; label: string }
export interface Assessment {
  category: Category; findings: Finding[];
  daysToExpiry: number | null; dormantDays: number | null;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const DAY = 86400000;
export const nowIso = () => new Date().toISOString();
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const emptyChecklist = (): DeprovChecklist =>
  ({ disableAccount: false, revokeTokens: false, removeGroups: false, verify: false });
export const personKey = (person: string) => person.trim().toLowerCase();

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
/** Whole calendar days from local date of `iso` to local date of `now` (negative = past). */
export function calendarDaysTo(iso: string, now: Date): number {
  const d = new Date(iso);
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((a - b) / DAY);
}
export const daysSince = (iso: string, now: Date) => -calendarDaysTo(iso, now);

// ---- secrets -------------------------------------------------------------
const SECRET_FIELD = /(api[_-]?key|sdk[_-]?key|access[_-]?token|auth|secret|password|passwd|credential|private[_-]?key|bearer|session)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|access[_-]?token\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})/i;
export const isSecretField = (k: string) => SECRET_FIELD.test(k);
export const looksSecret = (v: string) => SECRET_VALUE.test(v);
export function redactSecrets(s: string): { text: string; redacted: boolean } {
  if (!looksSecret(s)) return { text: s, redacted: false };
  return { text: s.replace(/\S*(sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]+|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16})\S*/gi, '[redacted]')
    .replace(/(api[_-]?key|access[_-]?token|bearer)\s*[:=]?\s*\S+/gi, '$1 [redacted]'), redacted: true };
}

// ---- assessment ------------------------------------------------------------
export function assess(g: Grant, now = new Date()): Assessment {
  const daysToExpiry = g.endState === 'dated' && g.endAt ? calendarDaysTo(g.endAt, now) : null;
  const dormantDays = g.lastUsedAt ? daysSince(g.lastUsedAt, now) : null;
  const base = { daysToExpiry, dormantDays };
  // Inverse: closed grants never alert, whatever else is wrong with the row.
  if (g.status === 'revoked' || g.status === 'expired') {
    return { ...base, category: 'closed', findings: [{
      code: 'closed', severity: 'info',
      label: g.status === 'revoked' ? 'Revoked — closed, never alerts' : 'Expired & deprovisioned — closed, never alerts',
    }] };
  }
  if (g.status === 'pending') {
    const findings: Finding[] = [{ code: 'pending', severity: 'info', label: 'Pending approval — not yet active' }];
    if (daysToExpiry != null && daysToExpiry < 0)
      findings.push({ code: 'pending-past-end', severity: 'medium', label: `Pending but end date passed ${-daysToExpiry}d ago — approve with a new end date or reject` });
    if (!g.sponsor.trim())
      findings.push({ code: 'sponsorless', severity: 'medium', label: 'No internal sponsor named' });
    return { ...base, category: 'pending', findings };
  }

  const f: Finding[] = [];
  if (g.status === 'unknown')
    f.push({ code: 'unknown-status', severity: 'high', label: 'Status unknown — never assume access is safely off or on' });
  if (g.endState === 'dated' && daysToExpiry != null) {
    if (daysToExpiry < 0)
      f.push({ code: 'expired-active', severity: 'critical',
        label: `EXPIRED ${-daysToExpiry}d ago but still active${g.accessLevel === 'admin' ? ' with ADMIN access' : ''} — deprovision or re-approve now` });
    else if (daysToExpiry <= 7)
      f.push({ code: 'expiring-7', severity: 'high', label: `Expires in ${daysToExpiry}d (≤7d) — extend with re-approval or plan deprovision` });
    else if (daysToExpiry <= 30)
      f.push({ code: 'expiring-30', severity: 'medium', label: `Expires in ${daysToExpiry}d (≤30d)` });
  } else if (g.endState === 'none') {
    f.push({ code: 'no-expiry', severity: 'high',
      label: `No expiry date on this grant${g.accessLevel === 'admin' ? ' with ADMIN access' : ''} — set an end date` });
  } else {
    f.push({ code: 'unknown-end', severity: 'high', label: 'End date unknown — never safe, verify the contract end' });
  }
  if (!g.sponsor.trim())
    f.push({ code: 'sponsorless', severity: g.accessLevel === 'admin' ? 'high' : 'medium',
      label: 'No internal sponsor — nobody accountable for this access' });
  if (dormantDays == null)
    f.push({ code: 'unknown-last-used', severity: 'medium', label: 'Last used unknown — dormancy cannot be judged' });
  else if (dormantDays < -1)
    f.push({ code: 'future-last-used', severity: 'medium', label: 'Last used is future-dated (clock skew?) — verify' });
  else if (dormantDays >= 30)
    f.push({ code: 'dormant', severity: 'medium', label: `Dormant — not used for ${dormantDays}d (≥30d)` });
  if (g.startAt && calendarDaysTo(g.startAt, now) > 0)
    f.push({ code: 'not-started', severity: 'medium', label: 'Active before its start date — verify' });
  if (!g.startAt)
    f.push({ code: 'unknown-start', severity: 'info', label: 'Start date unknown' });
  if (!g.company.trim())
    f.push({ code: 'unknown-company', severity: 'info', label: 'Company/vendor unknown' });
  if (g.accessLevel === 'unknown')
    f.push({ code: 'unknown-level', severity: 'info', label: 'Access level unknown' });

  const category: Category = f.some(x => x.severity === 'critical') ? 'critical'
    : f.some(x => x.code === 'expiring-7' || x.code === 'expiring-30') ? 'expiring'
    : f.some(x => x.severity === 'high' || x.severity === 'medium') ? 'attention'
    : 'ok';
  return { ...base, category, findings: f };
}

export const realGrants = (s: State) => s.grants.filter(g => !g.sample);
export function metrics(s: State, now = new Date()) {
  const real = realGrants(s);
  if (!real.length) return null;
  const counts: Record<Category, number> = { critical: 0, expiring: 0, attention: 0, ok: 0, pending: 0, closed: 0 };
  for (const g of real) counts[assess(g, now).category]++;
  return { total: real.length, counts,
    people: new Set(real.map(g => personKey(g.person))).size };
}
export function sponsorChase(s: State, now = new Date()) {
  const groups = new Map<string, Grant[]>();
  for (const g of realGrants(s)) {
    const c = assess(g, now).category;
    if (c !== 'critical' && c !== 'expiring' && c !== 'attention') continue;
    const sponsor = g.sponsor.trim() || '(sponsorless)';
    groups.set(sponsor, [...(groups.get(sponsor) ?? []), g]);
  }
  return [...groups.entries()].map(([sponsor, grants]) => ({ sponsor, grants }))
    .sort((a, b) => (a.sponsor === '(sponsorless)' ? -1 : b.sponsor === '(sponsorless)' ? 1
      : b.grants.length - a.grants.length));
}
export interface PersonSummary { person: string; company: string; grants: Grant[]; worst: Category; checklist: DeprovChecklist }
const WORST: Category[] = ['critical', 'expiring', 'attention', 'pending', 'ok', 'closed'];
export function people(s: State, now = new Date()): PersonSummary[] {
  const map = new Map<string, Grant[]>();
  for (const g of s.grants) map.set(personKey(g.person), [...(map.get(personKey(g.person)) ?? []), g]);
  return [...map.values()].map(grants => ({
    person: grants[0].person,
    company: grants.find(g => g.company)?.company ?? '',
    grants,
    worst: WORST.find(c => grants.some(g => assess(g, now).category === c)) ?? 'closed',
    checklist: s.checklists[personKey(grants[0].person)] ?? emptyChecklist(),
  })).sort((a, b) => WORST.indexOf(a.worst) - WORST.indexOf(b.worst) || a.person.localeCompare(b.person));
}
export const checklistProgress = (c: DeprovChecklist) =>
  [c.disableAccount, c.revokeTokens, c.removeGroups, c.verify].filter(Boolean).length;

// ---- extension / revoke ------------------------------------------------------
export interface ExtendInput { newEndAt: string; approvedBy: string; reason?: string }
export function extendGrant(s: State, id: string, input: ExtendInput, now = new Date()):
  { state: State; error?: string } {
  const g = s.grants.find(x => x.id === id);
  if (!g) return { state: s, error: 'Grant not found.' };
  if (g.sample) return { state: s, error: 'SAMPLE grants are read-only.' };
  if (g.status === 'revoked' || g.status === 'expired')
    return { state: s, error: 'Closed grants cannot be extended — create a new grant instead.' };
  if (!input.approvedBy.trim())
    return { state: s, error: 'Extension requires re-approval: name who approved it.' };
  if (looksSecret(input.approvedBy) || looksSecret(input.reason ?? ''))
    return { state: s, error: 'Secret-shaped values are refused.' };
  const newEnd = parseDate(input.newEndAt);
  if (!newEnd) return { state: s, error: 'New end date is not a valid date.' };
  if (calendarDaysTo(newEnd, now) < 0) return { state: s, error: 'New end date is in the past.' };
  if (g.endState === 'dated' && g.endAt && new Date(newEnd).getTime() <= new Date(g.endAt).getTime())
    return { state: s, error: 'New end date must be after the current end date.' };
  const ext: Extension = { id: uid(), previousEndAt: g.endAt, newEndAt: newEnd,
    approvedBy: input.approvedBy.trim(), approvedAt: now.toISOString(),
    reason: (input.reason ?? '').trim() };
  return { state: { ...s, grants: s.grants.map(x => x.id === id
    ? { ...x, endAt: newEnd, endState: 'dated' as EndState, status: 'active' as GrantStatus,
        extensions: [...x.extensions, ext], checkedAt: now.toISOString() } : x) } };
}
export function revokeGrant(s: State, id: string, now = new Date()): State {
  return { ...s, grants: s.grants.map(g => g.id === id && !g.sample
    ? { ...g, status: 'revoked' as GrantStatus, closedAt: now.toISOString(), checkedAt: now.toISOString() } : g) };
}

// ---- import ------------------------------------------------------------------
const ALIASES: Record<string, string[]> = {
  person: ['person', 'name', 'display_name', 'contractor', 'contractor_name', 'user', 'username', 'full_name', 'email', 'user_email'],
  company: ['company', 'vendor', 'agency', 'employer', 'organization', 'organisation', 'org', 'supplier'],
  sponsor: ['sponsor', 'internal_sponsor', 'manager', 'approver', 'owner', 'requested_by', 'hiring_manager'],
  systems: ['systems', 'system', 'application', 'applications', 'app', 'resource', 'resources', 'groups', 'entitlements'],
  accessLevel: ['access_level', 'accesslevel', 'level', 'role', 'access', 'permission', 'permissions', 'privilege'],
  startAt: ['startat', 'start_at', 'start', 'start_date', 'valid_from', 'granted_at', 'grant_date', 'created', 'created_at'],
  endAt: ['endat', 'end_at', 'end', 'end_date', 'valid_to', 'expires', 'expires_at', 'expiry', 'expiry_date', 'contract_end', 'termination_date'],
  lastUsedAt: ['lastusedat', 'last_used_at', 'last_used', 'last_login', 'lastlogin', 'last_activity', 'last_active'],
  status: ['status', 'account_status', 'state', 'enabled', 'active'],
};
const normKey = (k: string) => k.toLowerCase().replace(/[\s-]+/g, '_');
function rowMap(row: Record<string, unknown>) {
  return new Map(Object.entries(row).map(([k, v]) => [normKey(k), v]));
}
function pick(row: Record<string, unknown>, field: string): unknown {
  const byNorm = rowMap(row);
  for (const a of ALIASES[field]) {
    const v = byNorm.get(normKey(a));
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
function hasField(row: Record<string, unknown>, field: string): boolean {
  const byNorm = rowMap(row);
  return ALIASES[field].some(a => byNorm.has(normKey(a)));
}
function textOf(v: unknown): string {
  if (v && typeof v === 'object') {
    const o = v as any;
    return String(o.email ?? o.name ?? o.displayName ?? o.summary ?? o.value ?? '');
  }
  return String(v ?? '');
}
export function parseStatus(v: unknown): GrantStatus {
  if (v === true) return 'active';
  if (v === false) return 'revoked';
  const s = String(v ?? '').toLowerCase().trim();
  if (['active', 'enabled', 'provisioned', 'approved', 'granted', 'true', 'yes', '1'].includes(s)) return 'active';
  if (['revoked', 'disabled', 'deprovisioned', 'terminated', 'offboarded', 'removed', 'false', 'no', '0'].includes(s)) return 'revoked';
  if (['expired', 'lapsed'].includes(s)) return 'expired';
  if (['pending', 'requested', 'awaiting_approval', 'in_review'].includes(s)) return 'pending';
  return 'unknown';
}
export function parseLevel(v: unknown): AccessLevel {
  const s = String(v ?? '').toLowerCase().trim();
  if (/(admin|administrator|owner|root|full|superuser|privileged)/.test(s)) return 'admin';
  if (/(write|editor|contributor|read[-_ ]?write|modify)/.test(s)) return 'write';
  if (/(read|viewer|view|readonly|read[-_ ]?only|limited)/.test(s)) return 'read';
  return 'unknown';
}
function parseSystems(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(x => textOf(x)).filter(Boolean);
  return String(v ?? '').split(/[;,|]/).map(x => x.trim()).filter(Boolean);
}
const NO_EXPIRY = ['none', 'never', 'no expiry', 'no-expiry', 'permanent', 'indefinite', 'n/a', 'na', '-'];
function parseEnd(row: Record<string, unknown>): { endAt: string | null; endState: EndState } {
  if (!hasField(row, 'endAt')) return { endAt: null, endState: 'unknown' };
  const raw = pick(row, 'endAt');
  if (raw === undefined) return { endAt: null, endState: 'none' }; // column present, blank
  if (typeof raw === 'string' && NO_EXPIRY.includes(raw.toLowerCase().trim()))
    return { endAt: null, endState: 'none' };
  const parsed = parseDate(raw);
  return parsed ? { endAt: parsed, endState: 'dated' } : { endAt: null, endState: 'unknown' };
}
export const grantIdentity = (g: Pick<Grant, 'person' | 'systems' | 'startAt'>) =>
  `${personKey(g.person)}|${[...g.systems].map(x => x.toLowerCase()).sort().join(',')}|${g.startAt?.slice(0, 10) ?? ''}`;

export interface ImportResult { grants: Grant[]; skipped: number; reasons: string[]; redacted: number; duplicates: number }
export function rowsToGrants(rows: unknown[], source: string): ImportResult {
  const out: Grant[] = []; const reasons: string[] = []; let skipped = 0, redacted = 0, duplicates = 0;
  const seen = new Map<string, number>();
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { skipped++; reasons.push(`Row ${i + 1}: not an object`); return; }
    const row = { ...(raw as Record<string, unknown>) };
    for (const k of Object.keys(row)) if (isSecretField(k)) { delete row[k]; redacted++; }
    const personRaw = textOf(pick(row, 'person')).trim();
    if (!personRaw) { skipped++; reasons.push(`Row ${i + 1}: missing person/contractor`); return; }
    if (looksSecret(personRaw)) { skipped++; redacted++; reasons.push(`Row ${i + 1}: person looked like a secret — refused`); return; }
    const clean = (v: unknown) => { const r = redactSecrets(textOf(v)); if (r.redacted) redacted++; return r.text; };
    const { endAt, endState } = parseEnd(row);
    const grant: Grant = {
      id: uid(), person: clean(personRaw), company: clean(pick(row, 'company') ?? ''),
      sponsor: clean(pick(row, 'sponsor') ?? ''),
      systems: parseSystems(pick(row, 'systems')).map(x => clean(x)),
      accessLevel: parseLevel(pick(row, 'accessLevel')),
      startAt: parseDate(pick(row, 'startAt')), endAt, endState,
      lastUsedAt: parseDate(pick(row, 'lastUsedAt')),
      status: hasField(row, 'status') ? parseStatus(pick(row, 'status')) : 'unknown',
      closedAt: null, extensions: [], source, checkedAt: nowIso(),
    };
    const identity = grantIdentity(grant);
    const dupAt = seen.get(identity);
    if (dupAt !== undefined) {
      duplicates++;
      const prev = out[dupAt];
      if ((grant.lastUsedAt ?? '') >= (prev.lastUsedAt ?? ''))
        out[dupAt] = { ...grant, id: prev.id, extensions: prev.extensions };
      return;
    }
    seen.set(identity, out.length); out.push(grant);
  });
  return { grants: out, skipped, reasons, redacted, duplicates };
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
  if (!t) return { grants: [], skipped: 0, reasons: ['Empty import'], redacted: 0, duplicates: 0 };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data = JSON.parse(t);
      const rows = Array.isArray(data) ? data
        : data.grants ?? data.items ?? data.users ?? data.contractors ?? data.data ?? data.results ?? [data];
      return rowsToGrants(Array.isArray(rows) ? rows : [rows], source);
    } catch { return { grants: [], skipped: 1, reasons: ['Invalid JSON'], redacted: 0, duplicates: 0 }; }
  }
  if (t.split('\n').every(l => !l.trim() || l.trim().startsWith('{'))) {
    const rows: unknown[] = []; let bad = 0;
    for (const l of t.split('\n')) { if (!l.trim()) continue; try { rows.push(JSON.parse(l)); } catch { bad++; } }
    const r = rowsToGrants(rows, source); r.skipped += bad; return r;
  }
  return rowsToGrants(parseCsv(t), source);
}

// ---- merge / diff ------------------------------------------------------------
export interface Diff { added: string[]; removed: string[]; changed: string[]; unchanged: number }
const label = (g: Grant) => `${g.person} (${g.systems.join(', ') || 'no system'})`;
const comparable = (g: Grant) => JSON.stringify([g.company, g.sponsor, g.systems, g.accessLevel,
  g.startAt, g.endAt, g.endState, g.lastUsedAt, g.status]);
export function diffGrants(current: Grant[], incoming: Grant[]): Diff {
  const cur = new Map(current.filter(g => !g.sample).map(g => [grantIdentity(g), g]));
  const inc = new Map(incoming.map(g => [grantIdentity(g), g]));
  const added: string[] = [], changed: string[] = []; let unchanged = 0;
  for (const [k, g] of inc) {
    const prev = cur.get(k);
    if (!prev) added.push(label(g));
    else if (comparable(prev) !== comparable(g)) changed.push(label(g));
    else unchanged++;
  }
  const removed = [...cur.values()].filter(g => !inc.has(grantIdentity(g))).map(label);
  return { added, removed, changed, unchanged };
}
export function mergeImport(state: State, incoming: Grant[], fullSnapshot = false):
  { state: State; diff: Diff } {
  const diff = diffGrants(state.grants, incoming);
  const byId = new Map(realGrants(state).map(g => [grantIdentity(g), g]));
  const merged: Grant[] = [];
  for (const g of incoming) {
    const prev = byId.get(grantIdentity(g));
    // Extension re-approval history is ours — an import never erases it.
    merged.push(prev ? { ...g, id: prev.id, extensions: prev.extensions,
      endAt: prev.extensions.length && prev.endAt && (!g.endAt || prev.endAt > g.endAt) ? prev.endAt : g.endAt,
      endState: prev.extensions.length && prev.endAt && (!g.endAt || prev.endAt > g.endAt) ? 'dated' : g.endState } : g);
    byId.delete(grantIdentity(g));
  }
  if (!fullSnapshot) merged.push(...byId.values());
  const sampleOnly = state.grants.length > 0 && realGrants(state).length === 0;
  return { state: { grants: merged, checklists: sampleOnly ? {} : state.checklists }, diff };
}
export function addGrant(state: State, g: Grant): State {
  const sampleOnly = state.grants.length > 0 && realGrants(state).length === 0;
  return { grants: [...realGrants(state), g], checklists: sampleOnly ? {} : state.checklists };
}

// ---- export / backup ---------------------------------------------------------
export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export const csvCell = (s: string) => {
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
};
export function auditMarkdown(s: State, now = new Date()): string {
  const real = realGrants(s);
  const lines = ['# ContractorWatch audit list', '',
    `Generated ${now.toISOString()} · ${real.length} real grants (sample excluded)`, ''];
  for (const cat of ['critical', 'expiring', 'attention', 'pending', 'ok', 'closed'] as Category[]) {
    const group = real.filter(g => assess(g, now).category === cat);
    lines.push(`## ${cat} (${group.length})`, '');
    for (const g of group) {
      const a = assess(g, now);
      lines.push(`- **${escMd(g.person)}** (${escMd(g.company || 'company unknown')}) — ${escMd(g.systems.join(', ') || 'no system')}, ${g.accessLevel}, sponsor ${escMd(g.sponsor || '(sponsorless)')}, end ${g.endState === 'dated' ? g.endAt!.slice(0, 10) : g.endState}, status ${g.status}`);
      for (const f of a.findings) lines.push(`  - [${f.severity}] ${escMd(f.label)}`);
      for (const e of g.extensions)
        lines.push(`  - extension to ${e.newEndAt.slice(0, 10)} re-approved by ${escMd(e.approvedBy)} on ${e.approvedAt.slice(0, 10)}${e.reason ? ` — ${escMd(e.reason)}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
export function auditCsv(s: State, now = new Date()): string {
  const head = ['person', 'company', 'sponsor', 'systems', 'access_level', 'start', 'end', 'end_state',
    'last_used', 'status', 'category', 'days_to_expiry', 'findings', 'extensions', 'source', 'checked_at'];
  const rows = realGrants(s).map(g => {
    const a = assess(g, now);
    return [g.person, g.company, g.sponsor, g.systems.join('; '), g.accessLevel,
      g.startAt?.slice(0, 10) ?? '', g.endAt?.slice(0, 10) ?? '', g.endState,
      g.lastUsedAt?.slice(0, 10) ?? '', g.status, a.category,
      a.daysToExpiry == null ? '' : String(a.daysToExpiry),
      a.findings.map(f => `${f.severity}:${f.code}`).join('; '),
      String(g.extensions.length), g.source, g.checkedAt].map(csvCell).join(',');
  });
  return [head.join(','), ...rows].join('\n') + '\n';
}
const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function foldIcs(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  let out = '', cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > 74) { out += cur + '\r\n '; cur = ch; }
    else cur += ch;
  }
  return out + cur;
}
export function expiryIcs(s: State, now = new Date()): { ics: string; events: number; excluded: number } {
  const real = realGrants(s);
  const eligible = real.filter(g => g.status === 'active' && g.endState === 'dated' && g.endAt
    && calendarDaysTo(g.endAt, now) >= 0);
  const stamp = now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ContractorWatch//EN'];
  for (const g of eligible) {
    const day = g.endAt!.slice(0, 10).replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${g.id}@contractorwatch`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `SUMMARY:${icsEscape(`Contractor access expires: ${g.person} (${g.systems.join(', ') || 'no system'})`)}`,
      `DESCRIPTION:${icsEscape(`Sponsor: ${g.sponsor || '(sponsorless)'} · Company: ${g.company || 'unknown'} · Level: ${g.accessLevel}. Extend only with recorded re-approval, or deprovision.`)}`,
      'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY',
      `DESCRIPTION:${icsEscape(`Access for ${g.person} expires in 7 days`)}`, 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { ics: lines.map(foldIcs).join('\r\n') + '\r\n',
    events: eligible.length, excluded: real.length - eligible.length };
}
export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'contractorwatch', version: 1, exportedAt: nowIso(),
    grants: realGrants(s), checklists: s.checklists }, null, 2);
}
export function sanitizeGrant(raw: any): Grant | null {
  if (!raw || typeof raw !== 'object') return null;
  const person = String(raw.person ?? '').trim();
  if (!person || looksSecret(person)) return null;
  const clean = (v: unknown) => redactSecrets(textOf(v)).text;
  const endAt = parseDate(raw.endAt);
  const endState: EndState = endAt ? 'dated' : raw.endState === 'none' ? 'none' : 'unknown';
  const extensions: Extension[] = Array.isArray(raw.extensions) ? raw.extensions
    .filter((e: any) => e && parseDate(e.newEndAt) && String(e.approvedBy ?? '').trim()
      && !looksSecret(String(e.approvedBy)))
    .map((e: any) => ({ id: String(e.id || uid()), previousEndAt: parseDate(e.previousEndAt),
      newEndAt: parseDate(e.newEndAt)!, approvedBy: clean(e.approvedBy),
      approvedAt: parseDate(e.approvedAt) ?? nowIso(), reason: clean(e.reason ?? '') })) : [];
  return {
    id: String(raw.id || uid()), person: clean(person), company: clean(raw.company),
    sponsor: clean(raw.sponsor),
    systems: Array.isArray(raw.systems) ? raw.systems.map((x: unknown) => clean(x)).filter(Boolean) : [],
    accessLevel: ['read', 'write', 'admin'].includes(raw.accessLevel) ? raw.accessLevel : 'unknown',
    startAt: parseDate(raw.startAt), endAt, endState,
    lastUsedAt: parseDate(raw.lastUsedAt),
    status: ['active', 'revoked', 'expired', 'pending'].includes(raw.status) ? raw.status : 'unknown',
    closedAt: parseDate(raw.closedAt), extensions,
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso(),
    sample: raw.sample === true,
  };
}
function sanitizeChecklists(raw: any): Record<string, DeprovChecklist> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, DeprovChecklist> = {};
  for (const [k, v] of Object.entries(raw as Record<string, any>)) {
    if (!v || typeof v !== 'object') continue;
    out[personKey(k)] = { disableAccount: !!v.disableAccount, revokeTokens: !!v.revokeTokens,
      removeGroups: !!v.removeGroups, verify: !!v.verify };
  }
  return out;
}
export function importBackup(text: string): State | null {
  try {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.grants;
    if (!Array.isArray(rows)) return null;
    const grants = rows.map(sanitizeGrant).filter(Boolean) as Grant[];
    const real = grants.filter(g => !g.sample);
    return { grants: real.length ? real : grants,
      checklists: real.length ? sanitizeChecklists(data.checklists) : {} };
  } catch { return null; }
}
export function sanitizeState(raw: any): State {
  if (!raw || !Array.isArray(raw.grants)) return sampleState();
  const grants = raw.grants.map(sanitizeGrant).filter(Boolean) as Grant[];
  const real = grants.filter(g => !g.sample);
  if (real.length) return { grants: real, checklists: sanitizeChecklists(raw.checklists) };
  return grants.length ? { grants, checklists: {} } : sampleState();
}

// ---- sample ------------------------------------------------------------------
export function sampleState(now = new Date()): State {
  const at = (d: number) => new Date(now.getTime() + d * DAY).toISOString();
  const mk = (p: Partial<Grant> & { person: string }): Grant => ({
    id: uid(), company: 'SAMPLE Vendor', sponsor: 'priya', systems: ['VPN'], accessLevel: 'write',
    startAt: at(-90), endAt: at(60), endState: 'dated', lastUsedAt: at(-2), status: 'active',
    closedAt: null, extensions: [], source: 'SAMPLE', checkedAt: nowIso(), sample: true, ...p,
  });
  return { grants: [
    mk({ person: 'SAMPLE Expired Erin', systems: ['AWS prod'], accessLevel: 'admin', endAt: at(-12), lastUsedAt: at(-1) }),
    mk({ person: 'SAMPLE Expiring Evan', endAt: at(5) }),
    mk({ person: 'SAMPLE Soon Sara', endAt: at(20), systems: ['GitHub'] }),
    mk({ person: 'SAMPLE Noexpiry Ned', endAt: null, endState: 'none', sponsor: '', accessLevel: 'admin', lastUsedAt: at(-80) }),
    mk({ person: 'SAMPLE Unknown Uma', endAt: null, endState: 'unknown', systems: ['Jira'] }),
    mk({ person: 'SAMPLE Revoked Raj', status: 'revoked', endAt: at(-200), sponsor: '', lastUsedAt: at(-210), closedAt: at(-199) }),
    mk({ person: 'SAMPLE Okay Olga', endAt: at(120), accessLevel: 'read' }),
  ], checklists: {} };
}
