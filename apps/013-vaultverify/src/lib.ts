export interface Job { id:string; name:string; source:string; schedule:string; retentionDays:number; lastSuccess:string; owner:string; rtoTargetMin:number; rpoTargetMin:number; sample?:boolean }
export interface Drill { id:string; jobId:string; date:string; result:'pass'|'fail'|'partial'; rtoActualMin:number; rpoActualMin:number; checksumOk:boolean|null; notes:string; sample?:boolean }
export const uid=()=>Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4);

/** Local calendar date as YYYY-MM-DD (not UTC — avoids off-by-one near midnight). */
export function localDateISO(d=new Date()){const p=(n:number)=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;}
export function daysAgoISO(n:number,now=new Date()){const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()-n);return localDateISO(d);}
/** Parse a YYYY-MM-DD calendar date; null if malformed or impossible (e.g. 2026-02-31). */
export function parseDateOnly(iso:string):Date|null{
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec((iso||'').trim());if(!m)return null;
  const d=new Date(+m[1],+m[2]-1,+m[3]);
  return d.getFullYear()===+m[1]&&d.getMonth()===+m[2]-1&&d.getDate()===+m[3]?d:null;
}
/** Whole calendar days from iso to today; null when iso is not a real date. Negative = future. */
export function daysSince(iso:string,now=new Date()):number|null{
  const d=parseDateOnly(iso);if(!d)return null;
  const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  return Math.round((today.getTime()-d.getTime())/86400000);
}
export function relativeDays(iso:string,now=new Date()):string{
  const n=daysSince(iso,now);if(n===null)return 'invalid date';
  if(n===0)return 'today';if(n===1)return 'yesterday';if(n>1)return `${n}d ago`;
  return n===-1?'tomorrow':`in ${-n}d (future)`;
}
/** How old the last backup success may be before it is a gap, given the schedule. */
export function scheduleGraceDays(schedule:string):number{
  const s=(schedule||'').toLowerCase();
  if(/hour/.test(s))return 1;
  if(/week/.test(s))return 8;
  if(/month/.test(s))return 32;
  return 2; // daily / unknown
}
export function humanMinutes(m:number):string{
  if(!Number.isFinite(m))return '—';
  if(m<60)return `${m}m`;
  if(m<1440){const h=Math.floor(m/60),r=m%60;return r?`${h}h ${r}m`:`${h}h`;}
  const d=Math.floor(m/1440),h=Math.round((m%1440)/60);return h?`${d}d ${h}h`:`${d}d`;
}
export function formatBytes(n:number):string{
  if(!Number.isFinite(n)||n<0)return '—';
  if(n<1024)return `${n} B`;
  const u=['KB','MB','GB','TB'];let v=n/1024,i=0;while(v>=1024&&i<u.length-1){v/=1024;i++;}
  return `${v>=100?v.toFixed(0):v.toFixed(1)} ${u[i]}`;
}
export const normalizeHash=(s:string)=>(s||'').replace(/\s+/g,'').toLowerCase();
export const isSha256Hex=(s:string)=>/^[0-9a-f]{64}$/.test(normalizeHash(s));
export const formatElapsed=(sec:number)=>{const s=Math.max(0,Math.floor(sec));const p=(n:number)=>String(n).padStart(2,'0');return `${p(Math.floor(s/3600))}:${p(Math.floor(s%3600/60))}:${p(s%60)}`;};
/** Timer seconds → RTO minutes, rounded up (conservative), at least 1. */
export const elapsedToRtoMin=(sec:number)=>Math.max(1,Math.ceil(sec/60));

export const LIMITS={retentionDays:[1,3650],rtoTargetMin:[1,10080],rpoTargetMin:[1,43200],rtoActualMin:[0,10080],rpoActualMin:[0,43200]} as const;
function numError(label:string,v:number,[lo,hi]:readonly[number,number]):string|null{
  if(!Number.isFinite(v))return `${label} must be a number.`;
  if(v<lo||v>hi)return `${label} must be between ${lo} and ${hi}.`;
  return null;
}
export function validateJobInput(f:{name:string;source:string;retentionDays:number;rtoTargetMin:number;rpoTargetMin:number;lastSuccess?:string},existing:Job[]=[],now=new Date()):string[]{
  const e:string[]=[];
  if(!f.name.trim())e.push('Job name is required.');
  else if(existing.some(j=>j.name.trim().toLowerCase()===f.name.trim().toLowerCase()))e.push(`A job named “${f.name.trim()}” already exists.`);
  if(!f.source.trim())e.push('Source / system is required (where the backup comes from).');
  for(const [label,v,lim] of [['Retention days',f.retentionDays,LIMITS.retentionDays],['RTO target (min)',f.rtoTargetMin,LIMITS.rtoTargetMin],['RPO target (min)',f.rpoTargetMin,LIMITS.rpoTargetMin]] as const){
    const err=numError(label,v,lim);if(err)e.push(err);
  }
  if(f.lastSuccess!==undefined&&f.lastSuccess!==''){
    const n=daysSince(f.lastSuccess,now);
    if(n===null)e.push('Last backup success must be a real date (YYYY-MM-DD).');
    else if(n<0)e.push('Last backup success cannot be in the future.');
  }
  return e;
}
export function validateDrillInput(d:{jobId:string;result:string;rtoActualMin:number;rpoActualMin:number},jobs:Job[]):string[]{
  const e:string[]=[];
  if(!d.jobId)e.push('Select which job this drill restored.');
  else if(!jobs.some(j=>j.id===d.jobId))e.push('That job no longer exists — pick another.');
  if(!['pass','partial','fail'].includes(d.result))e.push('Result must be pass, partial or fail.');
  for(const [label,v,lim] of [['RTO actual (min)',d.rtoActualMin,LIMITS.rtoActualMin],['RPO actual (min)',d.rpoActualMin,LIMITS.rpoActualMin]] as const){
    const err=numError(label,v,lim);if(err)e.push(err);
  }
  return e;
}

export function coverage(jobs:Job[],drills:Drill[],now=new Date()){
  const rows=jobs.map(j=>{
    const ds=drills.filter(d=>d.jobId===j.id).sort((a,b)=>b.date.localeCompare(a.date));
    const last=ds[0];
    const untestedDays=last?daysSince(last.date,now):null;
    const backupAge=daysSince(j.lastSuccess,now);
    const gaps:string[]=[];
    if(backupAge===null)gaps.push('last backup success date is invalid');
    else if(backupAge<0)gaps.push('last backup success is in the future — check the date');
    else if(backupAge>scheduleGraceDays(j.schedule))gaps.push(`last backup success ${backupAge}d ago (schedule: ${j.schedule||'daily'})`);
    if(!Number.isFinite(j.rtoTargetMin)||j.rtoTargetMin<=0)gaps.push('RTO target missing or invalid');
    if(!Number.isFinite(j.rpoTargetMin)||j.rpoTargetMin<=0)gaps.push('RPO target missing or invalid');
    if(!last)gaps.push('never restore-tested');
    else{
      if(untestedDays===null)gaps.push('last drill date is invalid');
      else if(untestedDays<0)gaps.push('last drill date is in the future — check the date');
      else if(untestedDays>30)gaps.push(`untested ${untestedDays}d (>30)`);
      if(last.result==='fail')gaps.push('last drill FAILED');
      else if(last.result==='partial')gaps.push('last drill only partial — not a full restore');
      if(last.checksumOk===false)gaps.push('checksum mismatch');
      else if(last.checksumOk===null)gaps.push('checksum not verified in last drill');
      if(Number.isFinite(last.rtoActualMin)&&last.rtoActualMin>j.rtoTargetMin)gaps.push(`RTO ${humanMinutes(last.rtoActualMin)} > target ${humanMinutes(j.rtoTargetMin)}`);
      if(Number.isFinite(last.rpoActualMin)&&last.rpoActualMin>j.rpoTargetMin)gaps.push(`RPO ${humanMinutes(last.rpoActualMin)} > target ${humanMinutes(j.rpoTargetMin)}`);
    }
    // Verified means exactly what the banner promises: a recent, passing,
    // checksum-proved restore with no other gap.
    const verified=!!last&&last.result==='pass'&&last.checksumOk===true&&untestedDays!==null&&untestedDays>=0&&untestedDays<=30&&gaps.length===0;
    return {job:j,last,untestedDays,backupAge,gaps,verified};
  });
  const verified=rows.filter(r=>r.verified).length;
  return {rows,verified,total:jobs.length,pct:jobs.length?Math.round(verified/jobs.length*100):0,
    findings:rows.flatMap(r=>r.gaps.map(g=>({job:r.job.name,gap:g,sample:!!r.job.sample})))};
}
export async function sha256Hex(buf:ArrayBuffer){
  if(!globalThis.crypto?.subtle)throw new Error('SHA-256 is not available in this browser context (needs a secure context).');
  const h=await crypto.subtle.digest('SHA-256',buf);
  return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join('');
}

/** RFC-4180-style CSV rows: quoted fields, commas/quotes/newlines inside quotes, BOM, CRLF. */
export function parseCsvRows(text:string):string[][]{
  const rows:string[][]=[];let row:string[]=[],cur='',q=false;
  const s=text.replace(/^\uFEFF/,'');
  for(let i=0;i<s.length;i++){const c=s[i];
    if(q){if(c==='"'){if(s[i+1]==='"'){cur+='"';i++;}else q=false;}else cur+=c;}
    else if(c==='"'&&cur==='')q=true;
    else if(c===','){row.push(cur);cur='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;row.push(cur);cur='';rows.push(row);row=[];}
    else cur+=c;
  }
  if(cur!==''||row.length){row.push(cur);rows.push(row);}
  return rows.filter(r=>r.some(c=>c.trim()!==''));
}
export function parseCsvDetailed(text:string,now=new Date()):{jobs:Job[];errors:string[]}{
  const rows=parseCsvRows(text);const errors:string[]=[];
  if(rows.length<2)return {jobs:[],errors:['CSV needs a header row plus at least one job row.']};
  const head=rows[0].map(h=>h.toLowerCase().replace(/[\s_-]+/g,''));
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  if(ix('name','job')<0)return {jobs:[],errors:['CSV header must include a “name” column.']};
  const jobs:Job[]=[];
  rows.slice(1).forEach((c,idx)=>{
    const line=idx+2;const g=(...n:string[])=>{const i=ix(...n);return i>=0?(c[i]||'').trim():'';};
    const name=g('name','job');if(!name){errors.push(`Row ${line}: skipped — no name.`);return;}
    const num=(label:string,raw:string,def:number,lim:readonly[number,number])=>{
      if(raw==='')return def;const v=Number(raw);
      if(!Number.isFinite(v)||v<lim[0]||v>lim[1]){errors.push(`Row ${line} (${name}): ${label} “${raw}” invalid — used ${def}.`);return def;}
      return v;
    };
    let lastSuccess=g('lastsuccess')||localDateISO(now);
    const age=daysSince(lastSuccess,now);
    if(age===null||age<0){errors.push(`Row ${line} (${name}): last success “${lastSuccess}” invalid/future — used today.`);lastSuccess=localDateISO(now);}
    jobs.push({id:uid(),name,source:g('source','system'),schedule:g('schedule')||'daily',
      retentionDays:num('retention days',g('retentiondays','retention'),30,LIMITS.retentionDays),
      lastSuccess,owner:g('owner'),
      rtoTargetMin:num('RTO target',g('rtotargetmin','rto'),240,LIMITS.rtoTargetMin),
      rpoTargetMin:num('RPO target',g('rpotargetmin','rpo'),1440,LIMITS.rpoTargetMin)});
  });
  return {jobs,errors};
}
export function parseCsv(text:string):Job[]{return parseCsvDetailed(text).jobs;}
export const csvSafe=(s:string)=>/^[=+\-@\t\r]/.test(s)?"'"+s:s;
const csvCell=(x:unknown)=>{const s=csvSafe(String(x??''));return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;};
export function exportCsv(jobs:Job[],drills:Drill[],now=new Date()){
  const cov=coverage(jobs,drills,now);
  return ['job,sample,source,owner,last_success,last_drill,result,rto_actual_min,rto_target_min,rpo_actual_min,rpo_target_min,gaps',
   ...cov.rows.map(r=>[r.job.name,r.job.sample?'SAMPLE':'',r.job.source,r.job.owner,r.job.lastSuccess,r.last?.date||'never',r.last?.result||'',r.last?.rtoActualMin??'',r.job.rtoTargetMin,r.last?.rpoActualMin??'',r.job.rpoTargetMin,r.gaps.join('; ')].map(csvCell).join(','))].join('\n');
}

/* Sample data is generated relative to today and re-dated on every load, so it
   never goes stale in localStorage and always shows the intended story:
   one verified job, one failing/overdue job, one never-tested weekly job. */
const SAMPLE_JOB_OFFSETS:Record<string,number>={j1:0,j2:1,j3:6};
const SAMPLE_DRILL_OFFSETS:Record<string,number>={d1:9,d2:47};
export function makeSampleJobs(now=new Date()):Job[]{return [
 {id:'j1',name:'Postgres prod nightly',source:'db-prod-1',schedule:'daily 02:00',retentionDays:35,lastSuccess:daysAgoISO(0,now),owner:'Platform',rtoTargetMin:240,rpoTargetMin:1440,sample:true},
 {id:'j2',name:'File server snapshot',source:'fs-01',schedule:'daily 01:00',retentionDays:14,lastSuccess:daysAgoISO(1,now),owner:'IT Ops',rtoTargetMin:480,rpoTargetMin:1440,sample:true},
 {id:'j3',name:'CRM SaaS export',source:'CRM cloud',schedule:'weekly',retentionDays:90,lastSuccess:daysAgoISO(6,now),owner:'Sales Ops',rtoTargetMin:1440,rpoTargetMin:10080,sample:true}];}
export function makeSampleDrills(now=new Date()):Drill[]{return [
 {id:'d1',jobId:'j1',date:daysAgoISO(9,now),result:'pass',rtoActualMin:96,rpoActualMin:720,checksumOk:true,notes:'Restored to staging, row counts matched.',sample:true},
 {id:'d2',jobId:'j2',date:daysAgoISO(47,now),result:'partial',rtoActualMin:610,rpoActualMin:1500,checksumOk:false,notes:'2 folders checksum mismatch.',sample:true}];}
export const sampleJobs:Job[]=makeSampleJobs();
export const sampleDrills:Drill[]=makeSampleDrills();
/** Re-date stored SAMPLE rows relative to today; real user rows are untouched. */
export function refreshSampleDates(jobs:Job[],drills:Drill[],now=new Date()):{jobs:Job[];drills:Drill[]}{
  return {
    jobs:jobs.map(j=>j.sample&&j.id in SAMPLE_JOB_OFFSETS?{...j,lastSuccess:daysAgoISO(SAMPLE_JOB_OFFSETS[j.id],now)}:j),
    drills:drills.map(d=>d.sample&&d.id in SAMPLE_DRILL_OFFSETS?{...d,date:daysAgoISO(SAMPLE_DRILL_OFFSETS[d.id],now)}:d),
  };
}
/** Validate a JSON backup before it replaces local data. Throws with a plain reason. */
export function validateImportedData(raw:unknown):{jobs:Job[];drills:Drill[]}{
  if(!raw||typeof raw!=='object')throw new Error('That file is not a VaultVerify JSON backup.');
  const {jobs,drills}=raw as {jobs?:unknown;drills?:unknown};
  if(!Array.isArray(jobs)||!Array.isArray(drills))throw new Error('Backup must contain “jobs” and “drills” lists.');
  const str=(v:unknown)=>typeof v==='string'?v:'';
  const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:NaN;
  const cleanJobs:Job[]=jobs.map((j:any,i:number)=>{
    if(!j||typeof j!=='object'||!str(j.name).trim())throw new Error(`Job #${i+1} in the backup has no name — nothing was imported.`);
    return {id:str(j.id)||uid(),name:str(j.name),source:str(j.source),schedule:str(j.schedule)||'daily',
      retentionDays:num(j.retentionDays),lastSuccess:str(j.lastSuccess),owner:str(j.owner),
      rtoTargetMin:num(j.rtoTargetMin),rpoTargetMin:num(j.rpoTargetMin),sample:j.sample===true||undefined};
  });
  const ids=new Set(cleanJobs.map(j=>j.id));
  const cleanDrills:Drill[]=drills.map((d:any,i:number)=>{
    if(!d||typeof d!=='object'||!ids.has(str(d.jobId)))throw new Error(`Drill #${i+1} in the backup points at a job that is not in the backup — nothing was imported.`);
    if(!['pass','partial','fail'].includes(d.result))throw new Error(`Drill #${i+1} has an invalid result — nothing was imported.`);
    return {id:str(d.id)||uid(),jobId:str(d.jobId),date:str(d.date),result:d.result,
      rtoActualMin:num(d.rtoActualMin),rpoActualMin:num(d.rpoActualMin),
      checksumOk:d.checksumOk===true?true:d.checksumOk===false?false:null,
      notes:str(d.notes),sample:d.sample===true||undefined};
  });
  return {jobs:cleanJobs,drills:cleanDrills};
}
export const checklist=['Pick a real restore point (not the newest only)','Restore to isolated staging, never over production','Verify checksum / hash matches backup manifest','Open the app/data and run smoke checks','Measure RTO: start → usable; RPO: data age at restore','Record result, failures and follow-ups honestly'];
