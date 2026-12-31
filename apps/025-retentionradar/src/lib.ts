// RetentionRadar core — pure, deterministic, no network, no AI calls.
// Delete-by = collectedDate + retentionDays. A legal hold ALWAYS pauses
// deletion: overdue + held = hold-protected, never delete-now.
export interface RecordSet {
  id: string; system: string; category: string; owner: string;
  legalBasis: string; collectedDate: string; retentionDays: number;
  records: number; sensitivity: 'low'|'medium'|'high'|'special';
  legalHold: boolean; holdReason: string; holdSince: string;
  disposed: boolean;
}
export interface Disposal {
  id: string; recordId: string; date: string; method: string;
  actor: string; recordsDestroyed: number; certificate: string; note: string;
}
export type Status = 'delete-now'|'hold-protected'|'due-soon'|'active'|'disposed'|'invalid';
export interface Finding { severity:'critical'|'high'|'medium'|'low'; code:string; recordId:string; message:string }

const DAY = 86400000;
export const parseDate = (s: unknown): number | null => {
  if (typeof s !== 'string') return null;
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2]-1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear()!==+m[1] || d.getUTCMonth()!==+m[2]-1 || d.getUTCDate()!==+m[3]) return null;
  return t;
};
export const isoDay = (t:number) => new Date(t).toISOString().slice(0,10);
export const todayUtc = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

export function deleteBy(r: RecordSet): number | null {
  const c = parseDate(r.collectedDate);
  if (c === null || !Number.isFinite(r.retentionDays) || r.retentionDays < 0) return null;
  return c + Math.floor(r.retentionDays) * DAY;
}
export function statusOf(r: RecordSet, today = todayUtc()): Status {
  const db = deleteBy(r);
  if (db === null) return 'invalid';
  if (r.disposed) return 'disposed';
  if (today > db) return r.legalHold ? 'hold-protected' : 'delete-now';
  if (db - today <= 30*DAY) return 'due-soon';
  return 'active';
}
export function daysOverdue(r: RecordSet, today = todayUtc()): number {
  const db = deleteBy(r); if (db===null) return 0;
  return Math.max(0, Math.floor((today-db)/DAY));
}

export function findings(records: RecordSet[], disposals: Disposal[], today = todayUtc()): Finding[] {
  const out: Finding[] = [];
  const byId = new Map(records.map(r=>[r.id,r]));
  for (const r of records) {
    const st = statusOf(r, today); const od = daysOverdue(r, today);
    const name = `${r.system} / ${r.category}`;
    if (st==='invalid') out.push({severity:'high',code:'INVALID',recordId:r.id,message:`${name}: collected date or retention period is invalid — delete-by cannot be calculated, so nothing is assumed safe.`});
    if (st==='delete-now') out.push({severity:(r.sensitivity==='high'||r.sensitivity==='special')?'critical':'high',code:'DELETE_NOW',recordId:r.id,message:`${name}: ${od}d past delete-by (${isoDay(deleteBy(r)!)}), ${r.records.toLocaleString()} records, no legal hold — delete now.`});
    if (st==='hold-protected') out.push({severity:'medium',code:'HOLD_CONFLICT',recordId:r.id,message:`${name}: ${od}d past delete-by BUT under legal hold — must NOT be deleted until the hold is released.`});
    if (st==='due-soon') out.push({severity:'low',code:'DUE_SOON',recordId:r.id,message:`${name}: delete-by ${isoDay(deleteBy(r)!)} is within 30 days — schedule disposal.`});
    if (r.legalHold && !r.holdReason.trim()) out.push({severity:'high',code:'HOLD_NO_REASON',recordId:r.id,message:`${name}: legal hold has no reason/matter recorded — an undocumented hold is not defensible.`});
    if (r.legalHold && r.holdSince) { const hs=parseDate(r.holdSince); if (hs!==null && today-hs>365*DAY) out.push({severity:'medium',code:'HOLD_STALE',recordId:r.id,message:`${name}: legal hold is over a year old (${r.holdSince}) — re-confirm it is still required.`}); }
    if (!r.owner.trim() && st!=='disposed') out.push({severity:'medium',code:'NO_OWNER',recordId:r.id,message:`${name}: no owner accountable for deletion.`});
    if (!r.legalBasis.trim() && st!=='disposed') out.push({severity:'medium',code:'NO_LEGAL_BASIS',recordId:r.id,message:`${name}: no legal basis recorded for keeping this data.`});
    const c = parseDate(r.collectedDate);
    if (c!==null && c>today) out.push({severity:'medium',code:'FUTURE_COLLECTED',recordId:r.id,message:`${name}: collected date ${r.collectedDate} is in the future — check the source data.`});
    if (r.disposed && r.legalHold) out.push({severity:'critical',code:'DISPOSED_UNDER_HOLD',recordId:r.id,message:`${name}: marked disposed while under legal hold — investigate immediately.`});
  }
  for (const d of disposals) {
    const r = byId.get(d.recordId);
    if (!r) { out.push({severity:'medium',code:'DISPOSAL_ORPHAN',recordId:d.recordId,message:`Disposal ${d.id} references unknown record set ${d.recordId}.`}); continue; }
    if (r.legalHold) out.push({severity:'critical',code:'DISPOSED_UNDER_HOLD',recordId:r.id,message:`Disposal logged ${d.date} for ${r.system} / ${r.category} which is under legal hold.`});
    if (d.recordsDestroyed > r.records) out.push({severity:'medium',code:'DISPOSAL_OVERCOUNT',recordId:r.id,message:`Disposal for ${r.system} claims ${d.recordsDestroyed.toLocaleString()} destroyed but inventory holds ${r.records.toLocaleString()}.`});
    if (!d.actor.trim() || !d.method.trim()) out.push({severity:'low',code:'DISPOSAL_INCOMPLETE',recordId:r.id,message:`Disposal for ${r.system} is missing actor or method — weak evidence.`});
  }
  const rank = {critical:0,high:1,medium:2,low:3};
  return out.sort((a,b)=>rank[a.severity]-rank[b.severity]);
}

export function canDispose(r: RecordSet, today = todayUtc()): {ok:boolean; reason:string} {
  if (r.legalHold) return {ok:false, reason:'Under legal hold — deletion is paused until the hold is released.'};
  if (r.disposed) return {ok:false, reason:'Already disposed.'};
  if (statusOf(r,today)==='invalid') return {ok:false, reason:'Delete-by cannot be calculated — fix the dates first.'};
  return {ok:true, reason: statusOf(r,today)==='delete-now' ? 'Past delete-by, no hold.' : 'Before delete-by — early disposal, note the justification.'};
}

export function summary(records: RecordSet[], today = todayUtc()) {
  const s = {total:records.length, deleteNow:0, holdProtected:0, dueSoon:0, active:0, disposed:0, invalid:0, recordsOverdue:0, recordsHeld:0};
  for (const r of records) {
    const st = statusOf(r,today);
    if (st==='delete-now'){s.deleteNow++; s.recordsOverdue+=Math.max(0,r.records||0);}
    else if (st==='hold-protected'){s.holdProtected++; s.recordsHeld+=Math.max(0,r.records||0);}
    else if (st==='due-soon') s.dueSoon++;
    else if (st==='active') s.active++;
    else if (st==='disposed') s.disposed++;
    else s.invalid++;
  }
  return s;
}

const SENS = ['low','medium','high','special'];
function cleanRecord(raw: any, i:number): RecordSet | null {
  if (!raw || typeof raw!=='object') return null;
  const system = String(raw.system ?? '').trim().slice(0,120);
  const category = String(raw.category ?? '').trim().slice(0,120);
  if (!system || !category) return null;
  const retentionDays = Number(raw.retentionDays ?? raw.retention_days);
  const records = Number(raw.records ?? 0);
  const hold = raw.legalHold===true || /^(true|yes|1|hold)$/i.test(String(raw.legalHold ?? raw.legal_hold ?? ''));
  return {
    id: String(raw.id ?? `imp-${i}-${system}`).trim().slice(0,80) || `imp-${i}`,
    system, category,
    owner: String(raw.owner ?? '').trim().slice(0,80),
    legalBasis: String(raw.legalBasis ?? raw.legal_basis ?? '').trim().slice(0,120),
    collectedDate: String(raw.collectedDate ?? raw.collected_date ?? '').trim().slice(0,10),
    retentionDays: Number.isFinite(retentionDays) ? Math.max(0, Math.floor(retentionDays)) : -1,
    records: Number.isFinite(records) ? Math.max(0, Math.floor(records)) : 0,
    sensitivity: SENS.includes(String(raw.sensitivity).toLowerCase()) ? String(raw.sensitivity).toLowerCase() as any : 'medium',
    legalHold: hold,
    holdReason: String(raw.holdReason ?? raw.hold_reason ?? '').trim().slice(0,200),
    holdSince: String(raw.holdSince ?? raw.hold_since ?? '').trim().slice(0,10),
    disposed: raw.disposed===true || /^(true|yes|1)$/i.test(String(raw.disposed ?? '')),
  };
}
export function parseImport(text:string): {records:RecordSet[]; skipped:number} {
  const t = text.trim(); if (!t) return {records:[],skipped:0};
  let rows:any[] = [];
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t); rows = Array.isArray(j) ? j : (j.records ?? []);
    if (!Array.isArray(rows)) throw new Error('JSON must be an array or {records:[...]}');
  } else {
    const lines = splitCsv(t); if (lines.length<2) return {records:[],skipped:0};
    const head = lines[0].map(h=>h.trim());
    rows = lines.slice(1).filter(l=>!(l.length===1 && !l[0].trim())).map(l=>Object.fromEntries(head.map((h,i)=>[h,l[i]??''])));
  }
  const seen = new Set<string>(); const out:RecordSet[]=[]; let skipped=0;
  rows.slice(0,5000).forEach((raw,i)=>{
    const r = cleanRecord(raw,i);
    if (!r || seen.has(r.id)) { skipped++; return; }
    seen.add(r.id); out.push(r);
  });
  return {records:out, skipped: skipped + Math.max(0, rows.length-5000)};
}
export function splitCsv(text:string): string[][] {
  const rows:string[][]=[]; let row:string[]=[], cell='', q=false;
  for (let i=0;i<text.length;i++){ const c=text[i];
    if (q){ if(c==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=c; }
    else if (c==='"') q=true;
    else if (c===','){row.push(cell);cell='';}
    else if (c==='\n'){row.push(cell);rows.push(row);row=[];cell='';}
    else if (c!=='\r') cell+=c;
  }
  row.push(cell); rows.push(row); return rows;
}
const guard = (v:string) => /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
const csvCell = (v:unknown) => { const s=guard(String(v??'')); return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s; };
export function auditCsv(records:RecordSet[], disposals:Disposal[], today=todayUtc()): string {
  const head = ['id','system','category','owner','legalBasis','collectedDate','retentionDays','deleteBy','status','daysOverdue','records','sensitivity','legalHold','holdReason','disposals'];
  const lines=[head.join(',')];
  for (const r of records) {
    const db=deleteBy(r);
    lines.push([r.id,r.system,r.category,r.owner,r.legalBasis,r.collectedDate,r.retentionDays,db===null?'unknown':isoDay(db),statusOf(r,today),daysOverdue(r,today),r.records,r.sensitivity,r.legalHold?'yes':'no',r.holdReason,disposals.filter(d=>d.recordId===r.id).length].map(csvCell).join(','));
  }
  return lines.join('\n');
}

export function sampleData(today=todayUtc()): {records:RecordSet[]; disposals:Disposal[]} {
  const d=(off:number)=>isoDay(today+off*DAY);
  const records:RecordSet[]=[
    {id:'crm-leads',system:'CRM (SAMPLE)',category:'Old marketing leads',owner:'Growth',legalBasis:'Consent',collectedDate:d(-900),retentionDays:730,records:18400,sensitivity:'medium',legalHold:false,holdReason:'',holdSince:'',disposed:false},
    {id:'hr-applicants',system:'HR ATS (SAMPLE)',category:'Rejected applicants',owner:'People',legalBasis:'Legitimate interest',collectedDate:d(-500),retentionDays:365,records:3200,sensitivity:'high',legalHold:true,holdReason:'Employment tribunal matter ET-2026-114',holdSince:d(-60),disposed:false},
    {id:'support-chats',system:'Support desk (SAMPLE)',category:'Chat transcripts',owner:'Support',legalBasis:'Contract',collectedDate:d(-340),retentionDays:365,records:92100,sensitivity:'medium',legalHold:false,holdReason:'',holdSince:'',disposed:false},
    {id:'billing',system:'Billing (SAMPLE)',category:'Invoices',owner:'Finance',legalBasis:'Legal obligation (tax)',collectedDate:d(-1000),retentionDays:2555,records:54000,sensitivity:'high',legalHold:false,holdReason:'',holdSince:'',disposed:false},
    {id:'old-backups',system:'Backups (SAMPLE)',category:'Legacy DB snapshots',owner:'',legalBasis:'',collectedDate:d(-1400),retentionDays:365,records:42,sensitivity:'special',legalHold:false,holdReason:'',holdSince:'',disposed:false},
  ];
  const disposals:Disposal[]=[{id:'disp-1',recordId:'crm-leads',date:d(-200),method:'Crypto-shredding',actor:'IT Ops',recordsDestroyed:1200,certificate:'CERT-2026-08',note:'Partial purge of unsubscribed leads'}];
  return {records,disposals};
}
