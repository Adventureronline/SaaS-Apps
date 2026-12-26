export interface Job { id:string; name:string; source:string; schedule:string; retentionDays:number; lastSuccess:string; owner:string; rtoTargetMin:number; rpoTargetMin:number; sample?:boolean }
export interface Drill { id:string; jobId:string; date:string; result:'pass'|'fail'|'partial'; rtoActualMin:number; rpoActualMin:number; checksumOk:boolean|null; notes:string; sample?:boolean }
export const uid=()=>Math.random().toString(36).slice(2,10);
export const daysSince=(iso:string,now=new Date())=>Math.floor((now.getTime()-new Date(iso).getTime())/86400000);
export function coverage(jobs:Job[],drills:Drill[],now=new Date()){
  const rows=jobs.map(j=>{const ds=drills.filter(d=>d.jobId===j.id).sort((a,b)=>b.date.localeCompare(a.date));const last=ds[0];
    const untestedDays=last?daysSince(last.date,now):Infinity;
    const gaps:string[]=[];
    if(!last)gaps.push('never restore-tested'); else if(untestedDays>30)gaps.push(`untested ${untestedDays}d (>30)`);
    if(daysSince(j.lastSuccess,now)>2)gaps.push(`last backup success ${daysSince(j.lastSuccess,now)}d ago`);
    if(last&&last.result==='fail')gaps.push('last drill FAILED');
    if(last&&last.rtoActualMin>j.rtoTargetMin)gaps.push(`RTO ${last.rtoActualMin}m > target ${j.rtoTargetMin}m`);
    if(last&&last.rpoActualMin>j.rpoTargetMin)gaps.push(`RPO ${last.rpoActualMin}m > target ${j.rpoTargetMin}m`);
    if(last&&last.checksumOk===false)gaps.push('checksum mismatch');
    return {job:j,last,untestedDays,gaps,verified:!!last&&last.result==='pass'&&untestedDays<=30&&gaps.length===0};});
  const verified=rows.filter(r=>r.verified).length;
  return {rows,verified,total:jobs.length,pct:jobs.length?Math.round(verified/jobs.length*100):0,findings:rows.flatMap(r=>r.gaps.map(g=>({job:r.job.name,gap:g})))};
}
export async function sha256Hex(buf:ArrayBuffer){const h=await crypto.subtle.digest('SHA-256',buf);return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join('');}
export function parseCsv(text:string):Job[]{const lines=text.trim().split(/\r?\n/);if(lines.length<2)return[];const head=lines[0].toLowerCase().split(',').map(s=>s.trim());
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  return lines.slice(1).filter(Boolean).map(l=>{const c=l.split(',').map(s=>s.trim().replace(/^"|"$/g,''));const g=(...n:string[])=>{const i=ix(...n);return i>=0?c[i]||'':'';};
    return {id:uid(),name:g('name','job')||'Unnamed job',source:g('source','system'),schedule:g('schedule')||'daily',retentionDays:+g('retentiondays','retention')||30,lastSuccess:g('lastsuccess','last_success')||new Date().toISOString().slice(0,10),owner:g('owner'),rtoTargetMin:+g('rtotargetmin','rto')||240,rpoTargetMin:+g('rpotargetmin','rpo')||1440};});}
export const csvSafe=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s;
export function exportCsv(jobs:Job[],drills:Drill[]){const cov=coverage(jobs,drills);
  return ['job,source,owner,last_success,last_drill,result,rto_actual_min,rto_target_min,rpo_actual_min,rpo_target_min,gaps',
   ...cov.rows.map(r=>[r.job.name,r.job.source,r.job.owner,r.job.lastSuccess,r.last?.date||'never',r.last?.result||'',r.last?.rtoActualMin??'',r.job.rtoTargetMin,r.last?.rpoActualMin??'',r.job.rpoTargetMin,r.gaps.join('; ')].map(x=>csvSafe(String(x))).join(','))].join('\n');}
const d=(n:number)=>new Date(Date.now()-n*86400000).toISOString().slice(0,10);
export const sampleJobs:Job[]=[
 {id:'j1',name:'Postgres prod nightly',source:'db-prod-1',schedule:'daily 02:00',retentionDays:35,lastSuccess:d(0),owner:'Platform',rtoTargetMin:240,rpoTargetMin:1440,sample:true},
 {id:'j2',name:'File server snapshot',source:'fs-01',schedule:'daily 01:00',retentionDays:14,lastSuccess:d(1),owner:'IT Ops',rtoTargetMin:480,rpoTargetMin:1440,sample:true},
 {id:'j3',name:'CRM SaaS export',source:'CRM cloud',schedule:'weekly',retentionDays:90,lastSuccess:d(6),owner:'Sales Ops',rtoTargetMin:1440,rpoTargetMin:10080,sample:true}];
export const sampleDrills:Drill[]=[
 {id:'d1',jobId:'j1',date:d(9),result:'pass',rtoActualMin:96,rpoActualMin:720,checksumOk:true,notes:'Restored to staging, row counts matched.',sample:true},
 {id:'d2',jobId:'j2',date:d(47),result:'partial',rtoActualMin:610,rpoActualMin:1500,checksumOk:false,notes:'2 folders checksum mismatch.',sample:true}];
export const checklist=['Pick a real restore point (not the newest only)','Restore to isolated staging, never over production','Verify checksum / hash matches backup manifest','Open the app/data and run smoke checks','Measure RTO: start → usable; RPO: data age at restore','Record result, failures and follow-ups honestly'];
