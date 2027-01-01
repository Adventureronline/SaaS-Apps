// RunbookRehearsal core — rehearse disaster-recovery runbooks before the disaster.
// Deterministic, zero-call, local-first. Unknown is never pass/fail/0.

export type StepStatus = 'pending' | 'pass' | 'fail' | 'blocked' | 'skip';

export interface Step {
  id: string; title: string; owner: string;
  expectedMinutes: number | null;
  dependsOn: string[];
  verification: string; rollback: string;
}

export interface Runbook {
  id: string; title: string; service: string;
  rtoMinutes: number | null; cadenceDays: number | null;
  lastDrilledAt: string | null;
  steps: Step[]; sample?: boolean; source: string; checkedAt: string;
}

export interface StepResult { status: StepStatus; actualMinutes: number | null; notes: string }

export interface Drill {
  id: string; runbookId: string; startedAt: string; finishedAt: string | null;
  results: Record<string, StepResult>; sample?: boolean; source: string; checkedAt: string;
}

export interface State { runbooks: Runbook[]; drills: Drill[] }

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Parse "45", "45m", "1h30m", "2 hours" -> minutes, else null (unknown). */
export function parseDuration(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  const hm = s.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?)?$/);
  if (hm && (hm[1] || hm[2])) return Math.round((Number(hm[1] || 0) * 60 + Number(hm[2] || 0)) * 10) / 10;
  return /\d/.test(s) ? num(s) : null;
}

export function validDate(v: unknown): string | null {
  const s = String(v ?? '').trim().slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? s : null;
}

// ---------- safety ----------
const SECRET_RE = /\b(sk-[A-Za-z0-9_-]{8,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/g;
export const redactSecrets = (s: string) => String(s ?? '').replace(SECRET_RE, '[REDACTED]');
export const escapeMd = (s: string) => redactSecrets(String(s ?? '')).replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n+/g, ' ');
export function safeLink(url: string): string | null {
  try { const u = new URL(String(url).trim()); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; }
  catch { return null; }
}
const SECRET_KEYS = /^(api[_-]?key|apikey|password|passwd|secret|token|access[_-]?token|private[_-]?key|authorization)$/i;
export function stripSecrets<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripSecrets) as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (SECRET_KEYS.test(k)) continue;
      out[k] = stripSecrets(val);
    }
    return out as T;
  }
  return (typeof v === 'string' ? redactSecrets(v) : v) as T;
}

// ---------- sample ----------
export function sampleState(now = new Date()): State {
  const day = 86400000;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const steps: Step[] = [
    { id: 's1', title: 'Declare incident and page on-call', owner: 'Incident lead', expectedMinutes: 5, dependsOn: [], verification: 'Incident channel created, responders acked', rollback: 'Stand down announcement' },
    { id: 's2', title: 'Fail over database to standby region', owner: 'DBA', expectedMinutes: 30, dependsOn: ['s1'], verification: 'Writes succeed on standby, lag = 0', rollback: 'Fail back to primary' },
    { id: 's3', title: 'Repoint DNS / traffic to standby', owner: '', expectedMinutes: 15, dependsOn: ['s2'], verification: '', rollback: 'Restore previous DNS records' },
    { id: 's4', title: 'Smoke-test checkout and login', owner: 'QA', expectedMinutes: null, dependsOn: ['s3'], verification: 'Test order completes end to end', rollback: '' },
  ];
  const rb: Runbook = {
    id: 'sample-rb', title: 'SAMPLE — Primary region loss failover', service: 'checkout-api',
    rtoMinutes: 60, cadenceDays: 90, lastDrilledAt: iso(new Date(now.getTime() - 100 * day)),
    steps, sample: true, source: 'SAMPLE', checkedAt: iso(now),
  };
  const drill: Drill = {
    id: 'sample-drill', runbookId: rb.id, startedAt: iso(new Date(now.getTime() - 100 * day)),
    finishedAt: iso(new Date(now.getTime() - 100 * day)), sample: true, source: 'SAMPLE', checkedAt: iso(now),
    results: {
      s1: { status: 'pass', actualMinutes: 4, notes: '' },
      s2: { status: 'pass', actualMinutes: 41, notes: 'SAMPLE: slower than expected' },
      s3: { status: 'blocked', actualMinutes: null, notes: 'SAMPLE: DNS owner unreachable' },
      s4: { status: 'skip', actualMinutes: null, notes: '' },
    },
  };
  return { runbooks: [rb], drills: [drill] };
}

// ---------- import ----------
export interface ImportResult { runbooks: Runbook[]; skipped: number; format: string }

function mkRunbook(raw: Record<string, unknown>, source: string, now: Date): { rb: Runbook; skipped: number } {
  const rawSteps = (Array.isArray(raw.steps) ? raw.steps : []) as Record<string, unknown>[];
  let skipped = 0;
  const steps: Step[] = [];
  const seen = new Set<string>();
  for (const r of rawSteps) {
    const title = String(r.title ?? r.step ?? r.name ?? r.action ?? '').trim();
    if (!title || seen.has(norm(title))) { skipped++; continue; }
    seen.add(norm(title));
    const depsRaw = r.dependsOn ?? r.depends_on ?? r.depends ?? r.after ?? [];
    const depNames = Array.isArray(depsRaw) ? depsRaw.map(String) : String(depsRaw).split(/[;,]/).map(s => s.trim()).filter(Boolean);
    steps.push({
      id: String(r.id ?? '').trim() || uid(), title,
      owner: String(r.owner ?? r.assignee ?? r.responsible ?? '').trim(),
      expectedMinutes: parseDuration(r.expectedMinutes ?? r.expected_minutes ?? r.expected ?? r.duration ?? r.eta),
      dependsOn: depNames,
      verification: String(r.verification ?? r.verify ?? r.check ?? r.validation ?? '').trim(),
      rollback: String(r.rollback ?? r.undo ?? r.revert ?? '').trim(),
    });
  }
  const byTitle = new Map(steps.map(s => [norm(s.title), s.id]));
  for (const s of steps) s.dependsOn = s.dependsOn.map(d => byTitle.get(norm(d)) ?? d);
  return {
    skipped,
    rb: {
      id: String(raw.id ?? '').trim() || uid(),
      title: String(raw.title ?? raw.name ?? raw.runbook ?? 'Imported runbook').trim() || 'Imported runbook',
      service: String(raw.service ?? raw.system ?? '').trim(),
      rtoMinutes: parseDuration(raw.rtoMinutes ?? raw.rto_minutes ?? raw.rto),
      cadenceDays: num(raw.cadenceDays ?? raw.cadence_days ?? raw.cadence),
      lastDrilledAt: validDate(raw.lastDrilledAt ?? raw.last_drilled_at ?? raw.lastDrilled),
      steps, source, checkedAt: now.toISOString().slice(0, 10),
    },
  };
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(x => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(x => x.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => norm(h).replace(/\s+/g, '_'));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function parseMarkdown(text: string, now = new Date()): ImportResult {
  let title = 'Imported runbook';
  const rawSteps: Record<string, unknown>[] = [];
  let cur: Record<string, unknown> | null = null;
  let skipped = 0;
  const meta = /^\s*[-*]?\s*(owner|assignee|expected|duration|eta|verify|verification|check|rollback|undo|depends(?:\s*on)?|after|rto|service)\s*:\s*(.+)$/i;
  const rbMeta: Record<string, unknown> = {};
  for (const line of text.split(/\r?\n/)) {
    const h1 = line.match(/^#\s+(.+)/);
    const h2 = line.match(/^#{2,3}\s+(?:step\s*\d+\s*[:.\-]?\s*)?(.+)/i);
    const item = line.match(/^\s*(?:\d+[.)]|[-*])\s+(?:\[[ xX]\]\s*)?(.+)/);
    const m = line.match(meta);
    if (h1 && title === 'Imported runbook') { title = h1[1].trim(); continue; }
    if (m) {
      const k = m[1].toLowerCase(), v = m[2].trim();
      if (!cur && (k === 'rto' || k === 'service')) { rbMeta[k] = v; continue; }
      if (cur) {
        if (k === 'owner' || k === 'assignee') cur.owner = v;
        else if (['expected', 'duration', 'eta'].includes(k)) cur.expected = v;
        else if (['verify', 'verification', 'check'].includes(k)) cur.verification = v;
        else if (['rollback', 'undo'].includes(k)) cur.rollback = v;
        else if (k.startsWith('depends') || k === 'after') cur.depends = v;
        continue;
      }
    }
    if (h2) { cur = { title: h2[1].trim() }; rawSteps.push(cur); continue; }
    if (item && item[1].trim().length > 2) { cur = { title: item[1].trim() }; rawSteps.push(cur); continue; }
    if (line.trim() && !cur && !h1) skipped++;
  }
  const { rb, skipped: s2 } = mkRunbook({ title, steps: rawSteps, ...rbMeta }, 'markdown import', now);
  return { runbooks: rb.steps.length ? [rb] : [], skipped: skipped + s2, format: 'markdown' };
}

export function parseImport(text: string, now = new Date()): ImportResult {
  const t = text.trim();
  if (!t) return { runbooks: [], skipped: 0, format: 'empty' };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data: any = stripSecrets(JSON.parse(t));
      const list = Array.isArray(data) ? data : Array.isArray(data.runbooks) ? data.runbooks : [data];
      let skipped = 0;
      const runbooks = list.map((r: any) => { const x = mkRunbook(r, 'json import', now); skipped += x.skipped; return x.rb; })
        .filter((r: Runbook) => r.steps.length);
      return { runbooks, skipped, format: 'json' };
    } catch { return { runbooks: [], skipped: 1, format: 'json (invalid)' }; }
  }
  const firstLine = t.split(/\r?\n/)[0];
  if (firstLine.includes(',') && /(step|title|owner|expected|rollback)/i.test(firstLine)) {
    const rows = parseCsv(t);
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const r of rows) {
      const key = String(r.runbook ?? r.runbook_title ?? 'Imported runbook');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    let skipped = 0;
    const runbooks = [...groups.entries()].map(([title, steps]) => {
      const x = mkRunbook({ title, steps, rto: steps[0]?.rto, service: steps[0]?.service }, 'csv import', now);
      skipped += x.skipped; return x.rb;
    }).filter(r => r.steps.length);
    return { runbooks, skipped, format: 'csv' };
  }
  return parseMarkdown(t, now);
}

export function mergeImport(state: State, imported: Runbook[]): State {
  const real = state.runbooks.filter(r => !r.sample);
  const drills = state.drills.filter(d => !d.sample);
  const byTitle = new Map(real.map(r => [norm(r.title), r]));
  for (const rb of imported) {
    const ex = byTitle.get(norm(rb.title));
    if (ex) { ex.steps = rb.steps; ex.rtoMinutes = rb.rtoMinutes ?? ex.rtoMinutes; ex.service = rb.service || ex.service; ex.source = rb.source; ex.checkedAt = rb.checkedAt; }
    else { real.push(rb); byTitle.set(norm(rb.title), rb); }
  }
  return { runbooks: real, drills };
}

export const purgeSample = (state: State): State => ({
  runbooks: state.runbooks.filter(r => !r.sample),
  drills: state.drills.filter(d => !d.sample),
});

// ---------- dependencies ----------
export interface DepReport { missing: { step: string; dep: string }[]; selfDeps: string[]; cycles: string[][]; order: string[] | null }
export function validateDeps(rb: Runbook): DepReport {
  const ids = new Set(rb.steps.map(s => s.id));
  const byId = new Map(rb.steps.map(s => [s.id, s]));
  const missing: DepReport['missing'] = [];
  const selfDeps: string[] = [];
  for (const s of rb.steps) for (const d of s.dependsOn) {
    if (d === s.id) selfDeps.push(s.title);
    else if (!ids.has(d)) missing.push({ step: s.title, dep: d });
  }
  const cycles: string[][] = [];
  const mark = new Map<string, number>();
  const stack: string[] = [];
  const order: string[] = [];
  const visit = (id: string) => {
    mark.set(id, 1); stack.push(id);
    for (const d of byId.get(id)?.dependsOn ?? []) {
      if (!ids.has(d) || d === id) continue;
      if (mark.get(d) === 1) cycles.push([...stack.slice(stack.indexOf(d)), d].map(x => byId.get(x)?.title ?? x));
      else if (!mark.get(d)) visit(d);
    }
    stack.pop(); mark.set(id, 2); order.push(id);
  };
  for (const s of rb.steps) if (!mark.get(s.id)) visit(s.id);
  return { missing, selfDeps, cycles, order: cycles.length || selfDeps.length ? null : order };
}

// ---------- gaps ----------
export interface GapReport {
  total: number; noOwner: string[]; noVerification: string[]; noRollback: string[]; noExpected: string[];
  expectedTotal: number | null; readiness: number | null; deductions: string[];
}
export function gaps(rb: Runbook): GapReport {
  const noOwner = rb.steps.filter(s => !s.owner.trim()).map(s => s.title);
  const noVerification = rb.steps.filter(s => !s.verification.trim()).map(s => s.title);
  const noRollback = rb.steps.filter(s => !s.rollback.trim()).map(s => s.title);
  const noExpected = rb.steps.filter(s => s.expectedMinutes === null).map(s => s.title);
  const expectedTotal = rb.steps.length && !noExpected.length ? rb.steps.reduce((a, s) => a + (s.expectedMinutes ?? 0), 0) : null;
  if (!rb.steps.length) return { total: 0, noOwner, noVerification, noRollback, noExpected, expectedTotal, readiness: null, deductions: ['No steps — readiness unknown'] };
  const dep = validateDeps(rb);
  const deductions: string[] = [];
  let score = 100;
  const per = (n: number, w: number, label: string) => { if (n) { const d = Math.round((n / rb.steps.length) * w); score -= d; deductions.push(`−${d} ${label} (${n}/${rb.steps.length})`); } };
  per(noOwner.length, 25, 'steps without owner');
  per(noVerification.length, 30, 'steps without verification check');
  per(noRollback.length, 25, 'steps without rollback');
  per(noExpected.length, 10, 'steps without expected duration');
  if (dep.missing.length) { score -= 10; deductions.push(`−10 missing dependencies (${dep.missing.length})`); }
  if (dep.cycles.length || dep.selfDeps.length) { score -= 20; deductions.push('−20 dependency cycle/self-dependency'); }
  if (rb.rtoMinutes === null) { score -= 5; deductions.push('−5 no RTO target set'); }
  return { total: rb.steps.length, noOwner, noVerification, noRollback, noExpected, expectedTotal, readiness: Math.max(0, score), deductions };
}

// ---------- drill scoring ----------
export interface DrillScore {
  pass: number; fail: number; blocked: number; skip: number; pending: number;
  passRate: number | null; actualTotal: number | null; actualUnknown: number;
  expectedTotal: number | null; rto: 'met' | 'exceeded' | 'unknown'; verdict: string;
}
export function drillScore(rb: Runbook, drill: Drill): DrillScore {
  const counts = { pass: 0, fail: 0, blocked: 0, skip: 0, pending: 0 };
  let actual = 0, actualUnknown = 0;
  for (const s of rb.steps) {
    const r = drill.results[s.id];
    const st = r?.status ?? 'pending';
    counts[st]++;
    if (st === 'pass' || st === 'fail') {
      if (r?.actualMinutes === null || r?.actualMinutes === undefined) actualUnknown++;
      else actual += r.actualMinutes;
    }
  }
  const decided = counts.pass + counts.fail + counts.blocked;
  const passRate = decided ? Math.round((counts.pass / decided) * 100) : null;
  const complete = counts.pending === 0 && counts.blocked === 0;
  const actualTotal = decided && !actualUnknown && !counts.pending && !counts.blocked ? actual : null;
  const rto: DrillScore['rto'] = rb.rtoMinutes === null || actualTotal === null || !complete ? 'unknown'
    : actualTotal <= rb.rtoMinutes ? 'met' : 'exceeded';
  const verdict = !decided ? 'Not drilled yet — result unknown'
    : counts.fail || counts.blocked ? 'Gaps found — fix and re-drill'
    : counts.pending ? 'Drill incomplete'
    : rto === 'exceeded' ? 'All steps passed but RTO exceeded'
    : rto === 'met' ? 'Drill passed within RTO' : 'Steps passed — RTO unknown';
  return { ...counts, passRate, actualTotal, actualUnknown, expectedTotal: gaps(rb).expectedTotal, rto, verdict };
}

const rank: Record<StepStatus, number> = { fail: 0, blocked: 1, pending: 1, skip: 2, pass: 3 };
export function compareDrills(rb: Runbook, a: Drill, b: Drill) {
  const improved: string[] = [], regressed: string[] = [], same: string[] = [];
  for (const s of rb.steps) {
    const ra = rank[a.results[s.id]?.status ?? 'pending'];
    const rbb = rank[b.results[s.id]?.status ?? 'pending'];
    if (rbb > ra) improved.push(s.title); else if (rbb < ra) regressed.push(s.title); else same.push(s.title);
  }
  const ta = drillScore(rb, a).actualTotal, tb = drillScore(rb, b).actualTotal;
  return { improved, regressed, same, durationDelta: ta !== null && tb !== null ? tb - ta : null };
}

// ---------- schedule ----------
export interface Schedule { lastDrilled: string | null; due: string | null; status: 'overdue' | 'due-soon' | 'ok' | 'never-drilled' | 'unknown'; overdueDays: number | null }
export function schedule(rb: Runbook, drills: Drill[], now = new Date()): Schedule {
  const mine = drills.filter(d => d.runbookId === rb.id && !d.sample && d.finishedAt).map(d => d.finishedAt!).sort();
  const last = mine.length ? mine[mine.length - 1] : rb.lastDrilledAt;
  if (!last) return { lastDrilled: null, due: null, status: 'never-drilled', overdueDays: null };
  if (!rb.cadenceDays) return { lastDrilled: last, due: null, status: 'unknown', overdueDays: null };
  const dueMs = new Date(last + 'T00:00:00Z').getTime() + rb.cadenceDays * 86400000;
  const diffDays = Math.floor((now.getTime() - dueMs) / 86400000);
  return {
    lastDrilled: last, due: new Date(dueMs).toISOString().slice(0, 10),
    status: diffDays > 0 ? 'overdue' : diffDays >= -14 ? 'due-soon' : 'ok',
    overdueDays: diffDays > 0 ? diffDays : 0,
  };
}

// ---------- backup / export ----------
export function exportBackup(state: State): string {
  return JSON.stringify({ format: 'runbookrehearsal-backup', version: 1, exportedAt: new Date().toISOString(), sample: state.runbooks.some(r => r.sample), ...stripSecrets(state) }, null, 2);
}
export function importBackup(text: string): State {
  const data: any = stripSecrets(JSON.parse(text));
  if (!data || !Array.isArray(data.runbooks)) throw new Error('Not a RunbookRehearsal backup');
  const runbooks: Runbook[] = data.runbooks.map((r: any) => ({
    id: String(r.id || uid()), title: String(r.title || 'Runbook'), service: String(r.service || ''),
    rtoMinutes: num(r.rtoMinutes), cadenceDays: num(r.cadenceDays), lastDrilledAt: validDate(r.lastDrilledAt),
    sample: !!r.sample, source: String(r.source || 'backup restore'), checkedAt: String(r.checkedAt || new Date().toISOString().slice(0, 10)),
    steps: (Array.isArray(r.steps) ? r.steps : []).filter((s: any) => s && s.title).map((s: any) => ({
      id: String(s.id || uid()), title: String(s.title), owner: String(s.owner || ''),
      expectedMinutes: num(s.expectedMinutes), dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String) : [],
      verification: String(s.verification || ''), rollback: String(s.rollback || ''),
    })),
  }));
  const drills: Drill[] = (Array.isArray(data.drills) ? data.drills : []).map((d: any) => ({
    id: String(d.id || uid()), runbookId: String(d.runbookId || ''), startedAt: String(d.startedAt || ''),
    finishedAt: d.finishedAt ? String(d.finishedAt) : null, sample: !!d.sample,
    source: String(d.source || 'backup restore'), checkedAt: String(d.checkedAt || ''),
    results: Object.fromEntries(Object.entries(d.results || {}).map(([k, v]: [string, any]) => [k, {
      status: (['pass', 'fail', 'blocked', 'skip', 'pending'].includes(v?.status) ? v.status : 'pending') as StepStatus,
      actualMinutes: num(v?.actualMinutes), notes: String(v?.notes || ''),
    }])),
  }));
  return { runbooks, drills };
}

export function exportDrillReport(rb: Runbook, drill: Drill): string {
  const sc = drillScore(rb, drill);
  const g = gaps(rb);
  const dep = validateDeps(rb);
  return [
    `# Drill report — ${escapeMd(rb.title)}${rb.sample || drill.sample ? ' (SAMPLE)' : ''}`, '',
    `- Service: ${escapeMd(rb.service || 'unknown')}`,
    `- Source: ${escapeMd(rb.source)} · checked ${escapeMd(rb.checkedAt)}`,
    `- Drill started: ${escapeMd(drill.startedAt)} · finished: ${escapeMd(drill.finishedAt ?? 'not finished')}`,
    `- Verdict: ${sc.verdict}`,
    `- Pass ${sc.pass} · Fail ${sc.fail} · Blocked ${sc.blocked} · Skip ${sc.skip} · Pending ${sc.pending}`,
    `- Pass rate: ${sc.passRate === null ? 'unknown' : sc.passRate + '%'}`,
    `- Actual total: ${sc.actualTotal === null ? 'unknown' : sc.actualTotal + ' min'} · Expected: ${sc.expectedTotal === null ? 'unknown' : sc.expectedTotal + ' min'} · RTO: ${rb.rtoMinutes === null ? 'unknown' : rb.rtoMinutes + ' min'} (${sc.rto})`,
    `- Readiness: ${g.readiness === null ? 'unknown' : g.readiness + '/100'}${g.deductions.length ? ' — ' + g.deductions.join('; ') : ''}`,
    ...(dep.missing.length ? [`- Missing dependencies: ${dep.missing.map(m => `${escapeMd(m.step)} → ${escapeMd(m.dep)}`).join(', ')}`] : []),
    ...(dep.cycles.length ? [`- Dependency cycles: ${dep.cycles.map(c => c.map(escapeMd).join(' → ')).join('; ')}`] : []),
    '', '| Step | Owner | Expected | Actual | Result | Notes |', '|---|---|---|---|---|---|',
    ...rb.steps.map(s => {
      const r = drill.results[s.id];
      return `| ${escapeMd(s.title)} | ${escapeMd(s.owner || '—')} | ${s.expectedMinutes ?? 'unknown'} | ${r?.actualMinutes ?? 'unknown'} | ${r?.status ?? 'pending'} | ${escapeMd(r?.notes ?? '')} |`;
    }),
    '', '_Generated by RunbookRehearsal. Rehearsal only — no production system was touched._',
  ].join('\n');
}
