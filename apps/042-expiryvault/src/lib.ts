// ExpiryVault core — document expiry & renewal vault.
export type Category = 'passport'|'licence'|'permit'|'warranty'|'membership'|'insurance'|'certificate'|'other'|'unknown';
export type DocStatus = 'active'|'renewed'|'archived'|'unknown';
export interface VaultDoc {
  id: string; title: string; category: Category; holder: string;
  issuer: string; last4: string;
  issuedOn: string|null; expiresOn: string|null; lifetime: boolean;
  leadDays: number|null; renewalCost: number|null; currency: string;
  status: DocStatus; supersededBy: string; notes: string;
  checklist: Record<string, boolean>;
  history: { at: string; action: string; detail: string }[];
  sample?: boolean; source: string; checkedAt: string;
}
export const CHECKLIST = ['gather-docs','book-appointment','pay-fee','submit','collect-new'] as const;
export const CHECK_LABELS: Record<string,string> = {'gather-docs':'Gather supporting documents','book-appointment':'Book appointment / start renewal','pay-fee':'Pay renewal fee','submit':'Submit application','collect-new':'Collect / verify new document'};
const DAY = 86400000;
export function todayLocal(now = new Date()): string {
  const p = (n:number)=>String(n).padStart(2,'0');
  return `${now.getFullYear()}-${p(now.getMonth()+1)}-${p(now.getDate())}`;
}
export function parseDate(v: unknown): string|null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') { const ms = v > 1e12 ? v : v*1000; const d = new Date(ms);
    return isNaN(d.getTime()) ? null : todayLocal(d); }
  const s = String(v).trim();
  if (/^(lifetime|never|no expiry|permanent)$/i.test(s)) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) { const d = new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
    return (d.getUTCFullYear()===+m[1]&&d.getUTCMonth()===+m[2]-1&&d.getUTCDate()===+m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : null; }
  m = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);
  if (m) { const d = new Date(Date.UTC(+m[3],+m[2]-1,+m[1]));
    return (d.getUTCFullYear()===+m[3]&&d.getUTCMonth()===+m[2]-1&&d.getUTCDate()===+m[1])
      ? `${m[3]}-${String(+m[2]).padStart(2,'0')}-${String(+m[1]).padStart(2,'0')}` : null; }
  return null;
}
export const isLifetimeText = (v:unknown)=> typeof v==='string' && /^(lifetime|never|no expiry|permanent)$/i.test(v.trim());
const daysBetween = (a:string,b:string)=> Math.round((Date.parse(b)-Date.parse(a))/DAY);
export const addDays = (d:string,n:number)=> new Date(Date.parse(d)+n*DAY).toISOString().slice(0,10);
export function maskNumber(v: unknown): { last4: string; refused: boolean } {
  const s = String(v ?? '').trim();
  if (!s) return { last4:'', refused:false };
  const digits = s.replace(/[\s-]/g,'');
  if (/^\d{13,19}$/.test(digits)) return { last4:'', refused:true };
  if (/^[A-Za-z0-9]{9,}$/.test(digits) && /\d/.test(digits) && /[A-Za-z]/.test(digits)) return { last4:'', refused:true };
  const tail = digits.replace(/^[*•xX]+/,'');
  if (tail.length <= 4) return { last4: tail, refused:false };
  return { last4: tail.slice(-4), refused:false };
}
export function redact(s:string):string{
  return s.replace(/\b(?:\d[ -]?){12,}\d\b/g,'[redacted]').replace(/\b(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b/g,'[redacted]');
}
export const esc = (s:string)=> redact(String(s??'')).replace(/([\\`*_{}[\]()#+\-.!|<>])/g,'\\$1');
export const csvCell = (s:string)=>{ const v=redact(String(s??'')); const g=/^[=+\-@\t]/.test(v)?"'"+v:v; return /[",\n]/.test(g)?'"'+g.replace(/"/g,'""')+'"':g; };
export type State = 'overdue'|'renew-now'|'expiring'|'ok'|'lifetime'|'unknown'|'superseded'|'archived';
export interface Assessment { state: State; renewBy: string|null; daysToExpiry: number|null; daysToRenewBy: number|null; reasons: string[] }
export function assess(d: VaultDoc, today = todayLocal()): Assessment {
  const reasons: string[] = [];
  if (d.status==='archived') return {state:'archived',renewBy:null,daysToExpiry:null,daysToRenewBy:null,reasons:['Archived — excluded']};
  if (d.status==='renewed' || d.supersededBy) return {state:'superseded',renewBy:null,daysToExpiry:null,daysToRenewBy:null,reasons:['Superseded by renewed document — old copy never alerts']};
  if (d.lifetime) return {state:'lifetime',renewBy:null,daysToExpiry:null,daysToRenewBy:null,reasons:['Lifetime / no expiry — never overdue']};
  if (!d.expiresOn) return {state:'unknown',renewBy:null,daysToExpiry:null,daysToRenewBy:null,reasons:['Expiry date unknown — never assumed safe']};
  const lead = d.leadDays ?? 30;
  if (d.leadDays==null) reasons.push('Renewal lead unknown — using 30d default, flagged');
  const renewBy = addDays(d.expiresOn, -lead);
  const dte = daysBetween(today, d.expiresOn), dtr = daysBetween(today, renewBy);
  let state: State;
  if (dte < 0) { state='overdue'; reasons.push(`Expired ${-dte}d ago`); }
  else if (dtr <= 0) { state='renew-now'; reasons.push(`Renew-by ${renewBy} reached, expires in ${dte}d`); }
  else if (dtr <= 30) { state='expiring'; reasons.push(`Renew-by in ${dtr}d (${renewBy})`); }
  else { state='ok'; reasons.push(`Expires in ${dte}d, renew by ${renewBy}`); }
  if (!d.holder) reasons.push('Holder unknown');
  if (d.renewalCost==null) reasons.push('Renewal cost unknown');
  return {state, renewBy, daysToExpiry:dte, daysToRenewBy:dtr, reasons};
}
export function metrics(docs: VaultDoc[], today = todayLocal()) {
  const real = docs.filter(d=>!d.sample);
  if (!real.length) return null;
  const counts: Record<State,number> = {overdue:0,'renew-now':0,expiring:0,ok:0,lifetime:0,unknown:0,superseded:0,archived:0};
  for (const d of real) counts[assess(d,today).state]++;
  return { total: real.length, counts };
}
export function costForecast(docs: VaultDoc[], today = todayLocal()) {
  const byYearCur = new Map<string, number>(); let unknownCost = 0, unknownDate = 0;
  for (const d of docs.filter(x=>!x.sample)) {
    const a = assess(d,today);
    if (['superseded','archived','lifetime'].includes(a.state)) continue;
    if (!d.expiresOn) { unknownDate++; continue; }
    if (d.renewalCost==null) { unknownCost++; continue; }
    const key = `${d.expiresOn.slice(0,4)} ${d.currency||'UNKNOWN'}`;
    byYearCur.set(key, (byYearCur.get(key)??0) + d.renewalCost);
  }
  return { rows: [...byYearCur.entries()].sort().map(([k,total])=>({period:k,total:Math.round(total*100)/100})), unknownCost, unknownDate };
}
export function timeline(docs: VaultDoc[], today = todayLocal()) {
  return docs.filter(d=>!d.sample).map(d=>({doc:d, a:assess(d,today)}))
    .sort((x,y)=> (x.a.renewBy??'9999').localeCompare(y.a.renewBy??'9999'));
}
const ALIASES: Record<string,string[]> = {
  title:['title','name','document','document_name','doc'], category:['category','type','doc_type','kind'],
  holder:['holder','owner','person','member'], issuer:['issuer','authority','provider','issued_by'],
  number:['number','doc_number','document_number','id_number','last4','last_4','masked_number'],
  issuedOn:['issued','issued_on','issue_date','start','start_date','valid_from'],
  expiresOn:['expiry','expires','expires_on','expiry_date','valid_until','valid_to','end','end_date','renewal_date'],
  leadDays:['lead_days','renewal_lead_days','lead','remind_days_before'],
  renewalCost:['cost','renewal_cost','fee','price','amount'], currency:['currency','curr'],
  status:['status','state'], notes:['notes','note','comment'],
};
function pick(row:Record<string,unknown>, field:string): unknown {
  const keys = Object.keys(row);
  for (const a of ALIASES[field]) {
    const k = keys.find(x=>x.toLowerCase().replace(/[\s-]/g,'_')===a);
    if (k && row[k]!=='' && row[k]!=null) return row[k];
  }
  return undefined;
}
const CATS: Record<string,Category> = {passport:'passport',licence:'licence',license:'licence','driving licence':'licence',permit:'permit',warranty:'warranty',membership:'membership',insurance:'insurance',certificate:'certificate',cert:'certificate'};
let seq = 0;
export const uid = ()=> 'd'+Date.now().toString(36)+(seq++).toString(36)+Math.random().toString(36).slice(2,7);
export interface ImportResult { docs: VaultDoc[]; skipped: {row:number;reason:string}[]; refusedNumbers: number }
export function rowsToDocs(rows: Record<string,unknown>[], source='import'): ImportResult {
  const docs: VaultDoc[]=[]; const skipped:{row:number;reason:string}[]=[]; let refusedNumbers=0;
  rows.forEach((row,i)=>{
    if (row && (row as any).sample===true) { skipped.push({row:i+1,reason:'sample row refused'}); return; }
    const clean: Record<string,unknown> = {};
    for (const [k,v] of Object.entries(row||{})) if (!/password|secret|token|api[_-]?key/i.test(k)) clean[k]= typeof v==='string'?redact(v):v;
    const title = String(pick(clean,'title')??'').trim();
    if (!title) { skipped.push({row:i+1,reason:'missing title'}); return; }
    const expRaw = pick(clean,'expiresOn');
    const lifetime = isLifetimeText(expRaw) || (clean as any).lifetime===true;
    const expiresOn = lifetime?null:parseDate(expRaw);
    if (expRaw!=null && expRaw!=='' && !lifetime && !expiresOn) { skipped.push({row:i+1,reason:'impossible expiry date'}); return; }
    const masked = maskNumber(pick(row,'number') ?? ''); // raw: redact() would hide full numbers before refusal check
    if (masked.refused) refusedNumbers++;
    const catRaw = String(pick(clean,'category')??'').trim().toLowerCase();
    const costRaw = pick(clean,'renewalCost');
    const cost = costRaw==null||costRaw===''?null:Number(String(costRaw).replace(/[^0-9.\-]/g,''));
    const leadRaw = pick(clean,'leadDays');
    const lead = leadRaw==null||leadRaw===''?null:parseInt(String(leadRaw),10);
    const stRaw = String(pick(clean,'status')??'active').trim().toLowerCase();
    docs.push({
      id: uid(), title, category: CATS[catRaw] ?? (catRaw?'other':'unknown'),
      holder: String(pick(clean,'holder')??'').trim(), issuer: String(pick(clean,'issuer')??'').trim(),
      last4: masked.last4, issuedOn: parseDate(pick(clean,'issuedOn')), expiresOn, lifetime,
      leadDays: lead!=null && isFinite(lead) && lead>=0 ? lead : null,
      renewalCost: cost!=null && isFinite(cost) && cost>=0 ? cost : null,
      currency: String(pick(clean,'currency')??'').trim().toUpperCase(),
      status: (['active','renewed','archived'].includes(stRaw)?stRaw:'unknown') as DocStatus,
      supersededBy:'', notes: redact(String(pick(clean,'notes')??'')),
      checklist:{}, history:[{at:new Date().toISOString(),action:'imported',detail:source}],
      source, checkedAt: new Date().toISOString(),
    });
  });
  return {docs, skipped, refusedNumbers};
}
export function parseImport(text:string): Record<string,unknown>[] {
  const t = text.replace(/^\uFEFF/,'').trim();
  if (!t) return [];
  if (t.startsWith('{')||t.startsWith('[')) {
    try { const j=JSON.parse(t); const arr=Array.isArray(j)?j:(j.documents??j.docs??j.items??[j]); return arr.filter((x:any)=>x&&typeof x==='object'); }
    catch { return t.split(/\n+/).map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(Boolean) as any; }
  }
  const lines = t.split(/\r?\n/).filter(l=>l.trim());
  if (lines.length<2) return [];
  const delim = lines[0].includes('\t')?'\t':lines[0].includes(';')?';':',';
  const split=(l:string)=>{const out:string[]=[];let cur='',q=false;for(let i=0;i<l.length;i++){const c=l[i];if(q){if(c==='"'){if(l[i+1]==='"'){cur+='"';i++}else q=false}else cur+=c}else if(c==='"')q=true;else if(c===delim){out.push(cur);cur=''}else cur+=c}out.push(cur);return out.map(s=>s.trim())};
  const head = split(lines[0]);
  return lines.slice(1).map(l=>{const cells=split(l);const o:Record<string,unknown>={};head.forEach((h,i)=>o[h]=cells[i]??'');return o});
}
export const dedupeKey = (d:VaultDoc)=> [d.title.toLowerCase(),d.holder.toLowerCase(),d.expiresOn??(d.lifetime?'lifetime':'unknown'),d.last4].join('|');
export function mergeImport(existing:VaultDoc[], incoming:VaultDoc[]) {
  const byKey = new Map(existing.filter(d=>!d.sample).map(d=>[dedupeKey(d),d]));
  let added=0, updated=0;
  const out = existing.filter(d=>!d.sample);
  for (const inc of incoming) {
    const cur = byKey.get(dedupeKey(inc));
    if (cur) { Object.assign(cur, {...inc, id:cur.id, checklist:cur.checklist, history:cur.history, supersededBy:cur.supersededBy}); updated++; }
    else { out.push(inc); byKey.set(dedupeKey(inc),inc); added++; }
  }
  return {docs:out, added, updated};
}
export function renewDoc(old:VaultDoc, newExpiry:string, cost:number|null): {oldDoc:VaultDoc; newDoc:VaultDoc} {
  const nd: VaultDoc = {...old, id:uid(), expiresOn:newExpiry, lifetime:false, status:'active', supersededBy:'',
    renewalCost: cost ?? old.renewalCost, checklist:{}, sample:false,
    history:[...old.history,{at:new Date().toISOString(),action:'renewed',detail:`new expiry ${newExpiry}`}],
    checkedAt:new Date().toISOString()};
  const od: VaultDoc = {...old, status:'renewed', supersededBy:nd.id,
    history:[...old.history,{at:new Date().toISOString(),action:'superseded',detail:`by ${nd.id}`}]};
  return {oldDoc:od, newDoc:nd};
}
const icsEsc=(s:string)=>redact(s).replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\n/g,'\\n');
function fold(line:string):string{const out:string[]=[];let s=line;while(s.length>73){out.push(s.slice(0,73));s=' '+s.slice(73)}out.push(s);return out.join('\r\n')}
export function toIcs(docs:VaultDoc[], today=todayLocal()): {ics:string; included:number; excluded:number} {
  const ev:string[]=[]; let excluded=0;
  for (const d of docs.filter(x=>!x.sample)) {
    const a=assess(d,today);
    if (!a.renewBy || ['superseded','archived','lifetime','unknown'].includes(a.state)) { excluded++; continue; }
    ev.push(['BEGIN:VEVENT',`UID:${d.id}@expiryvault`,`DTSTAMP:${today.replace(/-/g,'')}T000000Z`,
      `DTSTART;VALUE=DATE:${a.renewBy.replace(/-/g,'')}`,
      `SUMMARY:${icsEsc('Renew: '+d.title+(d.holder?` (${d.holder})`:''))}`,
      `DESCRIPTION:${icsEsc(`Expires ${d.expiresOn}. Renew-by ${a.renewBy}.`+(d.last4?` Doc ending ${d.last4}.`:''))}`,
      'BEGIN:VALARM','TRIGGER:-P7D','ACTION:DISPLAY',`DESCRIPTION:${icsEsc('Renew '+d.title)}`,'END:VALARM','END:VEVENT'].map(fold).join('\r\n'));
  }
  return {ics:['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//ExpiryVault//EN',...ev,'END:VCALENDAR'].join('\r\n'), included:ev.length, excluded};
}
export function toMarkdown(docs:VaultDoc[], today=todayLocal()):string{
  const real=docs.filter(d=>!d.sample); const f=costForecast(docs,today);
  const lines=[`# ExpiryVault — renewal plan (${today})`,''];
  for (const {doc:d,a} of timeline(docs,today))
    lines.push(`- **${esc(d.title)}** (${esc(d.category)})${d.holder?` — ${esc(d.holder)}`:''}${d.last4?` ····${esc(d.last4)}`:''}: ${a.state}${a.renewBy?`, renew by ${a.renewBy}`:''}${d.expiresOn?`, expires ${d.expiresOn}`:''}${d.renewalCost!=null?`, ${d.currency||'UNKNOWN'} ${d.renewalCost}`:', cost unknown'}`);
  lines.push('','## Cost forecast');
  for (const r of f.rows) lines.push(`- ${r.period}: ${r.total}`);
  if (f.unknownCost) lines.push(`- Unknown cost: ${f.unknownCost} document(s) — excluded, never zeroed`);
  if (f.unknownDate) lines.push(`- Unknown expiry: ${f.unknownDate} document(s)`);
  if (!real.length) lines.push('No real documents yet.');
  return lines.join('\n');
}
export function toCsv(docs:VaultDoc[], today=todayLocal()):string{
  const head='title,category,holder,last4,expires_on,renew_by,state,renewal_cost,currency';
  const rows=timeline(docs,today).map(({doc:d,a})=>[d.title,d.category,d.holder,d.last4,d.expiresOn??'',a.renewBy??'',a.state,d.renewalCost??'',d.currency].map(x=>csvCell(String(x))).join(','));
  return [head,...rows].join('\n');
}
export function backup(docs:VaultDoc[]):string{
  return JSON.stringify({app:'expiryvault',version:1,exportedAt:new Date().toISOString(),documents:docs.filter(d=>!d.sample)},null,2);
}
export function restore(text:string): VaultDoc[] {
  const j=JSON.parse(text); const arr=Array.isArray(j)?j:(j.documents??[]);
  const {docs}=rowsToDocs(arr.map((d:any)=>({...d, number:d.last4??'', expiresOn:d.lifetime?'lifetime':d.expiresOn, leadDays:d.leadDays, renewalCost:d.renewalCost})),'restore');
  return docs.map((d,i)=>{const src=arr[i]??{};return {...d,id:String(src.id||d.id),checklist:typeof src.checklist==='object'&&src.checklist?src.checklist:{},
    history:Array.isArray(src.history)?src.history.slice(0,50):d.history,supersededBy:String(src.supersededBy??''),sample:false}});
}
export function sampleDocs(today=todayLocal()):VaultDoc[]{
  const mk=(p:Partial<VaultDoc>):VaultDoc=>({id:uid(),title:'',category:'other',holder:'',issuer:'',last4:'',issuedOn:null,expiresOn:null,lifetime:false,leadDays:60,renewalCost:null,currency:'INR',status:'active',supersededBy:'',notes:'',checklist:{},history:[],sample:true,source:'SAMPLE',checkedAt:new Date().toISOString(),...p});
  return [
    mk({title:'SAMPLE Passport',category:'passport',holder:'Sample Holder',last4:'4821',expiresOn:addDays(today,45),leadDays:90,renewalCost:1500}),
    mk({title:'SAMPLE Driving Licence',category:'licence',holder:'Sample Holder',last4:'9034',expiresOn:addDays(today,-10),leadDays:30,renewalCost:400}),
    mk({title:'SAMPLE Gym Membership',category:'membership',holder:'Sample Holder',expiresOn:addDays(today,200),leadDays:14,renewalCost:12000}),
    mk({title:'SAMPLE Lifetime Warranty',category:'warranty',holder:'Sample Holder',lifetime:true,renewalCost:null}),
    mk({title:'SAMPLE Permit (date unknown)',category:'permit',holder:'Sample Holder',expiresOn:null,leadDays:null,renewalCost:null}),
  ];
}
