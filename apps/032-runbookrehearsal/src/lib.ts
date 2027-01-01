// RunbookRehearsal core — rehearse disaster-recovery runbooks before the disaster.
// Deterministic, zero-call, local-first. Unknown is never pass/fail/0.
// v0.2.0: verdict integrity (skip never reads as pass), critical-path RTO/RPO,
// wall-clock timing, drill snapshots, stable re-import identity, action items.

export type StepStatus = 'pending' | 'pass' | 'fail' | 'blocked' | 'skip';
export const STATUSES: StepStatus[] = ['pending', 'pass', 'fail', 'blocked', 'skip'];

export interface Step {
  id: string; title: string; owner: string;
  expectedMinutes: number | null;
  dependsOn: string[];
  verification: string; rollback: string;
  body?: string; // preserved instructions / commands from import
}

export interface Runbook {
  id: string; title: string; service: string;
  rtoMinutes: number | null; rpoMinutes: number | null; cadenceDays: number | null;
  lastDrilledAt: string | null;
  steps: Step[]; sample?: boolean; source: string; checkedAt: string;
  sourceUrl?: string; fetchedAt?: string; contentHash?: string; version?: string;
}

export interface StepResult {
  status: StepStatus; actualMinutes: number | null; notes: string;
  evidenceNote?: string; evidenceUrl?: string; evidenceAt?: string;
}

export interface DrillSnapshot {
  title: string; service: string; rtoMinutes: number | null; rpoMinutes: number | null;
  steps: Step[]; hash: string; version: string;
}

export interface Drill {
  id: string; runbookId: string; startedAt: string; finishedAt: string | null;
  results: Record<string, StepResult>; sample?: boolean; source: string; checkedAt: string;
  wallClockMinutes?: number | null; rpoActualMinutes?: number | null;
  snapshot?: DrillSnapshot;
}

export interface ActionItem {
  id: string; runbookId: string; stepId: string; stepTitle: string;
  kind: 'gap-owner' | 'gap-verification' | 'gap-rollback' | 'gap-expected' | 'fail' | 'blocked';
  owner: string; createdAt: string; dueAt: string; status: 'open' | 'closed';
  closedAt?: string; source: string;
}

export interface State { runbooks: Runbook[]; drills: Drill[]; actions?: ActionItem[] }

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Strict number: unknown/blank/TBD/garbage -> null, NEVER 0. */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const PLACEHOLDERS = new Set(['', 'tbd', 'none', 'n/a', 'na', 'unknown', '-', '--', '?', 'todo', 'to do', 'pending', 'unassigned', 'nobody', 'someone', 'team', 'x', '.']);
export const isPlaceholder = (v: unknown) => PLACEHOLDERS.has(norm(v).replace(/[.:]$/, ''));

/** Parse durations -> minutes. "45", "45m", "1h30m", "1h30", "2 hours",
 *  "30 seconds", "1d", "01:30" (HH:MM), "01:30:00", ISO "PT1H30M"/"P1D". Else null. */
export function parseDuration(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || isPlaceholder(s)) return null;
  const iso = s.match(/^p(?:(\d+(?:\.\d+)?)d)?(?:t(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?)?$/);
  if (iso && (iso[1] || iso[2] || iso[3] || iso[4]))
    return round1(Number(iso[1] || 0) * 1440 + Number(iso[2] || 0) * 60 + Number(iso[3] || 0) + Number(iso[4] || 0) / 60);
  const colon = s.match(/^(\d+):([0-5]\d)(?::([0-5]\d))?$/);
  if (colon) return round1(Number(colon[1]) * 60 + Number(colon[2]) + Number(colon[3] || 0) / 60);
  const unit = s.match(/^(?:(\d+(?:\.\d+)?)\s*d(?:ays?)?)?\s*(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?)?$/);
  if (unit && (unit[1] || unit[2] || unit[3] || unit[4]))
    return round1(Number(unit[1] || 0) * 1440 + Number(unit[2] || 0) * 60 + Number(unit[3] || 0) + Number(unit[4] || 0) / 60);
  const hBare = s.match(/^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(\d+(?:\.\d+)?)$/); // 1h30
  if (hBare) return round1(Number(hBare[1]) * 60 + Number(hBare[2]));
  return num(s);
}
export const round1 = (n: number) => Math.round(n * 10) / 10;
/** JS Math.round (half up) — server mirrors this exactly. */
export const jsRound = (n: number) => Math.round(n);

export function validDate(v: unknown): string | null {
  const s = String(v ?? '').trim().slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? s : null;
}
export const localDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + days));
}
export function diffDays(a: string, b: string): number { // b - a, calendar days, local
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((new Date(pb[0], pb[1] - 1, pb[2]).getTime() - new Date(pa[0], pa[1] - 1, pa[2]).getTime()) / 86400000);
}

// ---------- safety ----------
const SECRET_RE = /\b(sk-[A-Za-z0-9_-]{8,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/g;
export const redactSecrets = (s: unknown) => String(s ?? '').replace(SECRET_RE, '[REDACTED]');
export const escapeMd = (s: unknown) => redactSecrets(s).replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n+/g, ' ');
export function safeLink(url: unknown): string | null {
  try { const u = new URL(String(url ?? '').trim()); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; }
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
const clean = (v: unknown) => redactSecrets(String(v ?? '').trim());

export function contentHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
export const runbookHash = (rb: Runbook) =>
  contentHash(JSON.stringify([rb.title, rb.service, rb.rtoMinutes, rb.rpoMinutes,
    rb.steps.map(s => [s.title, s.owner, s.expectedMinutes, s.dependsOn, s.verification, s.rollback, s.body ?? ''])]));

// ---------- sample ----------
export function sampleState(now = new Date()): State {
  const iso = (offsetDays: number) => addDays(localDateStr(now), offsetDays);
  const steps: Step[] = [
    { id: 's1', title: 'Declare incident and page on-call', owner: 'Incident lead', expectedMinutes: 5, dependsOn: [], verification: 'Incident channel created, responders acked', rollback: 'Stand down announcement', body: 'Page primary + secondary on-call.' },
    { id: 's2', title: 'Fail over database to standby region', owner: 'DBA', expectedMinutes: 30, dependsOn: ['s1'], verification: 'Writes succeed on standby, lag = 0', rollback: 'Fail back to primary' },
    { id: 's3', title: 'Repoint DNS / traffic to standby', owner: '', expectedMinutes: 15, dependsOn: ['s2'], verification: '', rollback: 'Restore previous DNS records' },
    { id: 's4', title: 'Smoke-test checkout and login', owner: 'QA', expectedMinutes: null, dependsOn: ['s3'], verification: 'Test order completes end to end', rollback: '' },
  ];
  const rb: Runbook = {
    id: 'sample-rb', title: 'SAMPLE — Primary region loss failover', service: 'checkout-api',
    rtoMinutes: 60, rpoMinutes: 15, cadenceDays: 90, lastDrilledAt: iso(-100),
    steps, sample: true, source: 'SAMPLE', checkedAt: iso(0),
  };
  const drill: Drill = {
    id: 'sample-drill', runbookId: rb.id, startedAt: iso(-100), finishedAt: iso(-100),
    sample: true, source: 'SAMPLE', checkedAt: iso(0), wallClockMinutes: 52, rpoActualMinutes: null,
    snapshot: makeSnapshot(rb),
    results: {
      s1: { status: 'pass', actualMinutes: 4, notes: '' },
      s2: { status: 'pass', actualMinutes: 41, notes: 'SAMPLE: slower than expected' },
      s3: { status: 'blocked', actualMinutes: null, notes: 'SAMPLE: DNS owner unreachable' },
      s4: { status: 'skip', actualMinutes: null, notes: '' },
    },
  };
  return { runbooks: [rb], drills: [drill], actions: [] };
}

export function makeSnapshot(rb: Runbook): DrillSnapshot {
  const hash = runbookHash(rb);
  return {
    title: rb.title, service: rb.service, rtoMinutes: rb.rtoMinutes, rpoMinutes: rb.rpoMinutes ?? null,
    steps: rb.steps.map(s => ({ ...s, dependsOn: [...s.dependsOn] })),
    hash, version: rb.version || hash.slice(0, 8),
  };
}

// ---------- import ----------
export interface ImportResult { runbooks: Runbook[]; skipped: number; skipReasons: string[]; format: string }

function mkRunbook(raw: Record<string, unknown>, source: string, now: Date): { rb: Runbook; skipped: number; skipReasons: string[] } {
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
  let skipped = 0; const skipReasons: string[] = [];
  const skip = (why: string) => { skipped++; if (skipReasons.length < 20) skipReasons.push(why); };
  const steps: Step[] = [];
  const seen = new Set<string>();
  rawSteps.forEach((entry, idx) => {
    if (entry === null || entry === undefined) { skip(`step ${idx + 1}: empty/null`); return; }
    const r: Record<string, unknown> = typeof entry === 'string' ? { title: entry }
      : typeof entry === 'object' ? entry as Record<string, unknown> : {};
    const title = clean(r.title ?? r.step ?? r.name ?? r.action ?? '').replace(/\*\*/g, '');
    if (!title) { skip(`step ${idx + 1}: no title`); return; }
    if (seen.has(norm(title))) { skip(`step ${idx + 1}: duplicate "${title}"`); return; }
    seen.add(norm(title));
    const depsRaw = r.dependsOn ?? r.depends_on ?? r.depends ?? r.after ?? [];
    const depNames = Array.isArray(depsRaw) ? depsRaw.map(String)
      : String(depsRaw).split(/[;,]/).map(s => s.trim()).filter(Boolean);
    steps.push({
      id: String(r.id ?? '').trim() || uid(), title,
      owner: clean(r.owner ?? r.assignee ?? r.responsible ?? ''),
      expectedMinutes: parseDuration(r.expectedMinutes ?? r.expected_minutes ?? r.duration_minutes ?? r.expected ?? r.duration ?? r.eta),
      dependsOn: depNames,
      verification: clean(r.verification ?? r.verify ?? r.check ?? r.validation ?? r.success_criteria ?? r.successCriteria ?? ''),
      rollback: clean(r.rollback ?? r.undo ?? r.revert ?? ''),
      body: clean(r.body ?? r.instructions ?? r.details ?? r.command ?? r.commands ?? '') || undefined,
    });
  });
  const byTitle = new Map(steps.map(s => [norm(s.title), s.id]));
  for (const s of steps) s.dependsOn = s.dependsOn.map(d => {
    const ref = norm(d).match(/^(?:step\s*)?#?(\d+)$/); // "Step 1", "#1", "1"
    if (ref && steps[Number(ref[1]) - 1]) return steps[Number(ref[1]) - 1].id;
    return byTitle.get(norm(d)) ?? d;
  });
  return {
    skipped, skipReasons,
    rb: {
      id: String(raw.id ?? '').trim() || uid(),
      title: clean(raw.title ?? raw.name ?? raw.runbook ?? 'Imported runbook') || 'Imported runbook',
      service: clean(raw.service ?? raw.system ?? ''),
      rtoMinutes: parseDuration(raw.rtoMinutes ?? raw.rto_minutes ?? raw.rto ?? raw.recovery_time_objective ?? raw.recoveryTimeObjective),
      rpoMinutes: parseDuration(raw.rpoMinutes ?? raw.rpo_minutes ?? raw.rpo ?? raw.recovery_point_objective ?? raw.recoveryPointObjective),
      cadenceDays: num(raw.cadenceDays ?? raw.cadence_days ?? raw.cadence),
      lastDrilledAt: validDate(raw.lastDrilledAt ?? raw.last_drilled_at ?? raw.lastDrilled),
      steps, source, checkedAt: localDateStr(now),
      version: clean(raw.version ?? '') || undefined,
    },
  };
}

export function detectDelimiter(headerLine: string): string {
  const counts = [',', ';', '\t'].map(d => [d, headerLine.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

export function parseCsv(text: string, delim?: string): Record<string, string>[] {
  const delimiter = delim ?? detectDelimiter(text.split(/\r?\n/)[0] ?? '');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (c === delimiter) { row.push(cell); cell = ''; }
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
  const head = rows[0].map(h => norm(h).replace(/[\s-]+/g, '_'));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, redactSecrets((r[i] ?? '').trim())])));
}

const META_KEYS = 'owner|assignee|expected|duration|eta|verify|verification|check|success criteria|rollback|undo|depends(?:\\s*on)?|after|rto|rpo|service|cadence|recovery time objective|recovery point objective';
export function parseMarkdown(text: string, now = new Date()): ImportResult {
  let title = 'Imported runbook';
  const rawSteps: Record<string, unknown>[] = [];
  let cur: Record<string, unknown> | null = null;
  let curFromHeading = false;
  let skipped = 0; const skipReasons: string[] = [];
  const rbMeta: Record<string, unknown> = {};
  const lines = text.split(/\r?\n/);
  let i = 0;
  // YAML frontmatter
  if (lines[0]?.trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---') {
      const m = lines[i].match(/^([\w\s-]+):\s*(.+)$/);
      if (m) {
        const k = norm(m[1]).replace(/[\s-]+/g, '_'), v = m[2].trim().replace(/^["']|["']$/g, '');
        if (k === 'title' || k === 'name') title = v;
        else rbMeta[k] = v;
      }
      i++;
    }
    i++; // closing ---
  }
  const metaRe = new RegExp(`^\\s*[-*]?\\s*\\*{0,2}(${META_KEYS})\\*{0,2}\\s*:\\s*\\*{0,2}\\s*(.+?)\\s*\\*{0,2}$`, 'i');
  let inFence = false;
  const bodyOf = () => (cur!.body as string[] | undefined) ?? (cur!.body = [] as unknown as string[]) as unknown as string[];
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; if (cur) bodyOf().push(line.trim()); continue; }
    if (inFence) { if (cur) bodyOf().push(redactSecrets(line)); continue; } // commands preserved, headings inside ignored
    // Markdown table: header row naming step columns, then data rows
    if (/^\s*\|.*\|\s*$/.test(line) && /(step|title|owner|expected|rollback|verify)/i.test(line)) {
      const head = line.split('|').slice(1, -1).map(h => norm(h).replace(/[\s-]+/g, '_'));
      i++;
      if (i < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i])) i++; // separator
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
        const cells = lines[i].split('|').slice(1, -1).map(c => redactSecrets(c.trim()));
        const rec: Record<string, unknown> = {};
        head.forEach((h, j) => { rec[h] = cells[j] ?? ''; });
        rawSteps.push(rec);
      }
      i--; cur = null; continue;
    }
    const h1 = line.match(/^#\s+(.+)/);
    const h2 = line.match(/^#{2,3}\s+(?:step\s*\d+\s*[:.\-]?\s*)?(.+)/i);
    const item = line.match(/^(\s*)(?:\d+[.)]|[-*])\s+(?:\[[ xX]\]\s*)?(.+)/);
    const m = line.match(metaRe);
    const stripMd = (s: string) => redactSecrets(s.replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim());
    if (h1 && title === 'Imported runbook') { title = stripMd(h1[1]); continue; }
    if (m && !(item && !cur)) {
      const k = norm(m[1]), v = stripMd(m[2]);
      if (!cur && ['rto', 'rpo', 'service', 'cadence', 'recovery time objective', 'recovery point objective'].includes(k)) { rbMeta[k.replace(/\s+/g, '_')] = v; continue; }
      if (cur) {
        if (k === 'owner' || k === 'assignee') cur.owner = v;
        else if (['expected', 'duration', 'eta'].includes(k)) cur.expected = v;
        else if (['verify', 'verification', 'check', 'success criteria'].includes(k)) cur.verification = v;
        else if (['rollback', 'undo'].includes(k)) cur.rollback = v;
        else if (k.startsWith('depends') || k === 'after') cur.depends = v;
        else if (k === 'rto' || k === 'recovery time objective') rbMeta.rto = v;
        else if (k === 'rpo' || k === 'recovery point objective') rbMeta.rpo = v;
        continue;
      }
    }
    if (h2) { cur = { title: stripMd(h2[1]) }; curFromHeading = true; rawSteps.push(cur); continue; }
    if (item && item[2].trim().length > 2) {
      if (cur && curFromHeading) { bodyOf().push(stripMd(item[2])); continue; } // sub-bullets = step body
      cur = { title: stripMd(item[2]) }; curFromHeading = false; rawSteps.push(cur); continue;
    }
    if (line.trim()) {
      if (cur) bodyOf().push(stripMd(line)); // step body / instructions preserved
      else if (!h1) { skipped++; if (skipReasons.length < 20) skipReasons.push(`line outside any step: "${line.trim().slice(0, 60)}"`); }
    }
  }
  for (const s of rawSteps) if (Array.isArray(s.body)) s.body = (s.body as string[]).join('\n');
  const { rb, skipped: s2, skipReasons: r2 } = mkRunbook({ title, steps: rawSteps, ...rbMeta }, 'markdown import', now);
  rb.contentHash = contentHash(text);
  return { runbooks: rb.steps.length ? [rb] : [], skipped: skipped + s2, skipReasons: [...skipReasons, ...r2], format: 'markdown' };
}

export function parseImport(text: string, now = new Date()): ImportResult {
  const t = text.trim();
  if (!t) return { runbooks: [], skipped: 0, skipReasons: [], format: 'empty' };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data: any = stripSecrets(JSON.parse(t));
      const list = Array.isArray(data) ? data : Array.isArray(data?.runbooks) ? data.runbooks : [data];
      let skipped = 0; const skipReasons: string[] = [];
      const runbooks: Runbook[] = [];
      for (const r of list) {
        if (!r || typeof r !== 'object') { skipped++; skipReasons.push('runbook entry is not an object'); continue; }
        const x = mkRunbook(r, 'json import', now); skipped += x.skipped; skipReasons.push(...x.skipReasons);
        if (x.rb.steps.length) runbooks.push(x.rb); else { skipped++; skipReasons.push(`"${x.rb.title}": no usable steps`); }
      }
      return { runbooks, skipped, skipReasons, format: 'json' };
    } catch { return { runbooks: [], skipped: 1, skipReasons: ['invalid JSON'], format: 'json (invalid)' }; }
  }
  const firstLine = t.split(/\r?\n/)[0];
  const delim = detectDelimiter(firstLine);
  if (firstLine.includes(delim) && /(step|title|owner|expected|rollback)/i.test(firstLine)) {
    const rows = parseCsv(t, delim);
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const r of rows) {
      const key = String(r.runbook ?? r.runbook_title ?? 'Imported runbook');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    let skipped = 0; const skipReasons: string[] = [];
    const runbooks: Runbook[] = [];
    for (const [title, steps] of groups) {
      const x = mkRunbook({ title, steps, rto: steps[0]?.rto, rpo: steps[0]?.rpo, service: steps[0]?.service }, delim === '\t' ? 'tsv import' : 'csv import', now);
      skipped += x.skipped; skipReasons.push(...x.skipReasons);
      if (x.rb.steps.length) runbooks.push(x.rb);
    }
    return { runbooks, skipped, skipReasons, format: delim === '\t' ? 'tsv' : 'csv' };
  }
  return parseMarkdown(t, now);
}

/** Re-import: stable step identity (match by title, then by position) so drill
 *  history and action items keep pointing at the same steps. */
export function mergeImport(state: State, imported: Runbook[]): State {
  const real = state.runbooks.filter(r => !r.sample).map(r => ({ ...r, steps: r.steps.map(s => ({ ...s })) }));
  const drills = state.drills.filter(d => !d.sample);
  const actions = (state.actions ?? []).filter(a => real.some(r => r.id === a.runbookId));
  const byTitle = new Map(real.map(r => [norm(r.title), r]));
  for (const rb of imported) {
    const ex = byTitle.get(norm(rb.title));
    if (!ex) { real.push(rb); byTitle.set(norm(rb.title), rb); continue; }
    const idMap = new Map<string, string>();
    const used = new Set<string>();
    const steps = rb.steps.map((s, idx) => {
      const byT = ex.steps.find(o => norm(o.title) === norm(s.title) && !used.has(o.id));
      const byPos = !byT && ex.steps[idx] && !used.has(ex.steps[idx].id) ? ex.steps[idx] : undefined;
      const keep = byT ?? byPos;
      const id = keep ? keep.id : s.id;
      if (keep) used.add(keep.id);
      idMap.set(s.id, id);
      return { ...s, id, body: s.body || keep?.body };
    });
    for (const s of steps) s.dependsOn = s.dependsOn.map(d => idMap.get(d) ?? d);
    ex.steps = steps;
    ex.rtoMinutes = rb.rtoMinutes ?? ex.rtoMinutes;
    ex.rpoMinutes = rb.rpoMinutes ?? ex.rpoMinutes;
    ex.cadenceDays = rb.cadenceDays ?? ex.cadenceDays;
    ex.service = rb.service || ex.service;
    ex.source = rb.source; ex.checkedAt = rb.checkedAt;
    ex.sourceUrl = rb.sourceUrl ?? ex.sourceUrl; ex.fetchedAt = rb.fetchedAt ?? ex.fetchedAt;
    ex.contentHash = rb.contentHash ?? ex.contentHash; ex.version = rb.version ?? ex.version;
    // lastDrilledAt + drills untouched: history preserved
  }
  return { runbooks: real, drills, actions };
}

export const purgeSample = (state: State): State => ({
  runbooks: state.runbooks.filter(r => !r.sample),
  drills: state.drills.filter(d => !d.sample),
  actions: state.actions ?? [],
});

// ---------- dependencies / critical path ----------
export interface DepReport { missing: { step: string; dep: string }[]; selfDeps: string[]; cycles: string[][]; order: string[] | null }
export function validateDeps(rb: Runbook): DepReport {
  const steps = rb?.steps ?? [];
  const ids = new Set(steps.map(s => s.id));
  const byId = new Map(steps.map(s => [s.id, s]));
  const missing: DepReport['missing'] = [];
  const selfDeps: string[] = [];
  for (const s of steps) for (const d of s.dependsOn ?? []) {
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
  for (const s of steps) if (!mark.get(s.id)) visit(s.id);
  const broken = cycles.length > 0 || selfDeps.length > 0 || missing.length > 0;
  return { missing, selfDeps, cycles, order: broken ? null : order };
}

export interface CriticalPath { minutes: number | null; path: string[] }
/** Longest dependency chain. Unknown if any step time unknown or deps broken —
 *  parallel branches do not add up, sequential chains do. */
export function criticalPath(steps: Step[], minutesOf: (s: Step) => number | null): CriticalPath {
  if (!steps.length) return { minutes: null, path: [] };
  if (steps.some(s => minutesOf(s) === null)) return { minutes: null, path: [] };
  const fake = { steps } as Runbook;
  if (validateDeps(fake).order === null) return { minutes: null, path: [] };
  const byId = new Map(steps.map(s => [s.id, s]));
  const memo = new Map<string, { total: number; path: string[] }>();
  const solve = (id: string): { total: number; path: string[] } => {
    if (memo.has(id)) return memo.get(id)!;
    const s = byId.get(id)!;
    let best = { total: 0, path: [] as string[] };
    for (const d of s.dependsOn) { const r = solve(d); if (r.total > best.total) best = r; }
    const out = { total: best.total + (minutesOf(s) ?? 0), path: [...best.path, s.title] };
    memo.set(id, out);
    return out;
  };
  let best = { total: 0, path: [] as string[] };
  for (const s of steps) { const r = solve(s.id); if (r.total > best.total) best = r; }
  return { minutes: round1(best.total), path: best.path };
}

// ---------- gaps ----------
export interface GapReport {
  total: number; noOwner: string[]; noVerification: string[]; noRollback: string[]; noExpected: string[];
  expectedTotal: number | null; expectedCritical: number | null; criticalPath: string[];
  rtoFeasible: boolean | null; readiness: number | null; deductions: string[];
}
export function gaps(rb: Runbook): GapReport {
  const steps = rb?.steps ?? [];
  const noOwner = steps.filter(s => isPlaceholder(s.owner)).map(s => s.title);
  const noVerification = steps.filter(s => isPlaceholder(s.verification)).map(s => s.title);
  const noRollback = steps.filter(s => isPlaceholder(s.rollback)).map(s => s.title);
  const noExpected = steps.filter(s => s.expectedMinutes === null || s.expectedMinutes === undefined).map(s => s.title);
  const expectedTotal = steps.length && !noExpected.length ? round1(steps.reduce((a, s) => a + (s.expectedMinutes ?? 0), 0)) : null;
  const cp = criticalPath(steps, s => s.expectedMinutes ?? null);
  const rtoFeasible = rb?.rtoMinutes == null || cp.minutes === null ? null : cp.minutes <= rb.rtoMinutes;
  if (!steps.length) return { total: 0, noOwner, noVerification, noRollback, noExpected, expectedTotal, expectedCritical: null, criticalPath: [], rtoFeasible: null, readiness: null, deductions: ['No steps — readiness unknown'] };
  const dep = validateDeps(rb);
  const deductions: string[] = [];
  let score = 100;
  const per = (n: number, w: number, label: string) => {
    if (n) { const d = Math.max(1, jsRound((n / steps.length) * w)); score -= d; deductions.push(`−${d} ${label} (${n}/${steps.length})`); }
  };
  per(noOwner.length, 25, 'steps without owner');
  per(noVerification.length, 30, 'steps without verification check');
  per(noRollback.length, 25, 'steps without rollback');
  per(noExpected.length, 10, 'steps without expected duration');
  if (dep.missing.length) { score -= 10; deductions.push(`−10 missing dependencies (${dep.missing.length})`); }
  if (dep.cycles.length || dep.selfDeps.length) { score -= 20; deductions.push('−20 dependency cycle/self-dependency'); }
  if (rb.rtoMinutes === null || rb.rtoMinutes === undefined) { score -= 5; deductions.push('−5 no RTO target set'); }
  if (rtoFeasible === false) { score -= 15; deductions.push(`−15 expected critical path ${cp.minutes} min already exceeds RTO ${rb.rtoMinutes} min — infeasible before drilling`); }
  // Rounding can never hide a gap: any deduction caps readiness at 99.
  const readiness = Math.max(0, Math.min(deductions.length ? 99 : 100, score));
  return { total: steps.length, noOwner, noVerification, noRollback, noExpected, expectedTotal, expectedCritical: cp.minutes, criticalPath: cp.path, rtoFeasible, readiness, deductions };
}

// ---------- drill scoring ----------
export interface DrillScore {
  pass: number; fail: number; blocked: number; skip: number; pending: number; total: number;
  passRate: number | null; actualTotal: number | null; actualUnknown: number;
  wallClockMinutes: number | null; rtoBasisMinutes: number | null;
  expectedTotal: number | null; expectedCritical: number | null;
  rto: 'met' | 'exceeded' | 'unknown'; rpo: 'met' | 'exceeded' | 'unknown';
  complete: boolean; verdict: string;
}
const drillSteps = (rb: Runbook, drill?: Drill | null): Step[] => drill?.snapshot?.steps ?? rb?.steps ?? [];
export function isCompletedDrill(rb: Runbook, drill: Drill | null | undefined): boolean {
  if (!drill || drill.sample || !validDate(drill.finishedAt)) return false;
  const steps = drillSteps(rb, drill);
  if (!steps.length) return false;
  let decided = 0;
  for (const s of steps) {
    const st = drill.results?.[s.id]?.status ?? 'pending';
    if (st === 'pending') return false;
    if (st === 'pass' || st === 'fail' || st === 'blocked') decided++;
  }
  return decided > 0; // empty / all-pending / all-skip never resets the schedule
}
export function drillScore(rb: Runbook, drill: Drill | null | undefined): DrillScore {
  const steps = drillSteps(rb, drill);
  const rtoTarget = drill?.snapshot?.rtoMinutes ?? rb?.rtoMinutes ?? null;
  const rpoTarget = drill?.snapshot?.rpoMinutes ?? rb?.rpoMinutes ?? null;
  const counts = { pass: 0, fail: 0, blocked: 0, skip: 0, pending: 0 };
  let actual = 0, actualUnknown = 0;
  for (const s of steps) {
    const r = drill?.results?.[s.id];
    const st: StepStatus = r && STATUSES.includes(r.status) ? r.status : 'pending';
    counts[st]++;
    if (st === 'pass' || st === 'fail') {
      if (r?.actualMinutes === null || r?.actualMinutes === undefined) actualUnknown++;
      else actual += r.actualMinutes;
    }
  }
  const total = steps.length;
  const decided = counts.pass + counts.fail + counts.blocked;
  // Pass rate is of ALL steps: 1 pass + 9 skip = 10%, never 100%.
  const passRate = total && decided ? jsRound((counts.pass / total) * 100) : null;
  const complete = total > 0 && counts.pending === 0 && counts.skip === 0 && counts.blocked === 0 && counts.fail === 0;
  const actualTotal = total && !actualUnknown && !counts.pending && !counts.blocked && !counts.skip && decided
    ? round1(actual) : null;
  const wall = drill?.wallClockMinutes ?? null;
  const rtoBasis = complete ? (wall ?? actualTotal) : null;
  const rto: DrillScore['rto'] = rtoTarget === null || rtoBasis === null ? 'unknown' : rtoBasis <= rtoTarget ? 'met' : 'exceeded';
  const rpoActual = drill?.rpoActualMinutes ?? null;
  const rpo: DrillScore['rpo'] = rpoTarget === null || rpoActual === null || !complete ? 'unknown' : rpoActual <= rpoTarget ? 'met' : 'exceeded';
  const g = gaps({ ...(rb ?? ({} as Runbook)), steps, rtoMinutes: rtoTarget });
  const verdict = !total ? 'No steps — result unknown'
    : !decided && !counts.skip ? 'Not drilled yet — result unknown'
    : counts.fail || counts.blocked ? 'Gaps found — fix and re-drill'
    : counts.pending ? `Incomplete — ${counts.pending} step(s) not attempted`
    : counts.skip ? `Incomplete — ${counts.skip} step(s) skipped, not a pass`
    : rto === 'exceeded' ? 'All steps passed but RTO exceeded'
    : rto === 'met' ? 'Drill passed within RTO' : 'Steps passed — RTO unknown';
  return {
    ...counts, total, passRate, actualTotal, actualUnknown,
    wallClockMinutes: wall, rtoBasisMinutes: rtoBasis,
    expectedTotal: g.expectedTotal, expectedCritical: g.expectedCritical,
    rto, rpo, complete, verdict,
  };
}

const rank: Record<StepStatus, number> = { fail: 0, blocked: 1, pending: 1, skip: 2, pass: 3 };
export function compareDrills(rb: Runbook, a: Drill | null | undefined, b: Drill | null | undefined) {
  if (!a || !b) return { improved: [] as string[], regressed: [] as string[], same: [] as string[], durationDelta: null as number | null };
  const titles = new Map<string, string>();
  for (const s of [...drillSteps(rb, a), ...drillSteps(rb, b)]) titles.set(s.id, s.title);
  const improved: string[] = [], regressed: string[] = [], same: string[] = [];
  for (const [id, title] of titles) {
    const ra = rank[a.results?.[id]?.status ?? 'pending'];
    const rbb = rank[b.results?.[id]?.status ?? 'pending'];
    if (rbb > ra) improved.push(title); else if (rbb < ra) regressed.push(title); else same.push(title);
  }
  const ta = drillScore(rb, a).rtoBasisMinutes, tb = drillScore(rb, b).rtoBasisMinutes;
  return { improved, regressed, same, durationDelta: ta !== null && tb !== null ? round1(tb - ta) : null };
}

/** Predicted RTO: critical path of measured step times (median of past drills),
 *  falling back to expected. Unknown if any step has neither. */
export function predictedRto(rb: Runbook, drills: Drill[]): CriticalPath & { measuredSteps: number } {
  const mine = (drills ?? []).filter(d => d.runbookId === rb.id && !d.sample && isCompletedDrill(rb, d));
  let measuredSteps = 0;
  const measured = new Map<string, number | null>();
  for (const s of rb.steps) {
    const vals = mine.map(d => d.results?.[s.id])
      .filter(r => r && (r.status === 'pass' || r.status === 'fail') && r.actualMinutes !== null && r.actualMinutes !== undefined)
      .map(r => r!.actualMinutes!).sort((x, y) => x - y);
    if (vals.length) { measuredSteps++; measured.set(s.id, vals[Math.floor(vals.length / 2)]); }
    else measured.set(s.id, s.expectedMinutes ?? null);
  }
  const minutesOf = (s: Step): number | null => measured.get(s.id) ?? null;
  const cp = criticalPath(rb.steps, minutesOf);
  return { ...cp, measuredSteps };
}

// ---------- schedule ----------
export interface Schedule {
  lastDrilled: string | null; due: string | null;
  status: 'overdue' | 'due-soon' | 'ok' | 'never-drilled' | 'unknown';
  overdueDays: number | null; future: boolean;
}
export function schedule(rb: Runbook, drills: Drill[], now = new Date()): Schedule {
  const today = localDateStr(now);
  const completed = (drills ?? [])
    .filter(d => d.runbookId === rb.id && isCompletedDrill(rb, d))
    .map(d => validDate(d.finishedAt)!);
  const candidates = [...completed, ...(validDate(rb.lastDrilledAt) ? [validDate(rb.lastDrilledAt)!] : [])].sort();
  const last = candidates.length ? candidates[candidates.length - 1] : null; // newest wins
  if (!last) return { lastDrilled: null, due: null, status: 'never-drilled', overdueDays: null, future: false };
  const future = diffDays(today, last) > 0;
  if (future) return { lastDrilled: last, due: null, status: 'unknown', overdueDays: null, future: true };
  if (!rb.cadenceDays) return { lastDrilled: last, due: null, status: 'unknown', overdueDays: null, future: false };
  const due = addDays(last, rb.cadenceDays);
  const diff = diffDays(due, today);
  return {
    lastDrilled: last, due,
    status: diff > 0 ? 'overdue' : diff >= -14 ? 'due-soon' : 'ok',
    overdueDays: diff > 0 ? diff : 0, future: false,
  };
}

// ---------- action items ----------
/** Gaps + fail/blocked steps become owned, dated action items. An item closes
 *  ONLY when a later completed drill passes that step. */
export function syncActions(state: State, now = new Date()): ActionItem[] {
  const today = localDateStr(now);
  const existing = new Map((state.actions ?? []).map(a => [a.id, a]));
  const out: ActionItem[] = [];
  for (const rb of state.runbooks.filter(r => !r.sample)) {
    const g = gaps(rb);
    const wanted: { step: Step; kind: ActionItem['kind']; source: string }[] = [];
    const addGap = (titles: string[], kind: ActionItem['kind']) =>
      titles.forEach(t => { const s = rb.steps.find(x => x.title === t); if (s) wanted.push({ step: s, kind, source: 'gap report' }); });
    addGap(g.noOwner, 'gap-owner'); addGap(g.noVerification, 'gap-verification');
    addGap(g.noRollback, 'gap-rollback'); addGap(g.noExpected, 'gap-expected');
    const mine = state.drills.filter(d => d.runbookId === rb.id && isCompletedDrill(rb, d))
      .sort((a, b) => String(a.finishedAt).localeCompare(String(b.finishedAt)));
    const latest = mine[mine.length - 1];
    if (latest) for (const s of drillSteps(rb, latest)) {
      const st = latest.results?.[s.id]?.status;
      if (st === 'fail' || st === 'blocked') {
        const step = rb.steps.find(x => x.id === s.id) ?? s;
        wanted.push({ step, kind: st, source: `drill ${latest.finishedAt}` });
      }
    }
    for (const w of wanted) {
      const id = `${rb.id}:${w.step.id}:${w.kind}`;
      const prev = existing.get(id);
      // Closed only by a later completed drill passing this step (after item creation).
      const closedBy = mine.find(d => (!prev || String(d.finishedAt) >= prev.createdAt)
        && d.results?.[w.step.id]?.status === 'pass'
        && (!latest || d.id !== latest.id || w.kind.startsWith('gap')));
      const stillGap = w.kind.startsWith('gap');
      const closed = !!closedBy && !stillGap ? true : !!prev && prev.status === 'closed' && stillGap ? false : !!closedBy && !stillGap;
      out.push({
        id, runbookId: rb.id, stepId: w.step.id, stepTitle: w.step.title, kind: w.kind,
        owner: prev?.owner || (isPlaceholder(w.step.owner) ? 'unassigned' : w.step.owner),
        createdAt: prev?.createdAt ?? today, dueAt: prev?.dueAt ?? addDays(today, 14),
        status: closed ? 'closed' : 'open',
        closedAt: closed ? (prev?.closedAt ?? today) : undefined,
        source: w.source,
      });
    }
    // Keep previously-closed items whose cause disappeared via a passing drill.
    for (const prev of existing.values()) {
      if (prev.runbookId !== rb.id || out.some(a => a.id === prev.id)) continue;
      const passedLater = mine.some(d => String(d.finishedAt) >= prev.createdAt && d.results?.[prev.stepId]?.status === 'pass');
      if (passedLater) out.push({ ...prev, status: 'closed', closedAt: prev.closedAt ?? today });
      else if (prev.status === 'open' && rb.steps.some(s => s.id === prev.stepId)) out.push(prev); // stays open until a later drill passes it, even if the gap text was filled in
    }
  }
  return out;
}

// ---------- GitHub fetch ----------
export function githubRawUrl(url: string): string | null {
  const u = safeLink(url);
  if (!u) return null;
  const parsed = new URL(u);
  if (parsed.hostname === 'raw.githubusercontent.com') return u;
  if (parsed.hostname === 'github.com') {
    const m = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
  }
  return null;
}
export interface FetchResult { ok: boolean; text?: string; rawUrl?: string; fetchedAt?: string; error?: string }
export async function fetchRunbookText(url: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<FetchResult> {
  const rawUrl = githubRawUrl(url);
  if (!rawUrl) return { ok: false, error: 'Not a public GitHub file URL (github.com/.../blob/... or raw.githubusercontent.com). Result unknown — nothing imported.' };
  try {
    const res = await fetcher(rawUrl);
    if (!res.ok) return { ok: false, rawUrl, error: `Fetch failed (HTTP ${res.status}) — content unknown, nothing imported.` };
    const text = await res.text();
    if (!text.trim()) return { ok: false, rawUrl, error: 'Fetched file was empty — nothing imported.' };
    return { ok: true, text, rawUrl, fetchedAt: now.toISOString() };
  } catch {
    return { ok: false, rawUrl, error: 'Network fetch failed — content unknown, nothing imported.' };
  }
}
export function diffRunbooks(oldRb: Runbook, newRb: Runbook) {
  const oldBy = new Map(oldRb.steps.map(s => [norm(s.title), s]));
  const newBy = new Map(newRb.steps.map(s => [norm(s.title), s]));
  const added = newRb.steps.filter(s => !oldBy.has(norm(s.title))).map(s => s.title);
  const removed = oldRb.steps.filter(s => !newBy.has(norm(s.title))).map(s => s.title);
  const changed = newRb.steps.filter(s => {
    const o = oldBy.get(norm(s.title));
    return o && (o.owner !== s.owner || o.expectedMinutes !== s.expectedMinutes
      || o.verification !== s.verification || o.rollback !== s.rollback || (o.body ?? '') !== (s.body ?? ''));
  }).map(s => s.title);
  return { added, removed, changed, stale: added.length + removed.length + changed.length > 0 };
}

// ---------- sanitize / backup ----------
export function sanitizeStep(s: any): Step | null {
  if (!s || typeof s !== 'object' || !String(s.title ?? '').trim()) return null;
  return {
    id: String(s.id || uid()), title: clean(s.title), owner: clean(s.owner ?? ''),
    expectedMinutes: num(s.expectedMinutes), dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String) : [],
    verification: clean(s.verification ?? ''), rollback: clean(s.rollback ?? ''),
    body: clean(s.body ?? '') || undefined,
  };
}
export function sanitizeRunbook(r: any): Runbook | null {
  if (!r || typeof r !== 'object') return null;
  return {
    id: String(r.id || uid()), title: clean(r.title || 'Runbook'), service: clean(r.service ?? ''),
    rtoMinutes: num(r.rtoMinutes), rpoMinutes: num(r.rpoMinutes), cadenceDays: num(r.cadenceDays),
    lastDrilledAt: validDate(r.lastDrilledAt), sample: !!r.sample,
    source: clean(r.source || 'manual'), checkedAt: validDate(r.checkedAt) ?? localDateStr(),
    sourceUrl: safeLink(r.sourceUrl ?? '') ?? undefined, fetchedAt: r.fetchedAt ? String(r.fetchedAt) : undefined,
    contentHash: r.contentHash ? String(r.contentHash) : undefined, version: r.version ? clean(r.version) : undefined,
    steps: (Array.isArray(r.steps) ? r.steps : []).map(sanitizeStep).filter(Boolean) as Step[],
  };
}
export function sanitizeDrill(d: any): Drill | null {
  if (!d || typeof d !== 'object') return null;
  const results: Record<string, StepResult> = {};
  if (d.results && typeof d.results === 'object') {
    for (const [k, v] of Object.entries(d.results as Record<string, any>)) {
      if (!v || typeof v !== 'object') continue;
      results[k] = {
        status: STATUSES.includes(v.status) ? v.status : 'pending',
        actualMinutes: num(v.actualMinutes), notes: clean(v.notes ?? ''),
        evidenceNote: clean(v.evidenceNote ?? '') || undefined,
        evidenceUrl: safeLink(v.evidenceUrl ?? '') ?? undefined,
        evidenceAt: v.evidenceAt ? String(v.evidenceAt) : undefined,
      };
    }
  }
  let snapshot: DrillSnapshot | undefined;
  if (d.snapshot && Array.isArray(d.snapshot.steps)) {
    snapshot = {
      title: clean(d.snapshot.title ?? ''), service: clean(d.snapshot.service ?? ''),
      rtoMinutes: num(d.snapshot.rtoMinutes), rpoMinutes: num(d.snapshot.rpoMinutes),
      steps: d.snapshot.steps.map(sanitizeStep).filter(Boolean) as Step[],
      hash: String(d.snapshot.hash ?? ''), version: String(d.snapshot.version ?? ''),
    };
  }
  return {
    id: String(d.id || uid()), runbookId: String(d.runbookId ?? ''),
    startedAt: validDate(d.startedAt) ?? '', finishedAt: validDate(d.finishedAt),
    sample: !!d.sample, source: clean(d.source || 'drill mode'), checkedAt: validDate(d.checkedAt) ?? '',
    wallClockMinutes: num(d.wallClockMinutes), rpoActualMinutes: num(d.rpoActualMinutes),
    results, snapshot,
  };
}
/** Crash guard for localStorage / backups: anything malformed is dropped/coerced. */
export function sanitizeState(raw: unknown): State | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = stripSecrets(raw) as any;
  if (!Array.isArray(data.runbooks)) return null;
  const runbooks = data.runbooks.map(sanitizeRunbook).filter(Boolean) as Runbook[];
  const drills = (Array.isArray(data.drills) ? data.drills : []).map(sanitizeDrill).filter(Boolean) as Drill[];
  const actions: ActionItem[] = (Array.isArray(data.actions) ? data.actions : [])
    .filter((a: any) => a && a.id && a.runbookId && a.stepId)
    .map((a: any) => ({
      id: String(a.id), runbookId: String(a.runbookId), stepId: String(a.stepId),
      stepTitle: clean(a.stepTitle ?? ''), kind: a.kind, owner: clean(a.owner ?? 'unassigned'),
      createdAt: validDate(a.createdAt) ?? localDateStr(), dueAt: validDate(a.dueAt) ?? localDateStr(),
      status: a.status === 'closed' ? 'closed' : 'open', closedAt: validDate(a.closedAt) ?? undefined,
      source: clean(a.source ?? ''),
    }));
  return { runbooks, drills, actions };
}

export function exportBackup(state: State): string {
  return JSON.stringify({ format: 'runbookrehearsal-backup', version: 2, exportedAt: new Date().toISOString(), sample: state.runbooks.some(r => r.sample), ...stripSecrets(state) }, null, 2);
}
export function importBackup(text: string): State {
  const data: any = JSON.parse(text);
  const state = sanitizeState(data);
  if (!state) throw new Error('Not a RunbookRehearsal backup');
  return state;
}

// ---------- exports ----------
export function exportDrillReport(rb: Runbook, drill: Drill): string {
  const sc = drillScore(rb, drill);
  const steps = drillSteps(rb, drill);
  const g = gaps({ ...rb, steps });
  const dep = validateDeps({ ...rb, steps });
  const snap = drill.snapshot;
  return [
    `# Drill report — ${escapeMd(snap?.title ?? rb.title)}${rb.sample || drill.sample ? ' (SAMPLE)' : ''}`, '',
    `- Service: ${escapeMd(snap?.service ?? rb.service ?? 'unknown')}`,
    `- Source: ${escapeMd(rb.source)} · checked ${escapeMd(rb.checkedAt)}${rb.sourceUrl ? ` · ${rb.sourceUrl}` : ''}`,
    `- Runbook version/hash: ${escapeMd(snap?.version ?? rb.version ?? runbookHash(rb).slice(0, 8))} / ${escapeMd(snap?.hash ?? runbookHash(rb))}`,
    `- Drill started: ${escapeMd(drill.startedAt)} · finished: ${escapeMd(drill.finishedAt ?? 'not finished')}`,
    `- Verdict: ${sc.verdict}`,
    `- Pass ${sc.pass} · Fail ${sc.fail} · Blocked ${sc.blocked} · Skip ${sc.skip} · Pending ${sc.pending} of ${sc.total}`,
    `- Pass rate (of all steps): ${sc.passRate === null ? 'unknown' : sc.passRate + '%'}`,
    `- Wall-clock: ${sc.wallClockMinutes === null ? 'unknown' : sc.wallClockMinutes + ' min'} · Step-sum actual: ${sc.actualTotal === null ? 'unknown' : sc.actualTotal + ' min'} · Expected critical path: ${sc.expectedCritical === null ? 'unknown' : sc.expectedCritical + ' min'} · RTO: ${(snap?.rtoMinutes ?? rb.rtoMinutes) === null ? 'unknown' : (snap?.rtoMinutes ?? rb.rtoMinutes) + ' min'} (${sc.rto})`,
    `- RPO target: ${(snap?.rpoMinutes ?? rb.rpoMinutes) === null ? 'unknown' : (snap?.rpoMinutes ?? rb.rpoMinutes) + ' min'} · observed data-loss window: ${drill.rpoActualMinutes == null ? 'unknown' : drill.rpoActualMinutes + ' min'} (${sc.rpo})`,
    `- Readiness: ${g.readiness === null ? 'unknown' : g.readiness + '/100'}${g.deductions.length ? ' — ' + g.deductions.join('; ') : ''}`,
    ...(dep.missing.length ? [`- Missing dependencies: ${dep.missing.map(m => `${escapeMd(m.step)} → ${escapeMd(m.dep)}`).join(', ')}`] : []),
    ...(dep.cycles.length ? [`- Dependency cycles: ${dep.cycles.map(c => c.map(escapeMd).join(' → ')).join('; ')}`] : []),
    '', '| Step | Owner | Expected | Actual | Result | Evidence | Notes |', '|---|---|---|---|---|---|---|',
    ...steps.map(s => {
      const r = drill.results[s.id];
      const ev = [r?.evidenceNote, safeLink(r?.evidenceUrl ?? ''), r?.evidenceAt].filter(Boolean).join(' · ');
      return `| ${escapeMd(s.title)} | ${escapeMd(s.owner || '—')} | ${s.expectedMinutes ?? 'unknown'} | ${r?.actualMinutes ?? 'unknown'} | ${r?.status ?? 'pending'} | ${escapeMd(ev)} | ${escapeMd(r?.notes ?? '')} |`;
    }),
    '', '_Generated by RunbookRehearsal. Rehearsal only — no production system was touched._',
  ].join('\n');
}

export function exportEvidenceReport(rb: Runbook, drill: Drill): string {
  const sc = drillScore(rb, drill);
  const steps = drillSteps(rb, drill);
  return [
    `# Evidence report — ${escapeMd(drill.snapshot?.title ?? rb.title)}${drill.sample ? ' (SAMPLE)' : ''}`, '',
    `- Runbook version: ${escapeMd(drill.snapshot?.version ?? rb.version ?? 'unknown')} · content hash: ${escapeMd(drill.snapshot?.hash ?? runbookHash(rb))}`,
    `- Provenance: ${escapeMd(rb.source)}${rb.sourceUrl ? ` · ${rb.sourceUrl}` : ''} · checked ${escapeMd(rb.checkedAt)}${rb.fetchedAt ? ` · fetched ${escapeMd(rb.fetchedAt)}` : ''}`,
    `- Drill: ${escapeMd(drill.startedAt)} → ${escapeMd(drill.finishedAt ?? 'not finished')} · verdict: ${sc.verdict}`,
    `- RTO ${sc.rto} · RPO ${sc.rpo} · wall-clock ${sc.wallClockMinutes === null ? 'unknown' : sc.wallClockMinutes + ' min'}`,
    '',
    ...steps.flatMap((s, idx) => {
      const r = drill.results[s.id];
      const link = safeLink(r?.evidenceUrl ?? '');
      return [
        `## ${idx + 1}. ${escapeMd(s.title)} — ${r?.status ?? 'pending'}`,
        `- Owner: ${escapeMd(s.owner || 'unknown')} · expected ${s.expectedMinutes ?? 'unknown'} min · actual ${r?.actualMinutes ?? 'unknown'} min`,
        `- Verification: ${escapeMd(s.verification || 'unknown')}`,
        `- Evidence: ${escapeMd(r?.evidenceNote || 'none recorded')}${link ? ` · ${link}` : ''}${r?.evidenceAt ? ` · at ${escapeMd(r.evidenceAt)}` : ''}`,
        ...(r?.notes ? [`- Notes: ${escapeMd(r.notes)}`] : []),
        '',
      ];
    }),
    '_Evidence links are http/https only. Rehearsal only — no production system was touched._',
  ].join('\n');
}
