// AckDesk core — policy acknowledgement coverage. Unknown never reads as compliant or 0.
export type Status = 'active' | 'leaver' | 'unknown';
export interface Policy { id: string; name: string; version: string; effective: string | null; owner: string; ackDueDays: number | null; sample?: boolean; source: string; checkedAt: string }
export interface Person { id: string; name: string; email: string; team: string; manager: string; status: Status; sample?: boolean; source: string; checkedAt: string }
export interface Ack { id: string; personKey: string; policyName: string; version: string; ackedAt: string | null; sample?: boolean; source: string; checkedAt: string }
export interface State { policies: Policy[]; people: Person[]; acks: Ack[] }
export type AckState = 'compliant' | 'stale-version' | 'never-acked' | 'unknown-date' | 'future-date';
export interface Row { person: Person; state: AckState; ackedAt: string | null; ackedVersion: string | null; overdue: boolean; daysToDue: number | null }
export interface Coverage { policy: Policy; dueDate: string | null; eligible: number; compliant: number; stale: number; never: number; unknownDate: number; futureDate: number; leaversExcluded: number; unknownStatus: number; pct: number | null; rows: Row[] }

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const todayLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function parseDate(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) { const d = new Date(v < 1e11 ? v * 1000 : v); return isNaN(+d) ? null : todayLocal(d); }
  const s = String(v).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/) || s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  let y: number, mo: number, da: number;
  if (m && m[1].length === 4) { y = +m[1]; mo = +m[2]; da = +m[3]; }
  else if (m) { da = +m[1]; mo = +m[2]; y = +m[3]; }
  else { const d = new Date(s); return isNaN(+d) ? null : todayLocal(d); }
  const d = new Date(y, mo - 1, da);
  return d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === da ? todayLocal(d) : null;
}
export const addDays = (date: string, n: number) => { const [y, m, d] = date.split('-').map(Number); return todayLocal(new Date(y, m - 1, d + n)); };
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T12:00:00') - Date.parse(a + 'T12:00:00')) / 864e5);

const SECRET = /(sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|AKIA[A-Z0-9]{12,}|xox[bap]-[A-Za-z0-9-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;
export const redactSecrets = (s: string) => s.replace(SECRET, '[redacted-secret]');
const SECRET_KEY = /(api[_-]?key|secret|password|passwd|token|credential|private[_-]?key)/i;
export function cleanRecord(r: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (!SECRET_KEY.test(k)) o[k] = typeof v === 'string' ? redactSecrets(v) : v;
  return o;
}

export function parseCsv(text: string): Record<string, string>[] {
  const t = text.replace(/^\uFEFF/, '');
  const first = t.split(/\r?\n/)[0] || '';
  const delim = ['\t', ';', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let cur = [''], q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; } else q = false; } else cur[cur.length - 1] += c; }
    else if (c === '"') q = true;
    else if (c === delim) cur.push('');
    else if (c === '\n') { rows.push(cur); cur = ['']; }
    else if (c !== '\r') cur[cur.length - 1] += c;
  }
  if (cur.some(x => x.trim())) rows.push(cur);
  if (!rows.length) return [];
  const head = rows[0].map(h => norm(h).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return rows.slice(1).filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export function parseRows(text: string): Record<string, unknown>[] {
  const t = text.trim(); if (!t) return [];
  if (t.startsWith('[') || t.startsWith('{')) {
    try {
      const j = JSON.parse(t);
      const arr = Array.isArray(j) ? j : (j.people || j.employees || j.policies || j.acknowledgements || j.acknowledgments || j.acks || j.data || [j]);
      return (Array.isArray(arr) ? arr : []).filter(x => x && typeof x === 'object').map(x => cleanRecord(Object.fromEntries(Object.entries(x).map(([k, v]) => [norm(k).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), v]))));
    } catch { /* NDJSON/CSV below */ }
    const lines = t.split(/\r?\n/).filter(Boolean);
    if (lines.length > 1 && lines.every(l => l.trim().startsWith('{'))) {
      try { return lines.map(l => cleanRecord(Object.fromEntries(Object.entries(JSON.parse(l)).map(([k, v]) => [norm(k).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), v])))); } catch { /* csv */ }
    }
  }
  return parseCsv(t).map(r => cleanRecord(r));
}
const pick = (r: Record<string, unknown>, keys: string[]) => { for (const k of keys) { const v = r[k]; if (v != null && String(v).trim() !== '') return String(v).trim(); } return ''; };
const now = () => new Date().toISOString();

export interface Preview<T> { items: T[]; skipped: { row: number; reason: string }[] }
export function importPeople(text: string, source = 'import'): Preview<Person> {
  const items: Person[] = [], skipped: Preview<Person>['skipped'] = [];
  parseRows(text).forEach((r, i) => {
    const name = pick(r, ['name', 'full_name', 'employee_name', 'display_name', 'person']);
    const email = pick(r, ['email', 'work_email', 'employee_email', 'mail']).toLowerCase();
    const extId = pick(r, ['employee_id', 'id', 'person_id', 'staff_id', 'user_id']);
    if (!name && !email && !extId) { skipped.push({ row: i + 2, reason: 'no name, email or employee id' }); return; }
    const raw = norm(pick(r, ['employment_status', 'status', 'employee_status', 'state']));
    const status: Status = /^(active|employed|current|present)$/.test(raw) ? 'active'
      : /(leaver|left|terminated|inactive|former|resigned|departed|offboarded|alumni)/.test(raw) ? 'leaver' : 'unknown';
    items.push({ id: extId || email || uid(), name: redactSecrets(name || email || extId), email, team: pick(r, ['team', 'department', 'dept', 'division', 'group']), manager: pick(r, ['manager', 'manager_name', 'reports_to', 'supervisor']), status, source, checkedAt: now() });
  });
  return { items, skipped };
}
export function importPolicies(text: string, source = 'import'): Preview<Policy> {
  const items: Policy[] = [], skipped: Preview<Policy>['skipped'] = [];
  parseRows(text).forEach((r, i) => {
    const name = pick(r, ['name', 'policy', 'policy_name', 'title', 'document']);
    const version = pick(r, ['version', 'policy_version', 'ver', 'revision']);
    if (!name || !version) { skipped.push({ row: i + 2, reason: 'policy name and version are required' }); return; }
    const dueRaw = pick(r, ['ack_due_days', 'due_days', 'acknowledgement_due_days', 'acknowledgment_due_days', 'due_within_days']);
    const due = dueRaw === '' ? null : Number(dueRaw);
    items.push({ id: uid(), name: redactSecrets(name), version, effective: parseDate(pick(r, ['effective', 'effective_date', 'published', 'published_at', 'release_date'])), owner: pick(r, ['owner', 'policy_owner', 'author']), ackDueDays: due != null && Number.isFinite(due) && due >= 0 ? Math.round(due) : null, source, checkedAt: now() });
  });
  return { items, skipped };
}
export function importAcks(text: string, source = 'import'): Preview<Ack> {
  const items: Ack[] = [], skipped: Preview<Ack>['skipped'] = [];
  parseRows(text).forEach((r, i) => {
    const personKey = (pick(r, ['email', 'work_email', 'employee_email', 'employee_id', 'person_id', 'person', 'name', 'employee', 'user']) || '').toLowerCase();
    const policyName = pick(r, ['policy', 'policy_name', 'document', 'title']);
    const version = pick(r, ['version', 'policy_version', 'ver', 'acknowledged_version']);
    if (!personKey || !policyName || !version) { skipped.push({ row: i + 2, reason: 'person, policy and version are required' }); return; }
    const ackedAt = parseDate(pick(r, ['acked_at', 'acknowledged_at', 'acknowledgment_date', 'acknowledgement_date', 'completed_at', 'completion_date', 'date', 'timestamp']));
    items.push({ id: uid(), personKey, policyName: redactSecrets(policyName), version, ackedAt, source, checkedAt: now() });
  });
  return { items, skipped };
}

export const personKeyOf = (p: Person) => norm(p.email || p.id || p.name);
export function mergePeople(old: Person[], incoming: Person[]): { list: Person[]; added: number; updated: number } {
  const list = [...old]; let added = 0, updated = 0;
  for (const p of incoming) {
    const ix = list.findIndex(x => personKeyOf(x) === personKeyOf(p) || (p.email && norm(x.email) === norm(p.email)));
    if (ix < 0) { list.push(p); added++; }
    else { const cur = list[ix]; list[ix] = { ...cur, name: p.name || cur.name, email: p.email || cur.email, team: p.team || cur.team, manager: p.manager || cur.manager, status: p.status !== 'unknown' ? p.status : cur.status, source: p.source, checkedAt: p.checkedAt }; updated++; }
  }
  return { list, added, updated };
}
export function mergePolicies(old: Policy[], incoming: Policy[]): { list: Policy[]; added: number; updated: number } {
  const list = [...old]; let added = 0, updated = 0;
  for (const p of incoming) {
    const ix = list.findIndex(x => norm(x.name) === norm(p.name) && norm(x.version) === norm(p.version));
    if (ix < 0) { list.push(p); added++; }
    else { const cur = list[ix]; list[ix] = { ...cur, effective: p.effective ?? cur.effective, owner: p.owner || cur.owner, ackDueDays: p.ackDueDays ?? cur.ackDueDays, source: p.source, checkedAt: p.checkedAt }; updated++; }
  }
  return { list, added, updated };
}
export const ackKey = (a: Ack) => `${norm(a.personKey)}|${norm(a.policyName)}|${norm(a.version)}|${a.ackedAt ?? 'unknown'}`;
export function mergeAcks(old: Ack[], incoming: Ack[]): { list: Ack[]; added: number; duplicates: number } {
  const seen = new Set(old.map(ackKey)); const list = [...old]; let added = 0, duplicates = 0;
  for (const a of incoming) { if (seen.has(ackKey(a))) duplicates++; else { seen.add(ackKey(a)); list.push(a); added++; } }
  return { list, added, duplicates };
}
export const purgeSample = (s: State): State => ({ policies: s.policies.filter(x => !x.sample), people: s.people.filter(x => !x.sample), acks: s.acks.filter(x => !x.sample) });
export const hasSample = (s: State) => [...s.policies, ...s.people, ...s.acks].some(x => x.sample);
export const hasReal = (s: State) => [...s.policies, ...s.people, ...s.acks].some(x => !x.sample);

const verCmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
export function currentPolicies(policies: Policy[]): Policy[] {
  const byName = new Map<string, Policy>();
  for (const p of policies) {
    const k = norm(p.name), cur = byName.get(k);
    if (!cur) { byName.set(k, p); continue; }
    if ((p.effective ?? '') > (cur.effective ?? '') || ((p.effective ?? '') === (cur.effective ?? '') && verCmp(p.version, cur.version) > 0)) byName.set(k, p);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export function coverage(policy: Policy, people: Person[], acks: Ack[], today = todayLocal()): Coverage {
  const dueDate = policy.effective && policy.ackDueDays != null ? addDays(policy.effective, policy.ackDueDays) : null;
  const daysToDue = dueDate ? daysBetween(today, dueDate) : null;
  const relevant = acks.filter(a => norm(a.policyName) === norm(policy.name));
  const rows: Row[] = [];
  let leaversExcluded = 0, unknownStatus = 0;
  for (const person of people) {
    if (person.status === 'leaver') { leaversExcluded++; continue; }
    if (person.status === 'unknown') { unknownStatus++; continue; }
    const mine = relevant.filter(a => norm(a.personKey) === personKeyOf(person) || norm(a.personKey) === norm(person.name) || norm(a.personKey) === norm(person.id) || (person.email && norm(a.personKey) === norm(person.email)));
    const current = mine.filter(a => norm(a.version) === norm(policy.version));
    let state: AckState, ackedAt: string | null = null, ackedVersion: string | null = null;
    const valid = current.filter(a => a.ackedAt && a.ackedAt <= today).sort((a, b) => (b.ackedAt! > a.ackedAt! ? 1 : -1))[0];
    if (valid) { state = 'compliant'; ackedAt = valid.ackedAt; ackedVersion = valid.version; }
    else if (current.some(a => a.ackedAt && a.ackedAt > today)) { state = 'future-date'; ackedAt = current.find(a => a.ackedAt && a.ackedAt > today)!.ackedAt; ackedVersion = policy.version; }
    else if (current.length) { state = 'unknown-date'; ackedVersion = policy.version; }
    else if (mine.length) { const latest = [...mine].sort((a, b) => verCmp(b.version, a.version))[0]; state = 'stale-version'; ackedAt = latest.ackedAt; ackedVersion = latest.version; }
    else state = 'never-acked';
    rows.push({ person, state, ackedAt, ackedVersion, overdue: state !== 'compliant' && daysToDue != null && daysToDue < 0, daysToDue });
  }
  const count = (s: AckState) => rows.filter(r => r.state === s).length;
  const eligible = rows.length, compliant = count('compliant');
  return { policy, dueDate, eligible, compliant, stale: count('stale-version'), never: count('never-acked'), unknownDate: count('unknown-date'), futureDate: count('future-date'), leaversExcluded, unknownStatus, pct: eligible ? Math.round((compliant / eligible) * 1000) / 10 : null, rows };
}
export function allCoverage(state: State, today = todayLocal(), includeSample = false): Coverage[] {
  const f = <T extends { sample?: boolean }>(xs: T[]) => includeSample ? xs : xs.filter(x => !x.sample);
  return currentPolicies(f(state.policies)).map(p => coverage(p, f(state.people), f(state.acks), today));
}
export function overdueByTeam(covs: Coverage[]): { team: string; manager: string; count: number; names: string[] }[] {
  const map = new Map<string, { team: string; manager: string; count: number; names: string[] }>();
  for (const c of covs) for (const r of c.rows) if (r.overdue) {
    const team = r.person.team || 'Unknown team', manager = r.person.manager || 'Unknown manager', k = team + '|' + manager;
    const g = map.get(k) || { team, manager, count: 0, names: [] }; g.count++; if (!g.names.includes(r.person.name)) g.names.push(r.person.name); map.set(k, g);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

export const mdEscape = (s: string) => redactSecrets(String(s)).replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export const csvCell = (s: string) => { let v = redactSecrets(String(s)); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
export const maskEmail = (e: string) => e.includes('@') ? e[0] + '***@' + e.split('@')[1] : (e ? '***' : '');
export const maskName = (n: string) => n.split(/\s+/).map(w => w ? w[0] + '***' : '').join(' ');
export function evidenceMarkdown(covs: Coverage[], redactPii = false, generatedAt = now()): string {
  const lines = [`# AckDesk evidence pack`, ``, `Generated: ${generatedAt}`, `Coverage counts current policy versions only. Old-version acknowledgement = stale, not compliant. Leavers excluded; unknown-status people flagged separately.`, ``];
  for (const c of covs) {
    lines.push(`## ${mdEscape(c.policy.name)} v${mdEscape(c.policy.version)}`, ``,
      `- Effective: ${c.policy.effective ?? 'unknown'} · Owner: ${mdEscape(c.policy.owner || 'unknown')} · Due: ${c.dueDate ?? 'unknown'}`,
      `- Coverage: ${c.pct == null ? 'unknown (no eligible people)' : c.pct + '%'} (${c.compliant}/${c.eligible} eligible) · stale ${c.stale} · never ${c.never} · unknown-date ${c.unknownDate} · future-date ${c.futureDate}`,
      `- Excluded: ${c.leaversExcluded} leaver(s) · ${c.unknownStatus} unknown-status`, ``,
      `| Person | Email | Team | Manager | State | Acked version | Acked at |`, `|---|---|---|---|---|---|---|`);
    for (const r of c.rows) lines.push(`| ${mdEscape(redactPii ? maskName(r.person.name) : r.person.name)} | ${mdEscape(redactPii ? maskEmail(r.person.email) : r.person.email)} | ${mdEscape(r.person.team || 'unknown')} | ${mdEscape(r.person.manager || 'unknown')} | ${r.state}${r.overdue ? ' (overdue)' : ''} | ${mdEscape(r.ackedVersion ?? '—')} | ${r.ackedAt ?? 'unknown'} |`);
    lines.push(``);
  }
  return lines.join('\n');
}
export function evidenceCsv(covs: Coverage[], redactPii = false): string {
  const head = ['policy', 'current_version', 'due_date', 'person', 'email', 'team', 'manager', 'state', 'overdue', 'acked_version', 'acked_at'];
  const rows = [head.join(',')];
  for (const c of covs) for (const r of c.rows) rows.push([c.policy.name, c.policy.version, c.dueDate ?? '', redactPii ? maskName(r.person.name) : r.person.name, redactPii ? maskEmail(r.person.email) : r.person.email, r.person.team, r.person.manager, r.state, String(r.overdue), r.ackedVersion ?? '', r.ackedAt ?? ''].map(csvCell).join(','));
  return rows.join('\n');
}
export function reminderList(covs: Coverage[], redactPii = false): string {
  const lines = ['# AckDesk reminders — not yet compliant on current version', ''];
  for (const c of covs) {
    const pending = c.rows.filter(r => r.state !== 'compliant');
    if (!pending.length) continue;
    lines.push(`## ${mdEscape(c.policy.name)} v${mdEscape(c.policy.version)} (due ${c.dueDate ?? 'unknown'})`, '');
    for (const r of pending) lines.push(`- ${mdEscape(redactPii ? maskName(r.person.name) : r.person.name)} <${mdEscape(redactPii ? maskEmail(r.person.email) : r.person.email)}> — ${r.state}${r.overdue ? ', OVERDUE' : ''} — team ${mdEscape(r.person.team || 'unknown')}, manager ${mdEscape(r.person.manager || 'unknown')}`);
    lines.push('');
  }
  return lines.length > 2 ? lines.join('\n') : lines.join('\n') + 'Everyone eligible is compliant.\n';
}

export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'ackdesk', version: 1, exportedAt: now(), ...purgeSample(s) }, null, 2);
}
export function importBackup(text: string): State {
  const j = JSON.parse(text);
  if (!j || typeof j !== 'object') throw new Error('Not an AckDesk backup');
  const arr = (x: unknown) => Array.isArray(x) ? x : [];
  const policies: Policy[] = arr(j.policies).filter((p: any) => p?.name && p?.version).map((p: any) => ({ id: String(p.id || uid()), name: redactSecrets(String(p.name)), version: String(p.version), effective: parseDate(p.effective), owner: String(p.owner || ''), ackDueDays: p.ackDueDays == null || !Number.isFinite(+p.ackDueDays) ? null : Math.max(0, Math.round(+p.ackDueDays)), source: String(p.source || 'backup'), checkedAt: String(p.checkedAt || now()) }));
  const people: Person[] = arr(j.people).filter((p: any) => p?.name || p?.email).map((p: any) => ({ id: String(p.id || p.email || uid()), name: redactSecrets(String(p.name || p.email)), email: String(p.email || '').toLowerCase(), team: String(p.team || ''), manager: String(p.manager || ''), status: (['active', 'leaver', 'unknown'].includes(p.status) ? p.status : 'unknown') as Status, source: String(p.source || 'backup'), checkedAt: String(p.checkedAt || now()) }));
  const acks: Ack[] = arr(j.acks).filter((a: any) => a?.personKey && a?.policyName && a?.version).map((a: any) => ({ id: String(a.id || uid()), personKey: String(a.personKey).toLowerCase(), policyName: redactSecrets(String(a.policyName)), version: String(a.version), ackedAt: parseDate(a.ackedAt), source: String(a.source || 'backup'), checkedAt: String(a.checkedAt || now()) }));
  return { policies: mergePolicies([], policies).list, people: mergePeople([], people).list, acks: mergeAcks([], acks).list };
}
export function sanitizeState(j: unknown): State {
  try { const s = importBackup(JSON.stringify(j)); const raw = j as State;
    // Preserve sample flags only for the untouched sample seed.
    if (raw && hasSample(raw) && !hasReal(raw)) return raw;
    return s;
  } catch { return { policies: [], people: [], acks: [] }; }
}

export function sampleState(today = todayLocal()): State {
  const at = now();
  const policies: Policy[] = [
    { id: 's-pol-1', name: 'SAMPLE Information Security Policy', version: '2.0', effective: addDays(today, -40), owner: 'Security', ackDueDays: 30, sample: true, source: 'sample', checkedAt: at },
    { id: 's-pol-0', name: 'SAMPLE Information Security Policy', version: '1.0', effective: addDays(today, -400), owner: 'Security', ackDueDays: 30, sample: true, source: 'sample', checkedAt: at },
    { id: 's-pol-2', name: 'SAMPLE Acceptable Use Policy', version: '1.2', effective: addDays(today, -5), owner: 'IT', ackDueDays: 14, sample: true, source: 'sample', checkedAt: at },
  ];
  const mk = (id: string, name: string, team: string, manager: string, status: Status): Person => ({ id, name, email: id + '@example.com', team, manager, status, sample: true, source: 'sample', checkedAt: at });
  const people = [mk('sample-asha', 'Sample Asha', 'Engineering', 'Sample Meera', 'active'), mk('sample-ben', 'Sample Ben', 'Engineering', 'Sample Meera', 'active'), mk('sample-cara', 'Sample Cara', 'Sales', 'Sample Dev', 'active'), mk('sample-dan', 'Sample Dan', 'Sales', 'Sample Dev', 'leaver'), mk('sample-erin', 'Sample Erin', 'Ops', 'Sample Farah', 'unknown')];
  const acks: Ack[] = [
    { id: 's-ack-1', personKey: 'sample-asha@example.com', policyName: 'SAMPLE Information Security Policy', version: '2.0', ackedAt: addDays(today, -20), sample: true, source: 'sample', checkedAt: at },
    { id: 's-ack-2', personKey: 'sample-ben@example.com', policyName: 'SAMPLE Information Security Policy', version: '1.0', ackedAt: addDays(today, -300), sample: true, source: 'sample', checkedAt: at },
    { id: 's-ack-3', personKey: 'sample-cara@example.com', policyName: 'SAMPLE Acceptable Use Policy', version: '1.2', ackedAt: null, sample: true, source: 'sample', checkedAt: at },
  ];
  return { policies, people, acks };
}
