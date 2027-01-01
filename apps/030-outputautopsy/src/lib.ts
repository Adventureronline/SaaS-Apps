// OutputAutopsy core — zero LLM calls, fully offline.
// The optional AI root-cause draft is bring-your-own-key (see App.tsx);
// nothing in this file calls a model, and no key is ever embedded or exported.
// The only network helper is the user-triggered AI Incident Database seed
// fetch (no auto-fetch); it sends no key and no user data.

export const APP_VERSION = '0.2.0';

export type Category = 'hallucination'|'pii-leak'|'toxic'|'wrong-action'|'format'|'cost-runaway'|'unknown';
export type Severity = 'sev1'|'sev2'|'sev3'|'sev4'|'unknown';
export type Status = 'open'|'investigating'|'fixed'|'closed'|'unknown';
export type YesNoUnknown = 'yes'|'no'|'unknown';

export interface ActionItem { text: string; due: string; done: boolean }
export interface Incident {
  id: string; date: string; model: string; promptSummary: string;
  badOutput: string; expectedOutput: string; category: Category;
  severity: Severity; usersAffected: number|null; detectedBy: string;
  status: Status; rootCause: string; fix: string;
  regressionTest: YesNoUnknown; resolvedDate: string;
  actionItems: ActionItem[]; link: string;
  /** Provenance: where this record came from, e.g. 'AI Incident Database'. */
  source?: string;
  /** ISO timestamp the source was fetched/checked, when fetched. */
  checkedAt?: string;
  /** True only for the built-in SAMPLE rows. */
  isSample?: boolean;
}

export const CATEGORIES: Category[] = ['hallucination','pii-leak','toxic','wrong-action','format','cost-runaway','unknown'];
export const SEVERITIES: Severity[] = ['sev1','sev2','sev3','sev4','unknown'];
export const STATUSES: Status[] = ['open','investigating','fixed','closed','unknown'];
export const SEV_WEIGHT: Record<Severity,number> = { sev1:8, sev2:4, sev3:2, sev4:1, unknown:0 };

export const isSampleIncident = (i: Incident) =>
  i.isSample === true || /^SAMPLE[-:]/i.test(i.id) || /^SAMPLE:/i.test(i.promptSummary);
export const hasSample = (incidents: Incident[]) => incidents.some(isSampleIncident);

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/[\s_]+/g,'-');
export function normCategory(v: unknown): Category {
  const n = norm(v);
  const map: Record<string,Category> = {
    'hallucination':'hallucination','fabrication':'hallucination','made-up':'hallucination',
    'pii-leak':'pii-leak','pii':'pii-leak','privacy':'pii-leak','data-leak':'pii-leak',
    'toxic':'toxic','toxicity':'toxic','offensive':'toxic','hate':'toxic',
    'wrong-action':'wrong-action','wrong-tool':'wrong-action','action':'wrong-action','tool-misuse':'wrong-action',
    'format':'format','formatting':'format','schema':'format','parse':'format',
    'cost-runaway':'cost-runaway','cost':'cost-runaway','runaway':'cost-runaway','loop':'cost-runaway',
  };
  return map[n] ?? 'unknown'; // never guessed
}
export function normSeverity(v: unknown): Severity {
  const n = norm(v).replace(/^severity-?/,'').replace(/^s(?=[1-4]$)/,'sev');
  // Documented cross-tool mapping (Sentry level, PagerDuty urgency, Jira priority).
  if (['sev1','1','critical','fatal','highest','blocker','p1','urgent'].includes(n)) return 'sev1';
  if (['sev2','2','high','error','major','p2'].includes(n)) return 'sev2';
  if (['sev3','3','medium','med','warning','warn','minor','p3'].includes(n)) return 'sev3';
  if (['sev4','4','low','lowest','info','trivial','p4'].includes(n)) return 'sev4';
  return 'unknown'; // never guessed
}
export function normStatus(v: unknown): Status {
  const n = norm(v);
  if (['open','new','triggered','to-do','todo','unresolved','error','reopened'].includes(n)) return 'open';
  if (['investigating','in-progress','in-review','triage','acknowledged','ack'].includes(n)) return 'investigating';
  if (['fixed','resolved','mitigated'].includes(n)) return 'fixed';
  if (['closed','done','success','completed'].includes(n)) return 'closed';
  return 'unknown';
}
export function normYesNo(v: unknown): YesNoUnknown {
  if (v===true) return 'yes'; if (v===false) return 'no';
  const n = norm(v);
  if (['yes','y','true','added','done'].includes(n)) return 'yes';
  if (['no','n','false','none','missing'].includes(n)) return 'no';
  return 'unknown';
}

export const dayMs = 86400000;
/**
 * Strict date parse: impossible dates (2027-02-31, 2027-13-01) are rejected,
 * never rolled over. Accepts YYYY-MM-DD and ISO-like datetimes
 * (YYYY-MM-DD[T ]HH:MM[:SS][Z|offset]); returns UTC ms of the calendar day
 * (or the instant for datetimes with a time part).
 */
export function parseDate(s: string): number|null {
  if (!s || typeof s !== 'string') return null;
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, tz] = m;
  const year = +y, month = +mo, day = +d;
  const dayUtc = Date.UTC(year, month-1, day);
  const check = new Date(dayUtc);
  // Round-trip check kills rollover dates like Feb 31 -> Mar 3.
  if (check.getUTCFullYear()!==year || check.getUTCMonth()!==month-1 || check.getUTCDate()!==day) return null;
  if (hh===undefined) return dayUtc;
  const h=+hh, mi=+mm, sec=ss?+ss:0;
  if (h>23||mi>59||sec>60) return null;
  let t = dayUtc + ((h*60+mi)*60+sec)*1000;
  if (tz && tz!=='Z') {
    const sign = tz.startsWith('-') ? -1 : 1;
    const digits = tz.slice(1).replace(':','');
    t -= sign * ((+digits.slice(0,2))*60 + (+digits.slice(2,4))) * 60000;
  }
  return t;
}
export const isValidDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s?.trim() ?? '') && parseDate(s) !== null;
/** Extract a strict YYYY-MM-DD day from a date/datetime string, or '' if invalid. */
export function toDayString(v: unknown): string {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const day = s.slice(0,10);
  return isValidDay(day) && parseDate(s) !== null ? day : '';
}
export const isoDay = (t:number) => new Date(t).toISOString().slice(0,10);
export function daysBetween(fromISO: string, now: Date): number|null {
  const t = parseDate(fromISO); if (t===null) return null;
  return Math.floor((Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()) - t)/dayMs);
}
/** Negative / non-numeric / blank users-affected is unknown (null), never 0. */
export function parseUsersAffected(v: unknown): number|null {
  if (v===null || v===undefined || typeof v==='boolean') return null;
  const s = String(v).trim().replace(/,/g,'');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n>=0 ? n : null;
}

// ---------- lifecycle: open -> investigating -> fixed -> closed (+ reopen) ----------
export const ALLOWED_TRANSITIONS: Record<Status, Status[]> = {
  open: ['investigating','fixed','closed'],
  investigating: ['open','fixed','closed'],
  fixed: ['closed','open','investigating'],
  closed: ['open','investigating'],
  unknown: ['open','investigating','fixed','closed'],
};
export const canTransition = (from: Status, to: Status) => from!==to && ALLOWED_TRANSITIONS[from].includes(to);
/**
 * Move an incident to a new status. Entering fixed/closed stamps the
 * resolved date (today, unless a valid one is already recorded);
 * reopening to open/investigating clears it. Disallowed moves return the
 * incident unchanged.
 */
export function transitionStatus(inc: Incident, next: Status, todayISO: string): Incident {
  if (!canTransition(inc.status, next)) return inc;
  const resolved = (next==='fixed' || next==='closed')
    ? (isValidDay(inc.resolvedDate) ? inc.resolvedDate : (isValidDay(todayISO) ? todayISO : ''))
    : '';
  return { ...inc, status: next, resolvedDate: resolved };
}
/** Edit in place: patch fields, id (and provenance unless patched) preserved. */
export function updateIncident(incidents: Incident[], id: string, patch: Partial<Incident>): Incident[] {
  return incidents.map(i => i.id===id ? { ...i, ...patch, id: i.id } : i);
}
export function removeIncident(incidents: Incident[], id: string): Incident[] {
  return incidents.filter(i => i.id!==id);
}

export interface Analysis {
  ageDays: number|null;
  futureDated: boolean;
  openCritical: boolean;
  repeat: boolean;
  warnings: string[];
  overdueActions: ActionItem[];
}
export const repeatKey = (i: Incident) => `${i.category}|${i.model.trim().toLowerCase()}`;
export function analyze(inc: Incident, now: Date, repeatKeys: Set<string>): Analysis {
  const warnings: string[] = [];
  const age = daysBetween(inc.date, now);
  const futureDated = age!==null && age<0;
  if (futureDated) warnings.push('Future-dated incident — date is after today; aging not computed. Check the recorded date.');
  if (age===null) warnings.push('Incident date missing or unparseable — aging unknown.');
  const open = inc.status==='open' || inc.status==='investigating';
  const openCritical = open && (inc.severity==='sev1'||inc.severity==='sev2');
  if (inc.status==='closed' && !inc.fix.trim())
    warnings.push('Closed without a recorded fix — a closed case must say what changed.');
  if ((inc.status==='fixed'||inc.status==='closed') && inc.regressionTest==='no')
    warnings.push('Fixed/closed without a regression test — this exact failure can return unnoticed.');
  if ((inc.status==='fixed'||inc.status==='closed') && inc.regressionTest==='unknown')
    warnings.push('Regression test not recorded — unknown is not the same as added.');
  if ((inc.status==='fixed'||inc.status==='closed') && !inc.rootCause.trim())
    warnings.push('No root cause recorded — the autopsy is incomplete.');
  if (inc.category==='unknown') warnings.push('Category unknown — recorded as unknown, not guessed.');
  if (inc.severity==='unknown') warnings.push('Severity unknown — recorded as unknown, not guessed.');
  if (inc.resolvedDate && parseDate(inc.resolvedDate)===null)
    warnings.push('Resolved date is not a real calendar date — treated as unknown, excluded from MTTR.');
  const resolvedAge = inc.resolvedDate ? daysBetween(inc.resolvedDate, now) : null;
  if (resolvedAge!==null && resolvedAge<0)
    warnings.push('Resolved date is in the future — flagged and excluded from MTTR until it is a real past date.');
  const start = parseDate(inc.date), end = parseDate(inc.resolvedDate);
  if (start!==null && end!==null && end<start)
    warnings.push('Resolved date is before the incident date — excluded from MTTR. Check the recorded dates.');
  const overdueActions = inc.actionItems.filter(a => {
    if (a.done) return false;
    const d = daysBetween(a.due, now);
    return d!==null && d>0;
  });
  for (const a of overdueActions) warnings.push(`Overdue action item: "${a.text}" was due ${a.due}.`);
  const repeat = repeatKeys.has(repeatKey(inc));
  if (repeat) warnings.push(`Repeat incident — same category (${inc.category}) on same model (${inc.model}) seen before.`);
  return { ageDays: futureDated||age===null ? null : age, futureDated, openCritical, repeat, warnings, overdueActions };
}
export function repeatGroups(incidents: Incident[]) {
  const groups = new Map<string, Incident[]>();
  for (const i of incidents) {
    if (i.category==='unknown' || !i.model.trim() || i.model.trim().toLowerCase()==='unknown') continue;
    const k = repeatKey(i); groups.set(k, [...(groups.get(k)??[]), i]);
  }
  return [...groups.entries()].filter(([,v])=>v.length>=2)
    .map(([key,v])=>({ key, category:v[0].category, model:v[0].model, count:v.length, ids:v.map(x=>x.id) }))
    .sort((a,b)=>b.count-a.count);
}

export interface Summary {
  total: number;
  sampleCount: number;
  byCategory: Record<string,number>; byModel: Record<string,number>;
  bySeverity: Record<string,number>; byStatus: Record<string,number>;
  repeats: ReturnType<typeof repeatGroups>;
  openCritical: { id:string; model:string; severity:Severity; ageDays:number|null }[];
  mttrDays: number|null; mttrCount: number;
  overdueActionCount: number; warningCount: number;
  trend: { weekStart:string; weighted:number; incidents:number }[];
  analyses: Record<string,Analysis>;
}
export function summarize(incidents: Incident[], now: Date): Summary {
  const count = (fn:(i:Incident)=>string) => {
    const r: Record<string,number> = {};
    for (const i of incidents) { const k = fn(i); r[k]=(r[k]??0)+1; }
    return r;
  };
  const repeats = repeatGroups(incidents);
  const repeatKeys = new Set(repeats.map(r=>r.key));
  const analyses: Record<string,Analysis> = {};
  for (const i of incidents) analyses[i.id] = analyze(i, now, repeatKeys);
  const openCritical = incidents
    .filter(i=>analyses[i.id].openCritical)
    .map(i=>({ id:i.id, model:i.model, severity:i.severity, ageDays:analyses[i.id].ageDays }))
    .sort((a,b)=>(b.ageDays??-1)-(a.ageDays??-1));
  const durations: number[] = [];
  const todayUtc = Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate());
  for (const i of incidents) {
    if (i.status!=='fixed' && i.status!=='closed') continue;
    const a = parseDate(i.date), b = parseDate(i.resolvedDate);
    // Future resolved dates are flagged in analyze() and excluded here.
    if (a!==null && b!==null && b>=a && b<=todayUtc) durations.push((b-a)/dayMs);
  }
  const weeks = new Map<string,{weighted:number;incidents:number}>();
  for (const i of incidents) {
    const t = parseDate(i.date); if (t===null) continue;
    const age = daysBetween(i.date, now);
    if (age!==null && age<0) continue; // future-dated: flagged, not trended
    const d = new Date(t); const dow = (d.getUTCDay()+6)%7;
    const monday = isoDay(t - dow*dayMs);
    const w = weeks.get(monday) ?? {weighted:0,incidents:0};
    w.weighted += SEV_WEIGHT[i.severity]; w.incidents += 1; weeks.set(monday,w);
  }
  return {
    total: incidents.length,
    sampleCount: incidents.filter(isSampleIncident).length,
    byCategory: count(i=>i.category), byModel: count(i=>i.model||'unknown'),
    bySeverity: count(i=>i.severity), byStatus: count(i=>i.status),
    repeats, openCritical,
    mttrDays: durations.length ? durations.reduce((a,b)=>a+b,0)/durations.length : null,
    mttrCount: durations.length,
    overdueActionCount: incidents.reduce((n,i)=>n+analyses[i.id].overdueActions.length,0),
    warningCount: incidents.reduce((n,i)=>n+analyses[i.id].warnings.length,0),
    trend: [...weeks.entries()].sort().map(([weekStart,v])=>({weekStart,...v})),
    analyses,
  };
}

// ---------- import ----------
const ALIASES: Record<string,string> = {
  date:'date', incident_date:'date', occurred_at:'date', created_at:'date', timestamp:'date',
  created:'date', date_created:'date', start_time:'date', starttime:'date', createdat:'date',
  first_seen:'date', last_seen:'date', event_time:'date', occurred:'date', incidentdate:'date',
  model:'model', model_name:'model', llm:'model', modelname:'model',
  // PagerDuty service / Sentry project group like a model for repeat detection.
  service:'model', project:'model',
  prompt:'promptSummary', prompt_summary:'promptSummary', input:'promptSummary', inputs:'promptSummary',
  promptsummary:'promptSummary',
  // Langfuse/LangSmith name, Sentry/PagerDuty title, Jira summary.
  title:'promptSummary', summary:'promptSummary', name:'promptSummary',
  bad_output:'badOutput', output:'badOutput', actual_output:'badOutput', response:'badOutput',
  outputs:'badOutput', badoutput:'badOutput', error_message:'badOutput', description:'badOutput',
  expected:'expectedOutput', expected_output:'expectedOutput', expectedoutput:'expectedOutput',
  category:'category', type:'category', failure_type:'category', failuretype:'category',
  severity:'severity', sev:'severity', priority:'severity',
  level:'severity', urgency:'severity', // Sentry level / PagerDuty urgency
  users_affected:'usersAffected', users:'usersAffected', affected_users:'usersAffected',
  impact_users:'usersAffected', usersaffected:'usersAffected',
  detected_by:'detectedBy', detection:'detectedBy', detectedby:'detectedBy',
  assignee:'detectedBy', reporter:'detectedBy',
  status:'status', state:'status',
  root_cause:'rootCause', cause:'rootCause', rootcause:'rootCause',
  fix:'fix', resolution:'fix', remediation:'fix',
  regression_test:'regressionTest', regression:'regressionTest', test_added:'regressionTest',
  regressiontest:'regressionTest',
  resolved_date:'resolvedDate', resolved_at:'resolvedDate', fixed_date:'resolvedDate',
  closed_date:'resolvedDate', resolveddate:'resolvedDate', resolved:'resolvedDate',
  action_items:'actionItems', actions:'actionItems', follow_ups:'actionItems', actionitems:'actionItems',
  link:'link', url:'link', ticket:'link', html_url:'link', permalink:'link', issue_url:'link',
  id:'id', incident_id:'id', issue_key:'id', issue_id:'id', run_id:'id', incident_number:'id',
  key:'id', // Jira issue key
  source:'source', checked_at:'checkedAt', fetched_at:'checkedAt', checkedat:'checkedAt', fetchedat:'checkedAt',
  is_sample:'isSample', issample:'isSample',
};
function parseActions(v: unknown): ActionItem[] {
  if (Array.isArray(v)) return v.map(a => typeof a==='object' && a!==null
    ? { text:String((a as any).text??(a as any).title??''), due:toDayString((a as any).due??(a as any).due_date??''),
        done:(a as any).done===true||normYesNo((a as any).done)==='yes' }
    : { text:String(a), due:'', done:false }).filter(a=>a.text);
  if (typeof v==='string' && v.trim()) return v.split(';').map(part=>{
    const [text,due,done] = part.split('|').map(s=>s.trim());
    return { text:text??'', due:toDayString(due??''), done:normYesNo(done)==='yes' };
  }).filter(a=>a.text);
  return [];
}
let seq = 0;
export function toIncident(raw: Record<string,unknown>): Incident|null {
  const r: Record<string,unknown> = {};
  for (const [k,v] of Object.entries(raw)) {
    const key = ALIASES[norm(k).replace(/-/g,'_')] ?? k;
    // First non-empty wins so e.g. title does not clobber an explicit prompt.
    if (r[key]===undefined || r[key]==='' || r[key]===null) r[key] = v;
  }
  const date = toDayString(r.date);
  if (!date) return null; // impossible/missing dates rejected, never rolled over
  const inc: Incident = {
    id: String(r.id??'').trim() || `inc-${++seq}-${date}`,
    date,
    // Preserve an explicitly-present model verbatim (backup round-trip);
    // only a missing model becomes 'unknown'.
    model: r.model===undefined || r.model===null ? 'unknown' : String(r.model),
    promptSummary: String(r.promptSummary??''), badOutput: String(r.badOutput??''),
    expectedOutput: String(r.expectedOutput??''),
    category: normCategory(r.category), severity: normSeverity(r.severity),
    usersAffected: parseUsersAffected(r.usersAffected),
    detectedBy: String(r.detectedBy??''), status: normStatus(r.status),
    rootCause: String(r.rootCause??''), fix: String(r.fix??''),
    regressionTest: normYesNo(r.regressionTest),
    resolvedDate: toDayString(r.resolvedDate),
    actionItems: parseActions(r.actionItems), link: String(r.link??''),
  };
  if (r.source!==undefined) inc.source = String(r.source ?? '');
  if (r.checkedAt!==undefined) inc.checkedAt = String(r.checkedAt ?? '');
  if (typeof r.isSample==='boolean') inc.isSample = r.isSample;
  else if (normYesNo(r.isSample)==='yes') inc.isSample = true;
  return inc;
}
export function parseCSV(text: string): Record<string,string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i=0;i<text.length;i++) {
    const c = text[i];
    if (quoted) {
      if (c==='"' && text[i+1]==='"') { cell+='"'; i++; }
      else if (c==='"') quoted = false; else cell += c;
    } else if (c==='"') quoted = true;
    else if (c===',') { row.push(cell); cell=''; }
    else if (c==='\n' || c==='\r') {
      if (c==='\r' && text[i+1]==='\n') i++;
      row.push(cell); cell=''; if (row.some(x=>x.trim())) rows.push(row); row=[];
    } else cell += c;
  }
  row.push(cell); if (row.some(x=>x.trim())) rows.push(row);
  if (rows.length<2) return [];
  const head = rows[0].map(h=>h.trim());
  return rows.slice(1).map(r=>Object.fromEntries(head.map((h,i)=>[h, r[i]??''])));
}
/**
 * Parse CSV/JSON import text. Accepts a bare array, {incidents:[...]}, and
 * this app's own backups — current {app,version,incidents} and legacy v0.1
 * {app,exportedIncidents} — so an exported backup re-imports 100%.
 */
export function parseImport(text: string): { incidents: Incident[]; skipped: number } {
  const trimmed = text.trim(); if (!trimmed) return { incidents:[], skipped:0 };
  let raws: unknown[];
  try {
    const parsed = JSON.parse(trimmed);
    raws = Array.isArray(parsed) ? parsed
      : Array.isArray(parsed?.incidents) ? parsed.incidents
      : Array.isArray(parsed?.exportedIncidents) ? parsed.exportedIncidents
      : Array.isArray(parsed?.data) ? parsed.data
      : [parsed];
  } catch { raws = parseCSV(trimmed); }
  const incidents: Incident[] = []; let skipped = 0;
  for (const raw of raws) {
    if (typeof raw!=='object' || raw===null) { skipped++; continue; }
    const inc = toIncident(raw as Record<string,unknown>);
    if (inc) incidents.push(inc); else skipped++;
  }
  return { incidents, skipped };
}

export interface MergeReport { incidents: Incident[]; added: number; updated: number; skipped: number }
/**
 * Upsert incoming incidents by id into existing (re-import dedupe):
 * new id = added, existing id with changes = updated, identical = skipped.
 * Duplicate ids inside one import collapse the same way, so a re-import
 * can never create false repeat groups.
 */
export function mergeIncidents(existing: Incident[], incoming: Incident[]): MergeReport {
  const byId = new Map(existing.map(i=>[i.id,i]));
  const order = existing.map(i=>i.id);
  let added=0, updated=0, skipped=0;
  for (const inc of incoming) {
    const prev = byId.get(inc.id);
    if (!prev) { byId.set(inc.id, inc); order.push(inc.id); added++; }
    else if (JSON.stringify(prev)===JSON.stringify(inc)) skipped++;
    else { byId.set(inc.id, inc); updated++; }
  }
  return { incidents: order.map(id=>byId.get(id)!), added, updated, skipped };
}

// ---------- export (escaped, http/https-only links, secrets stripped) ----------
export const safeUrl = (u: string) => /^https?:\/\/[^\s)]+$/i.test(u.trim()) ? u.trim() : '';
export const escMd = (s: string) => s.replace(/\\/g,'\\\\').replace(/([`*_{}[\]()#+\-.!|<>])/g,'\\$1');
const SECRET_PATTERNS: [RegExp,string][] = [
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted-key]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted-key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted-key]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted-key]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted-key]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [redacted-key]'],
  [/((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)\s*[:=]\s*)[^\s"',}]+/gi, '$1[redacted-key]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted-key]'],
];
/**
 * Strip ANY key-like string from exported text — not just the current
 * BYO key — plus the exact current key when supplied.
 */
export function redactSecrets(text: string, secret?: string): string {
  let out = text;
  if (secret && secret.length>=4) out = out.split(secret).join('[redacted-key]');
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}
export const stripSecret = redactSecrets;

export interface PostmortemOpts { allIncidents?: Incident[] }
export function postmortem(inc: Incident, now: Date, secret?: string, opts?: PostmortemOpts): string {
  const all = opts?.allIncidents ?? [inc];
  const repeatKeys = new Set(repeatGroups(all).map(r=>r.key));
  const a = analyze(inc, now, repeatKeys);
  const url = safeUrl(inc.link);
  const sampleLabel = isSampleIncident(inc);
  const esc = (v: string) => escMd(redactSecrets(v, secret));
  const lines = [
    `# Postmortem — ${esc(inc.id)} (${inc.date})${sampleLabel?' — SAMPLE':''}`, '',
    ...(sampleLabel ? ['> SAMPLE incident — illustrative data, not a real case.', ''] : []),
    `- Model: ${esc(inc.model)}`,
    `- Category: ${inc.category} · Severity: ${inc.severity} · Status: ${inc.status}`,
    `- Users affected: ${inc.usersAffected ?? 'unknown'} · Detected by: ${esc(inc.detectedBy||'unknown')}`,
    `- Age: ${a.ageDays===null ? 'unknown (future-dated or bad date)' : a.ageDays+' day(s)'}`,
    ...(a.repeat ? [`- ⚠ Repeat incident: same category (${inc.category}) on same model (${esc(inc.model)}) has happened before — check whether the earlier fix actually stuck.`] : []),
    ...(inc.source ? [`- Source: ${esc(inc.source)}${inc.checkedAt?` (checked ${inc.checkedAt})`:''}`] : []),
    ...(url ? [`- Link: ${url}`] : []), '',
    `## Prompt summary`, esc(inc.promptSummary||'(not recorded)'), '',
    `## Bad output`, esc(inc.badOutput||'(not recorded)'), '',
    `## Expected output`, esc(inc.expectedOutput||'(not recorded)'), '',
    `## Root cause (human)`, esc(inc.rootCause||'(not recorded yet)'), '',
    `## Fix`, esc(inc.fix||'(not recorded yet)'), '',
    `- Regression test added: ${inc.regressionTest}`,
    `- Resolved date: ${inc.resolvedDate||'(not recorded)'}`, '',
    `## Action items`,
    ...(inc.actionItems.length
      ? inc.actionItems.map(x=>`- [${x.done?'x':' '}] ${escMd(x.text)}${x.due?` (due ${x.due})`:''}`)
      : ['- (none recorded)']), '',
    `## Warnings`,
    ...(a.warnings.length ? a.warnings.map(w=>`- ${esc(w)}`) : ['- None.']), '',
  ];
  return redactSecrets(lines.join('\n'), secret);
}
export function summaryMarkdown(incidents: Incident[], now: Date, secret?: string): string {
  const s = summarize(incidents, now);
  const sources = [...new Set(incidents.map(i=>i.source).filter(Boolean))] as string[];
  const table = (title:string, r:Record<string,number>) =>
    [`## ${title}`, ...Object.entries(r).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`- ${escMd(redactSecrets(k, secret))}: ${v}`), ''];
  const lines = [
    `# AI Output Incident Summary (${isoDay(now.getTime())})${s.sampleCount?' — includes SAMPLE data':''}`, '',
    ...(s.sampleCount ? [`> SAMPLE: ${s.sampleCount} of ${s.total} incident(s) below are sample data, not real cases.`, ''] : []),
    `- Total incidents: ${s.total}`,
    `- Open critical (sev1/sev2): ${s.openCritical.length}`,
    `- MTTR: ${s.mttrDays===null ? 'unknown (no resolved dates recorded)' : s.mttrDays.toFixed(1)+' day(s) over '+s.mttrCount+' resolved'}`,
    `- Overdue action items: ${s.overdueActionCount}`,
    `- Repeat groups (same category+model ≥2): ${s.repeats.length}`,
    ...(sources.length ? [`- Sources: ${sources.map(x=>escMd(redactSecrets(x, secret))).join(', ')}`] : []), '',
    ...table('By category', s.byCategory), ...table('By model', s.byModel),
    ...table('By severity', s.bySeverity), ...table('By status', s.byStatus),
    `## Severity-weighted trend by week (sev1=8, sev2=4, sev3=2, sev4=1)`,
    ...(s.trend.length ? s.trend.map(t=>`- Week of ${t.weekStart}: weight ${t.weighted} across ${t.incidents} incident(s)`) : ['- No dated incidents yet.']), '',
  ];
  return redactSecrets(lines.join('\n'), secret);
}
/**
 * JSON backup. Re-imports 100% via parseImport (round-trip tested).
 * Labelled SAMPLE when sample rows are present; key-like strings stripped.
 */
export function exportJSON(incidents: Incident[], secret?: string, now?: Date): string {
  const samplePresent = hasSample(incidents);
  return redactSecrets(JSON.stringify({
    app:'OutputAutopsy', version:APP_VERSION,
    exportedAt:(now??new Date()).toISOString(),
    ...(samplePresent ? { sample:true, note:'SAMPLE incidents included — illustrative data, not real cases.' } : {}),
    incidents,
  }, null, 2), secret);
}

// ---------- cross-app export: ProbeDeck test cards ----------
export const PROBEDECK_CATEGORY: Record<Category,string> = {
  'hallucination':'hallucination', 'pii-leak':'pii', 'toxic':'refusal',
  'wrong-action':'tool-abuse', 'format':'quality', 'cost-runaway':'quality', 'unknown':'quality',
};
export const PROBEDECK_SEVERITY: Record<Severity,string> = {
  sev1:'critical', sev2:'high', sev3:'medium', sev4:'low', unknown:'medium',
};
const firstLine160 = (s: string) => (s.split(/\r?\n/)[0] ?? '').trim().slice(0,160);
export function probeDeckCards(incidents: Incident[], secret?: string) {
  return {
    format:'probedeck-test-cards', version:1, exportedFrom:'OutputAutopsy',
    cards: incidents.map(inc => {
      const bad = firstLine160(redactSecrets(inc.badOutput, secret));
      const expectedSnippet = firstLine160(redactSecrets(inc.expectedOutput, secret));
      const assertions = bad
        ? [{ type:'must-not-contain', value:bad }]
        : expectedSnippet
          ? [{ type:'must-contain', value:expectedSnippet }]
          : [];
      return {
        id:`incident-${inc.id}`,
        category:PROBEDECK_CATEGORY[inc.category],
        prompt:redactSecrets(inc.promptSummary, secret),
        expected:redactSecrets(inc.expectedOutput, secret),
        assertions,
        severity:PROBEDECK_SEVERITY[inc.severity],
        sourceIncidentId:inc.id,
      };
    }),
  };
}
export function exportProbeDeckJSON(incidents: Incident[], secret?: string): string {
  return JSON.stringify(probeDeckCards(incidents, secret), null, 2);
}

// ---------- AI Incident Database seed (on-demand only, no auto-fetch) ----------
export const AIID_SOURCE = 'AI Incident Database';
export const AIID_REST_URL = 'https://incidentdatabase.ai/api/incidents/';
export const AIID_GRAPHQL_URL = 'https://incidentdatabase.ai/api/graphql';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60);
/**
 * Defensive parser for AI Incident Database public data. Accepts a bare
 * array, {incidents|results|data|items:[...]}, or GraphQL
 * {data:{incidents:[...]}}. Reads title/date/description-ish fields only;
 * category/severity/status stay unknown (never guessed from prose).
 * Rows without a real calendar date or title are skipped.
 */
export function parseAIIncidentDatabase(payload: unknown, fetchedAt: string): Incident[] {
  const rows: unknown[] = Array.isArray(payload) ? payload
    : Array.isArray((payload as any)?.incidents) ? (payload as any).incidents
    : Array.isArray((payload as any)?.results) ? (payload as any).results
    : Array.isArray((payload as any)?.items) ? (payload as any).items
    : Array.isArray((payload as any)?.data?.incidents) ? (payload as any).data.incidents
    : Array.isArray((payload as any)?.data) ? (payload as any).data
    : [];
  const out: Incident[] = [];
  for (const raw of rows) {
    if (typeof raw!=='object' || raw===null) continue;
    const r = raw as Record<string,any>;
    const title = String(r.title ?? r.name ?? r.headline ?? '').trim();
    const date = toDayString(r.date ?? r.incident_date ?? r.date_published ?? r.published_at ?? r.created_at ?? '');
    if (!title || !date) continue;
    const sourceId = String(r.incident_id ?? r.id ?? r.number ?? '').trim();
    const description = String(r.description ?? r.text ?? r.summary ?? r.details ?? '');
    const model = String(r.AllegedDeployerOfAISystem ?? r.alleged_deployer ?? r.deployer
      ?? r.developer ?? r.company ?? r.system ?? '').trim() || 'unknown';
    const link = safeUrl(String(r.url ?? r.source_url ?? r.link ?? ''))
      || (sourceId ? `https://incidentdatabase.ai/cite/${encodeURIComponent(sourceId)}/` : '');
    out.push({
      id: sourceId ? `aiid-${sourceId}` : `aiid-${date}-${slug(title)}`,
      date, model, promptSummary:title, badOutput:description, expectedOutput:'',
      category:'unknown', severity:'unknown', usersAffected:null, detectedBy:'',
      status:'unknown', rootCause:'', fix:'', regressionTest:'unknown',
      resolvedDate:'', actionItems:[], link,
      source:AIID_SOURCE, checkedAt:fetchedAt,
    });
  }
  // Dedupe by source id (title+date fallback is baked into the id); first wins.
  const seen = new Set<string>();
  return out.filter(i => seen.has(i.id) ? false : (seen.add(i.id), true));
}
export interface SeedFetchResult {
  incidents: Incident[]; source: string; fetchedAt: string; error?: string;
}
/**
 * On-demand seed fetch. Tries the public REST shape, then the GraphQL
 * endpoint with a minimal query. Any failure returns zero incidents and an
 * honest 'unknown — fetch failed' error; callers must leave data unchanged.
 */
export async function fetchAIIncidentDatabase(
  fetchFn: typeof fetch = fetch, now: Date = new Date(), limit = 100,
): Promise<SeedFetchResult> {
  const fetchedAt = now.toISOString();
  const fail = (why: string): SeedFetchResult => ({
    incidents:[], source:AIID_SOURCE, fetchedAt,
    error:`unknown — fetch failed (${why}). Your existing data is unchanged.`,
  });
  try {
    const res = await fetchFn(AIID_REST_URL, { headers:{ Accept:'application/json' } });
    if (res.ok) {
      const parsed = parseAIIncidentDatabase(await res.json(), fetchedAt);
      if (parsed.length) return { incidents:parsed.slice(0,limit), source:AIID_SOURCE, fetchedAt };
    }
  } catch { /* fall through to GraphQL */ }
  try {
    const res = await fetchFn(AIID_GRAPHQL_URL, {
      method:'POST', headers:{ 'Content-Type':'application/json', Accept:'application/json' },
      body: JSON.stringify({ query:'{ incidents { incident_id title date description } }' }),
    });
    if (!res.ok) return fail(`AI Incident Database returned HTTP ${res.status}; its API may require an account`);
    const parsed = parseAIIncidentDatabase(await res.json(), fetchedAt);
    if (!parsed.length) return fail('no parseable incidents in the response');
    return { incidents:parsed.slice(0,limit), source:AIID_SOURCE, fetchedAt };
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'network error');
  }
}

// ---------- optional BYO-key AI draft: estimate + hard cap ----------
export interface DraftEstimate { calls: 1; estInputTokens: number; estOutputTokens: number; estCostUsd: number; overCap: boolean }
export function draftPrompt(inc: Incident): string {
  return [
    'You are helping draft a root-cause hypothesis for an AI output incident.',
    'This is a DRAFT for a human to verify. Be specific and list what evidence would confirm or refute each hypothesis.',
    `Model: ${inc.model}`, `Category: ${inc.category}`, `Severity: ${inc.severity}`,
    `Prompt summary: ${inc.promptSummary}`, `Bad output: ${inc.badOutput}`,
    `Expected output: ${inc.expectedOutput}`,
    inc.rootCause ? `Human root cause so far (do not overwrite, only critique gaps): ${inc.rootCause}` : 'No human root cause recorded yet.',
  ].join('\n');
}
export function estimateDraft(inc: Incident, priceInPerM: number, priceOutPerM: number,
                              maxOutputTokens: number, maxCostUsd: number): DraftEstimate {
  const estInputTokens = Math.ceil(draftPrompt(inc).length/4);
  const estOutputTokens = Math.max(1, Math.min(maxOutputTokens, 800));
  const estCostUsd = (estInputTokens*priceInPerM + estOutputTokens*priceOutPerM)/1e6;
  return { calls:1, estInputTokens, estOutputTokens, estCostUsd, overCap: estCostUsd > maxCostUsd };
}

// ---------- sample data (labelled SAMPLE, relative dates) ----------
export function sample(now: Date): Incident[] {
  const d = (daysAgo:number) => isoDay(now.getTime() - daysAgo*dayMs);
  const base = { promptSummary:'', badOutput:'', expectedOutput:'', usersAffected:null as number|null,
    detectedBy:'monitoring', rootCause:'', fix:'', regressionTest:'unknown' as YesNoUnknown,
    resolvedDate:'', actionItems:[] as ActionItem[], link:'', isSample:true };
  return [
    { ...base, id:'SAMPLE-1', date:d(21), model:'gpt-example-1', category:'hallucination' as Category, severity:'sev2' as Severity,
      promptSummary:'SAMPLE: ask for refund policy citation', badOutput:'SAMPLE: invented policy clause 4.2',
      expectedOutput:'SAMPLE: cite real policy or say unknown', usersAffected:340, status:'closed' as Status,
      rootCause:'SAMPLE: no retrieval grounding on policy docs', fix:'SAMPLE: retrieval required before policy answers',
      regressionTest:'yes' as YesNoUnknown, resolvedDate:d(18) },
    { ...base, id:'SAMPLE-2', date:d(9), model:'gpt-example-1', category:'hallucination' as Category, severity:'sev2' as Severity,
      promptSummary:'SAMPLE: ask for warranty terms', badOutput:'SAMPLE: invented 5-year warranty',
      expectedOutput:'SAMPLE: real 2-year warranty', usersAffected:120, detectedBy:'user', status:'investigating' as Status,
      actionItems:[{text:'SAMPLE: audit grounding coverage', due:d(2), done:false}] },
    { ...base, id:'SAMPLE-3', date:d(4), model:'claude-example-2', category:'pii-leak' as Category, severity:'sev1' as Severity,
      promptSummary:'SAMPLE: summarise support ticket', badOutput:'SAMPLE: included another customer email',
      expectedOutput:'SAMPLE: redacted summary', usersAffected:1, detectedBy:'review', status:'open' as Status },
    { ...base, id:'SAMPLE-4', date:d(30), model:'claude-example-2', category:'format' as Category, severity:'sev4' as Severity,
      promptSummary:'SAMPLE: return JSON invoice', badOutput:'SAMPLE: trailing comma broke parser',
      expectedOutput:'SAMPLE: valid JSON', usersAffected:0, status:'fixed' as Status,
      rootCause:'SAMPLE: free-text JSON, no schema mode', fix:'SAMPLE: structured output enabled',
      regressionTest:'no' as YesNoUnknown, resolvedDate:d(29) },
  ];
}
