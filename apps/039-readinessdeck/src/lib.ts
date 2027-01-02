// ReadinessDeck core: release go/no-go checklist. Advance standards: sample
// labelled, auto-purged on first real data, excluded from metrics/exports;
// unknown never ready; waiver needs reason+approver; expired evidence is not
// evidence; secrets redacted; dedupe; provenance source + checked-at.

export type Status = 'pass' | 'fail' | 'waived' | 'unknown';
export type Verdict = 'GO' | 'NO-GO' | 'INSUFFICIENT EVIDENCE';
export interface Item {
  id: string; key: string; title: string; critical: boolean; status: Status;
  owner: string; evidenceUrl: string; evidenceAt: string | null;
  evidenceExpiresAt: string | null; dueAt: string | null;
  waiverReason: string; waiverApprover: string; notes: string;
  source: string; checkedAt: string;
}
export interface Signoff {
  id: string; by: string; role: string; decision: 'GO' | 'NO-GO'; at: string;
  verdict: Verdict; readiness: number | null; blockers: string[]; note: string;
}
export interface Release {
  id: string; name: string; version: string; owner: string;
  freezeAt: string | null; targetAt: string | null; items: Item[];
  signoffs: Signoff[]; source: string; checkedAt: string; sample?: boolean;
}
export interface State { releases: Release[] }
export interface Assessment {
  verdict: Verdict; readiness: number | null; ready: number; total: number;
  blockers: string[]; warnings: string[]; reasons: string[];
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const DAY = 86400000;
export const nowIso = () => new Date().toISOString();
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const TEMPLATE: { key: string; title: string; critical: boolean }[] = [
  { key: 'tests', title: 'Tests passing (unit + integration + smoke)', critical: true },
  { key: 'migrations', title: 'Database migrations reviewed & reversible', critical: true },
  { key: 'rollback', title: 'Rollback plan written & rehearsed', critical: true },
  { key: 'feature-flag', title: 'Feature flag / gradual rollout configured', critical: false },
  { key: 'docs', title: 'Docs & changelog updated', critical: false },
  { key: 'support-brief', title: 'Support briefed on changes & known issues', critical: false },
  { key: 'security-review', title: 'Security review complete', critical: true },
  { key: 'load-test', title: 'Load / performance test within budget', critical: false },
];
export const templateItems = (source = 'template'): Item[] => TEMPLATE.map(t => ({
  id: uid(), ...t, status: 'unknown' as Status, owner: '', evidenceUrl: '',
  evidenceAt: null, evidenceExpiresAt: null, dueAt: null, waiverReason: '',
  waiverApprover: '', notes: '', source, checkedAt: nowIso(),
}));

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

// ---- secrets / links -------------------------------------------------------
const SECRET_FIELD = /(api[_-]?key|access[_-]?token|auth|secret|password|passwd|credential|private[_-]?key|bearer)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{8,})/i;
export const isSecretField = (k: string) => SECRET_FIELD.test(k);
export const looksSecret = (v: string) => SECRET_VALUE.test(v);
export function redactSecrets(s: string): { text: string; redacted: boolean } {
  if (!looksSecret(s)) return { text: s, redacted: false };
  return { text: s.replace(/\S*(sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]+|xox[baprs]-[A-Za-z0-9-]+)\S*/gi, '[redacted]')
    .replace(/(api[_-]?key|bearer)\s*[:=]?\s*\S+/gi, '$1 [redacted]'), redacted: true };
}
/** Only http/https evidence links survive; credential URLs are refused. */
export function safeUrl(v: unknown): string {
  const s = String(v ?? '').trim(); if (!s) return '';
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
    return u.toString();
  } catch { return ''; }
}

// ---- verdict ---------------------------------------------------------------
export type ItemState = 'ready' | 'failed' | 'waived' | 'unknown' | 'invalid-waiver' | 'expired-evidence';
export function itemState(it: Item, now = new Date()): { state: ItemState; reason: string } {
  if (it.status === 'fail') return { state: 'failed', reason: `${it.title}: FAILED` };
  if (it.status === 'waived') {
    if (!it.waiverReason.trim() || !it.waiverApprover.trim())
      return { state: 'invalid-waiver', reason: `${it.title}: waived without ${!it.waiverReason.trim() ? 'reason' : 'approver'} — waiver invalid, not ready` };
    return { state: 'waived', reason: `${it.title}: waived by ${it.waiverApprover} — ${it.waiverReason}` };
  }
  if (it.status === 'pass') {
    if (it.evidenceExpiresAt && new Date(it.evidenceExpiresAt).getTime() < now.getTime())
      return { state: 'expired-evidence', reason: `${it.title}: evidence expired ${it.evidenceExpiresAt.slice(0, 10)} — pass no longer counts` };
    if (it.evidenceAt && new Date(it.evidenceAt).getTime() > now.getTime() + DAY)
      return { state: 'unknown', reason: `${it.title}: evidence dated in the future — verify` };
    return { state: 'ready', reason: `${it.title}: pass` };
  }
  return { state: 'unknown', reason: `${it.title}: unknown — never counts as ready` };
}

export function assess(r: Release, now = new Date()): Assessment {
  const total = r.items.length;
  if (!total) return { verdict: 'INSUFFICIENT EVIDENCE', readiness: null, ready: 0, total: 0,
    blockers: ['No checklist items — readiness unknown, never GO'], warnings: [], reasons: [] };
  const blockers: string[] = [], warnings: string[] = [], reasons: string[] = [];
  let ready = 0, anyFail = false, anyUnknown = false;
  for (const it of r.items) {
    const { state, reason } = itemState(it, now);
    if (state === 'ready' || state === 'waived') { ready++; if (state === 'waived') warnings.push(reason); }
    else if (state === 'failed') { anyFail = true; blockers.push(reason + (it.critical ? ' (critical)' : '')); }
    else { anyUnknown = true; blockers.push(reason + (it.critical ? ' (critical)' : '')); }
    if (!it.owner.trim() && state !== 'ready') warnings.push(`${it.title}: no owner`);
    if (it.dueAt && new Date(it.dueAt).getTime() < now.getTime() && state !== 'ready' && state !== 'waived')
      warnings.push(`${it.title}: overdue (due ${it.dueAt.slice(0, 10)})`);
    if (it.status === 'pass' && !it.evidenceUrl && it.critical)
      warnings.push(`${it.title}: critical pass without evidence link`);
  }
  const readiness = Math.round((ready / total) * 100);
  const verdict: Verdict = anyFail ? 'NO-GO' : anyUnknown ? 'INSUFFICIENT EVIDENCE' : 'GO';
  reasons.push(anyFail ? 'At least one check failed' : anyUnknown
    ? 'Unknown / invalid-waiver / expired-evidence checks block GO'
    : 'Every check passes or is validly waived');
  return { verdict, readiness, ready, total, blockers, warnings, reasons };
}
export const realReleases = (s: State) => s.releases.filter(r => !r.sample);
export function metrics(s: State, now = new Date()) {
  const real = realReleases(s);
  if (!real.length) return null;
  const counts: Record<Verdict, number> = { GO: 0, 'NO-GO': 0, 'INSUFFICIENT EVIDENCE': 0 };
  for (const r of real) counts[assess(r, now).verdict]++;
  return { total: real.length, counts };
}
export function compareReleases(a: Release, b: Release, now = new Date()) {
  const aa = assess(a, now), bb = assess(b, now);
  const byKey = new Map(a.items.map(i => [i.key.toLowerCase(), i]));
  const changes: string[] = [];
  for (const it of b.items) {
    const prev = byKey.get(it.key.toLowerCase());
    if (!prev) changes.push(`${it.title}: new (${it.status})`);
    else if (prev.status !== it.status) changes.push(`${it.title}: ${prev.status} → ${it.status}`);
    byKey.delete(it.key.toLowerCase());
  }
  for (const prev of byKey.values()) changes.push(`${prev.title}: removed (was ${prev.status})`);
  return { from: aa, to: bb,
    readinessDelta: aa.readiness == null || bb.readiness == null ? null : bb.readiness - aa.readiness,
    changes };
}
export function signoff(r: Release, by: string, role: string, decision: 'GO' | 'NO-GO', note = '', now = new Date()): Signoff {
  const a = assess(r, now);
  return { id: uid(), by: by.trim(), role: role.trim(), decision, at: now.toISOString(),
    verdict: a.verdict, readiness: a.readiness, blockers: [...a.blockers], note: redactSecrets(note).text };
}

// ---- import ------------------------------------------------------------------
const ALIASES: Record<string, string[]> = {
  release: ['release', 'release_name', 'name', 'service', 'app', 'project'],
  version: ['version', 'release_version', 'tag', 'build'],
  freezeAt: ['freezeat', 'freeze_at', 'code_freeze', 'freeze'],
  targetAt: ['targetat', 'target_at', 'release_date', 'ship_date', 'target', 'date'],
  releaseOwner: ['release_owner', 'release_manager', 'manager'],
  key: ['key', 'item_key', 'check_key', 'id', 'check', 'item'],
  title: ['title', 'check', 'item', 'name', 'checklist_item', 'task'],
  critical: ['critical', 'is_critical', 'blocking', 'required', 'severity'],
  status: ['status', 'result', 'state', 'outcome'],
  owner: ['owner', 'assignee', 'responsible', 'team'],
  evidenceUrl: ['evidence_url', 'evidenceurl', 'evidence', 'link', 'url', 'proof'],
  evidenceAt: ['evidence_at', 'evidenceat', 'checked_at', 'verified_at', 'evidence_date'],
  evidenceExpiresAt: ['evidence_expires_at', 'evidenceexpiry', 'evidence_expiry', 'valid_until'],
  dueAt: ['dueat', 'due_at', 'due', 'deadline'],
  waiverReason: ['waiver_reason', 'waiverreason', 'waive_reason', 'reason'],
  waiverApprover: ['waiver_approver', 'waiverapprover', 'approver', 'approved_by'],
  notes: ['notes', 'note', 'comment', 'comments'],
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
function parseStatus(v: unknown): Status {
  const s = String(v ?? '').toLowerCase().trim();
  if (['pass', 'passed', 'ok', 'done', 'complete', 'completed', 'yes', 'true', 'green'].includes(s)) return 'pass';
  if (['fail', 'failed', 'no', 'false', 'red', 'blocked'].includes(s)) return 'fail';
  if (['waived', 'waive', 'accepted', 'risk-accepted', 'skipped', 'n/a', 'na'].includes(s)) return 'waived';
  return 'unknown';
}
const truthy = (v: unknown) => v === true || ['true', 'yes', '1', 'critical', 'blocking', 'required', 'high'].includes(String(v ?? '').toLowerCase().trim());
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || uid();

export interface ImportResult { releases: Release[]; skipped: number; reasons: string[]; redacted: number; duplicates: number }
export function rowsToReleases(rows: unknown[], source: string): ImportResult {
  const reasons: string[] = []; let skipped = 0, redacted = 0, duplicates = 0;
  const byRelease = new Map<string, Release>();
  const clean = (v: unknown) => { const r = redactSecrets(String(v ?? '')); if (r.redacted) redacted++; return r.text; };
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { skipped++; reasons.push(`Row ${i + 1}: not an object`); return; }
    const row = { ...(raw as Record<string, unknown>) };
    for (const k of Object.keys(row)) if (isSecretField(k)) { delete row[k]; redacted++; }
    // Nested release with items[]
    const nested = (row as any).items ?? (row as any).checklist ?? (row as any).checks;
    if (Array.isArray(nested)) {
      const sub = rowsToReleases(nested.map((it: any) => ({
        release: pick(row, 'release'), version: pick(row, 'version'),
        freeze_at: pick(row, 'freezeAt'), target_at: pick(row, 'targetAt'),
        release_owner: pick(row, 'releaseOwner'), ...(it ?? {}),
      })), source);
      skipped += sub.skipped; redacted += sub.redacted; duplicates += sub.duplicates; reasons.push(...sub.reasons);
      for (const r of sub.releases) byRelease.set(`${r.name}|${r.version}`.toLowerCase(), r);
      return;
    }
    const title = clean(pick(row, 'title') ?? '').trim();
    if (!title) { skipped++; reasons.push(`Row ${i + 1}: missing check title`); return; }
    const relName = clean(pick(row, 'release') ?? 'Imported release').trim() || 'Imported release';
    const version = clean(pick(row, 'version') ?? '').trim();
    const rKey = `${relName}|${version}`.toLowerCase();
    let rel = byRelease.get(rKey);
    if (!rel) {
      rel = { id: uid(), name: relName, version, owner: clean(pick(row, 'releaseOwner') ?? ''),
        freezeAt: parseDate(pick(row, 'freezeAt')), targetAt: parseDate(pick(row, 'targetAt')),
        items: [], signoffs: [], source, checkedAt: nowIso() };
      byRelease.set(rKey, rel);
    }
    const key = slug(clean(pick(row, 'key') ?? title));
    const item: Item = {
      id: uid(), key, title, critical: truthy(pick(row, 'critical')),
      status: parseStatus(pick(row, 'status')), owner: clean(pick(row, 'owner') ?? ''),
      evidenceUrl: safeUrl(pick(row, 'evidenceUrl')),
      evidenceAt: parseDate(pick(row, 'evidenceAt')),
      evidenceExpiresAt: parseDate(pick(row, 'evidenceExpiresAt')),
      dueAt: parseDate(pick(row, 'dueAt')),
      waiverReason: clean(pick(row, 'waiverReason') ?? ''),
      waiverApprover: clean(pick(row, 'waiverApprover') ?? ''),
      notes: clean(pick(row, 'notes') ?? ''), source, checkedAt: nowIso(),
    };
    if (pick(row, 'evidenceUrl') && !item.evidenceUrl) reasons.push(`Row ${i + 1}: evidence link refused (not http/https)`);
    const dupAt = rel.items.findIndex(x => x.key === key);
    if (dupAt >= 0) { duplicates++; rel.items[dupAt] = { ...item, id: rel.items[dupAt].id }; }
    else rel.items.push(item);
  });
  return { releases: [...byRelease.values()], skipped, reasons, redacted, duplicates };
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
  if (!t) return { releases: [], skipped: 0, reasons: ['Empty import'], redacted: 0, duplicates: 0 };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data = JSON.parse(t);
      const rows = Array.isArray(data) ? data : data.releases ?? data.items ?? data.checks ?? data.data ?? [data];
      return rowsToReleases(Array.isArray(rows) ? rows : [rows], source);
    } catch { return { releases: [], skipped: 1, reasons: ['Invalid JSON'], redacted: 0, duplicates: 0 }; }
  }
  if (t.split('\n').every(l => !l.trim() || l.trim().startsWith('{'))) {
    const rows: unknown[] = []; let bad = 0;
    for (const l of t.split('\n')) { if (!l.trim()) continue; try { rows.push(JSON.parse(l)); } catch { bad++; } }
    const r = rowsToReleases(rows, source); r.skipped += bad; return r;
  }
  return rowsToReleases(parseCsv(t), source);
}

// ---- merge -------------------------------------------------------------------
export function mergeImport(state: State, incoming: Release[]): { state: State; added: number; updated: number } {
  const real = realReleases(state);
  const byKey = new Map(real.map(r => [`${r.name}|${r.version}`.toLowerCase(), r]));
  let added = 0, updated = 0;
  for (const inc of incoming) {
    const k = `${inc.name}|${inc.version}`.toLowerCase();
    const prev = byKey.get(k);
    if (!prev) { byKey.set(k, inc); added++; continue; }
    updated++;
    const items = new Map(prev.items.map(i => [i.key, i]));
    for (const it of inc.items) items.set(it.key, { ...it, id: items.get(it.key)?.id ?? it.id });
    byKey.set(k, { ...prev, owner: inc.owner || prev.owner,
      freezeAt: inc.freezeAt ?? prev.freezeAt, targetAt: inc.targetAt ?? prev.targetAt,
      items: [...items.values()], source: inc.source, checkedAt: inc.checkedAt });
  }
  return { state: { releases: [...byKey.values()] }, added, updated };
}
export const addRelease = (s: State, r: Release): State => ({ releases: [...realReleases(s), r] });

// ---- export / backup -----------------------------------------------------------
export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export function goNoGoBrief(r: Release, now = new Date()): string {
  const a = assess(r, now);
  const lines = [`# Go / No-Go — ${escMd(r.name)} ${escMd(r.version)}`, '',
    `**Verdict: ${a.verdict}** · readiness ${a.readiness ?? 'unknown'}% (${a.ready}/${a.total} checks ready)`,
    `Generated ${now.toISOString()}${r.sample ? ' · SAMPLE' : ''} · source ${escMd(r.source)} · checked ${r.checkedAt.slice(0, 10)}`, ''];
  if (r.freezeAt) lines.push(`Code freeze: ${r.freezeAt.slice(0, 10)}`);
  if (r.targetAt) lines.push(`Target ship: ${r.targetAt.slice(0, 10)}`);
  lines.push('', '## Blockers', ...(a.blockers.length ? a.blockers.map(b => `- ${escMd(b)}`) : ['- None']), '',
    '## Warnings', ...(a.warnings.length ? a.warnings.map(w => `- ${escMd(w)}`) : ['- None']), '',
    '## Checks', '');
  for (const it of r.items) {
    const { state, reason } = itemState(it, now);
    lines.push(`- [${state === 'ready' || state === 'waived' ? 'x' : ' '}] **${escMd(it.title)}**${it.critical ? ' (critical)' : ''} — ${it.status}/${state}, owner ${escMd(it.owner || '(none)')}${it.dueAt ? `, due ${it.dueAt.slice(0, 10)}` : ''}`);
    lines.push(`  - ${escMd(reason)}`);
    if (it.evidenceUrl) lines.push(`  - Evidence: ${it.evidenceUrl}${it.evidenceExpiresAt ? ` (expires ${it.evidenceExpiresAt.slice(0, 10)})` : ''}`);
  }
  lines.push('', '## Sign-offs', ...(r.signoffs.length
    ? r.signoffs.map(s => `- ${escMd(s.by)} (${escMd(s.role || 'role unstated')}): **${s.decision}** at ${s.at} — verdict at sign-off ${s.verdict}, readiness ${s.readiness ?? 'unknown'}%${s.note ? ` · ${escMd(s.note)}` : ''}`)
    : ['- None yet']), '');
  return lines.join('\n');
}
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function fold(line: string): string {
  const out: string[] = []; let cur = line;
  while (new TextEncoder().encode(cur).length > 75) { out.push(cur.slice(0, 70)); cur = ' ' + cur.slice(70); }
  out.push(cur); return out.join('\r\n');
}
const icsDate = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d+/, '');
export function freezeIcs(s: State, now = new Date()): string {
  const events: string[] = [];
  for (const r of realReleases(s)) {
    for (const [label, at] of [['Code freeze', r.freezeAt], ['Release target', r.targetAt]] as const) {
      if (!at) continue;
      events.push(['BEGIN:VEVENT', `UID:${r.id}-${label}@readinessdeck`,
        `DTSTAMP:${icsDate(now.toISOString())}`, `DTSTART:${icsDate(at)}`,
        fold(`SUMMARY:${icsEsc(`${label}: ${r.name} ${r.version}`)}`),
        'BEGIN:VALARM', 'TRIGGER:-P1D', 'ACTION:DISPLAY',
        fold(`DESCRIPTION:${icsEsc(`${label} tomorrow for ${r.name} ${r.version} — verdict ${assess(r, now).verdict}`)}`),
        'END:VALARM', 'END:VEVENT'].join('\r\n'));
    }
  }
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ReadinessDeck//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
}
export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'readinessdeck', version: 1, exportedAt: nowIso(), releases: realReleases(s) }, null, 2);
}
export function sanitizeItem(raw: any): Item | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = redactSecrets(String(raw.title ?? '')).text.trim();
  if (!title) return null;
  const clean = (v: unknown) => redactSecrets(String(v ?? '')).text;
  return { id: String(raw.id || uid()), key: slug(String(raw.key || title)), title,
    critical: raw.critical === true,
    status: ['pass', 'fail', 'waived'].includes(raw.status) ? raw.status : 'unknown',
    owner: clean(raw.owner), evidenceUrl: safeUrl(raw.evidenceUrl),
    evidenceAt: parseDate(raw.evidenceAt), evidenceExpiresAt: parseDate(raw.evidenceExpiresAt),
    dueAt: parseDate(raw.dueAt), waiverReason: clean(raw.waiverReason),
    waiverApprover: clean(raw.waiverApprover), notes: clean(raw.notes),
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso() };
}
export function sanitizeRelease(raw: any): Release | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = redactSecrets(String(raw.name ?? '')).text.trim();
  if (!name) return null;
  const clean = (v: unknown) => redactSecrets(String(v ?? '')).text;
  return { id: String(raw.id || uid()), name, version: clean(raw.version), owner: clean(raw.owner),
    freezeAt: parseDate(raw.freezeAt), targetAt: parseDate(raw.targetAt),
    items: Array.isArray(raw.items) ? raw.items.map(sanitizeItem).filter(Boolean) as Item[] : [],
    signoffs: Array.isArray(raw.signoffs) ? raw.signoffs.filter((x: any) => x && typeof x === 'object').map((x: any) => ({
      id: String(x.id || uid()), by: clean(x.by), role: clean(x.role),
      decision: x.decision === 'GO' ? 'GO' as const : 'NO-GO' as const,
      at: parseDate(x.at) ?? nowIso(),
      verdict: ['GO', 'NO-GO'].includes(x.verdict) ? x.verdict : 'INSUFFICIENT EVIDENCE' as Verdict,
      readiness: typeof x.readiness === 'number' && Number.isFinite(x.readiness) ? x.readiness : null,
      blockers: Array.isArray(x.blockers) ? x.blockers.map((b: unknown) => clean(b)) : [],
      note: clean(x.note) })) : [],
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso(),
    sample: raw.sample === true };
}
export function importBackup(text: string): State | null {
  try {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.releases;
    if (!Array.isArray(rows)) return null;
    const releases = rows.map(sanitizeRelease).filter(Boolean) as Release[];
    const real = releases.filter(r => !r.sample);
    return { releases: real.length ? real : releases };
  } catch { return null; }
}
export function sanitizeState(raw: any): State {
  if (!raw || !Array.isArray(raw.releases)) return sampleState();
  const releases = raw.releases.map(sanitizeRelease).filter(Boolean) as Release[];
  const real = releases.filter(r => !r.sample);
  return { releases: real.length ? real : releases.length ? releases : sampleState().releases };
}

// ---- sample ----------------------------------------------------------------------
export function sampleState(now = new Date()): State {
  const inDays = (d: number) => new Date(now.getTime() + d * DAY).toISOString();
  const items = templateItems('SAMPLE');
  const set = (key: string, p: Partial<Item>) => Object.assign(items.find(i => i.key === key)!, p);
  set('tests', { status: 'pass', owner: 'priya', evidenceUrl: 'https://example.com/ci/123', evidenceAt: inDays(-1) });
  set('migrations', { status: 'pass', owner: 'sam', evidenceUrl: 'https://example.com/migrations', evidenceAt: inDays(-2), evidenceExpiresAt: inDays(-1) });
  set('rollback', { status: 'waived', owner: 'ops', waiverReason: 'Flag-only change, flag-off is the rollback', waiverApprover: 'release-manager' });
  set('feature-flag', { status: 'pass', owner: 'priya' });
  set('docs', { status: 'fail', owner: 'docs-team', dueAt: inDays(1) });
  set('security-review', { status: 'unknown', owner: '' });
  set('load-test', { status: 'waived', owner: 'sam', waiverReason: '', waiverApprover: '' });
  const rel: Release = { id: uid(), name: 'SAMPLE Checkout', version: 'v2.4.0', owner: 'release-manager',
    freezeAt: inDays(2), targetAt: inDays(4), items, signoffs: [],
    source: 'SAMPLE', checkedAt: nowIso(), sample: true };
  return { releases: [rel] };
}
