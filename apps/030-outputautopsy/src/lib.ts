// OutputAutopsy core — zero LLM calls, fully offline.
// The optional AI root-cause draft is bring-your-own-key (see App.tsx);
// nothing in this file calls a model, and no key is ever embedded or exported.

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
}

export const CATEGORIES: Category[] = ['hallucination','pii-leak','toxic','wrong-action','format','cost-runaway','unknown'];
export const SEVERITIES: Severity[] = ['sev1','sev2','sev3','sev4','unknown'];
export const STATUSES: Status[] = ['open','investigating','fixed','closed','unknown'];
export const SEV_WEIGHT: Record<Severity,number> = { sev1:8, sev2:4, sev3:2, sev4:1, unknown:0 };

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
  const n = norm(v).replace(/^severity-?/,'').replace(/^s/,'sev');
  if (n==='sev1'||n==='1'||n==='critical') return 'sev1';
  if (n==='sev2'||n==='2'||n==='high') return 'sev2';
  if (n==='sev3'||n==='3'||n==='medium'||n==='med') return 'sev3';
  if (n==='sev4'||n==='4'||n==='low') return 'sev4';
  return 'unknown'; // never guessed
}
export function normStatus(v: unknown): Status {
  const n = norm(v);
  if (n==='open'||n==='new') return 'open';
  if (n==='investigating'||n==='in-progress'||n==='triage') return 'investigating';
  if (n==='fixed'||n==='resolved'||n==='mitigated') return 'fixed';
  if (n==='closed'||n==='done') return 'closed';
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
export function parseDate(s: string): number|null {
  if (!s) return null;
  const t = Date.parse(s.length<=10 ? s+'T00:00:00Z' : s);
  return Number.isFinite(t) ? t : null;
}
export const isoDay = (t:number) => new Date(t).toISOString().slice(0,10);
export function daysBetween(fromISO: string, now: Date): number|null {
  const t = parseDate(fromISO); if (t===null) return null;
  return Math.floor((Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()) - t)/dayMs);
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
  for (const i of incidents) {
    if (i.status!=='fixed' && i.status!=='closed') continue;
    const a = parseDate(i.date), b = parseDate(i.resolvedDate);
    if (a!==null && b!==null && b>=a) durations.push((b-a)/dayMs);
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
  model:'model', model_name:'model', llm:'model',
  prompt:'promptSummary', prompt_summary:'promptSummary', input:'promptSummary',
  bad_output:'badOutput', output:'badOutput', actual_output:'badOutput', response:'badOutput',
  expected:'expectedOutput', expected_output:'expectedOutput',
  category:'category', type:'category', failure_type:'category',
  severity:'severity', sev:'severity', priority:'severity',
  users_affected:'usersAffected', users:'usersAffected', affected_users:'usersAffected', impact_users:'usersAffected',
  detected_by:'detectedBy', detection:'detectedBy', source:'detectedBy',
  status:'status', state:'status',
  root_cause:'rootCause', cause:'rootCause',
  fix:'fix', resolution:'fix', remediation:'fix',
  regression_test:'regressionTest', regression:'regressionTest', test_added:'regressionTest',
  resolved_date:'resolvedDate', resolved_at:'resolvedDate', fixed_date:'resolvedDate', closed_date:'resolvedDate',
  action_items:'actionItems', actions:'actionItems', follow_ups:'actionItems',
  link:'link', url:'link', ticket:'link', id:'id', incident_id:'id',
};
function parseActions(v: unknown): ActionItem[] {
  if (Array.isArray(v)) return v.map(a => typeof a==='object' && a!==null
    ? { text:String((a as any).text??(a as any).title??''), due:String((a as any).due??(a as any).due_date??''), done:(a as any).done===true||normYesNo((a as any).done)==='yes' }
    : { text:String(a), due:'', done:false }).filter(a=>a.text);
  if (typeof v==='string' && v.trim()) return v.split(';').map(part=>{
    const [text,due] = part.split('|').map(s=>s.trim());
    return { text:text??'', due:due??'', done:false };
  }).filter(a=>a.text);
  return [];
}
let seq = 0;
export function toIncident(raw: Record<string,unknown>): Incident|null {
  const r: Record<string,unknown> = {};
  for (const [k,v] of Object.entries(raw)) {
    const key = ALIASES[norm(k).replace(/-/g,'_')] ?? k;
    r[key] = v;
  }
  const date = String(r.date??'').slice(0,10);
  if (parseDate(date)===null) return null;
  const users = Number(r.usersAffected);
  return {
    id: String(r.id??'').trim() || `inc-${++seq}-${date}`,
    date, model: String(r.model??'').trim() || 'unknown',
    promptSummary: String(r.promptSummary??''), badOutput: String(r.badOutput??''),
    expectedOutput: String(r.expectedOutput??''),
    category: normCategory(r.category), severity: normSeverity(r.severity),
    usersAffected: Number.isFinite(users) && String(r.usersAffected??'').trim()!=='' ? users : null,
    detectedBy: String(r.detectedBy??''), status: normStatus(r.status),
    rootCause: String(r.rootCause??''), fix: String(r.fix??''),
    regressionTest: normYesNo(r.regressionTest),
    resolvedDate: String(r.resolvedDate??'').slice(0,10),
    actionItems: parseActions(r.actionItems), link: String(r.link??''),
  };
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
export function parseImport(text: string): { incidents: Incident[]; skipped: number } {
  const trimmed = text.trim(); if (!trimmed) return { incidents:[], skipped:0 };
  let raws: unknown[];
  try {
    const parsed = JSON.parse(trimmed);
    raws = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.incidents) ? parsed.incidents : [parsed];
  } catch { raws = parseCSV(trimmed); }
  const incidents: Incident[] = []; let skipped = 0;
  for (const raw of raws) {
    if (typeof raw!=='object' || raw===null) { skipped++; continue; }
    const inc = toIncident(raw as Record<string,unknown>);
    if (inc) incidents.push(inc); else skipped++;
  }
  return { incidents, skipped };
}

// ---------- export (escaped, http/https-only links, secret stripped) ----------
export const safeUrl = (u: string) => /^https?:\/\/[^\s)]+$/i.test(u.trim()) ? u.trim() : '';
export const escMd = (s: string) => s.replace(/\\/g,'\\\\').replace(/([`*_{}[\]()#+\-.!|<>])/g,'\\$1');
export function stripSecret(text: string, secret?: string): string {
  if (!secret || secret.length<4) return text;
  return text.split(secret).join('[redacted-key]');
}
export function postmortem(inc: Incident, now: Date, secret?: string): string {
  const a = analyze(inc, now, new Set());
  const url = safeUrl(inc.link);
  const lines = [
    `# Postmortem — ${escMd(inc.id)} (${inc.date})`, '',
    `- Model: ${escMd(inc.model)}`,
    `- Category: ${inc.category} · Severity: ${inc.severity} · Status: ${inc.status}`,
    `- Users affected: ${inc.usersAffected ?? 'unknown'} · Detected by: ${escMd(inc.detectedBy||'unknown')}`,
    `- Age: ${a.ageDays===null ? 'unknown (future-dated or bad date)' : a.ageDays+' day(s)'}`,
    ...(url ? [`- Link: ${url}`] : []), '',
    `## Prompt summary`, escMd(inc.promptSummary||'(not recorded)'), '',
    `## Bad output`, escMd(inc.badOutput||'(not recorded)'), '',
    `## Expected output`, escMd(inc.expectedOutput||'(not recorded)'), '',
    `## Root cause (human)`, escMd(inc.rootCause||'(not recorded yet)'), '',
    `## Fix`, escMd(inc.fix||'(not recorded yet)'), '',
    `- Regression test added: ${inc.regressionTest}`,
    `- Resolved date: ${inc.resolvedDate||'(not recorded)'}`, '',
    `## Action items`,
    ...(inc.actionItems.length
      ? inc.actionItems.map(x=>`- [${x.done?'x':' '}] ${escMd(x.text)}${x.due?` (due ${x.due})`:''}`)
      : ['- (none recorded)']), '',
    `## Warnings`,
    ...(a.warnings.length ? a.warnings.map(w=>`- ${escMd(w)}`) : ['- None.']), '',
  ];
  return stripSecret(lines.join('\n'), secret);
}
export function summaryMarkdown(incidents: Incident[], now: Date, secret?: string): string {
  const s = summarize(incidents, now);
  const table = (title:string, r:Record<string,number>) =>
    [`## ${title}`, ...Object.entries(r).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`- ${escMd(k)}: ${v}`), ''];
  const lines = [
    `# AI Output Incident Summary (${isoDay(now.getTime())})`, '',
    `- Total incidents: ${s.total}`,
    `- Open critical (sev1/sev2): ${s.openCritical.length}`,
    `- MTTR: ${s.mttrDays===null ? 'unknown (no resolved dates recorded)' : s.mttrDays.toFixed(1)+' day(s) over '+s.mttrCount+' resolved'}`,
    `- Overdue action items: ${s.overdueActionCount}`,
    `- Repeat groups (same category+model ≥2): ${s.repeats.length}`, '',
    ...table('By category', s.byCategory), ...table('By model', s.byModel),
    ...table('By severity', s.bySeverity), ...table('By status', s.byStatus),
    `## Severity-weighted trend by week (sev1=8, sev2=4, sev3=2, sev4=1)`,
    ...(s.trend.length ? s.trend.map(t=>`- Week of ${t.weekStart}: weight ${t.weighted} across ${t.incidents} incident(s)`) : ['- No dated incidents yet.']), '',
  ];
  return stripSecret(lines.join('\n'), secret);
}
export function exportJSON(incidents: Incident[], secret?: string): string {
  return stripSecret(JSON.stringify({ app:'OutputAutopsy', exportedIncidents: incidents }, null, 2), secret);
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
    resolvedDate:'', actionItems:[] as ActionItem[], link:'' };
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
