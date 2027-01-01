export const APP_VERSION='0.3.0';
/** immutable: true = immutable/air-gapped copy exists, false = known mutable,
    null/undefined = unknown (never reads as safe). Numeric 0/NaN = unknown for
    retention/RTO/RPO targets on imported jobs — never a fabricated default. */
export interface Job { id:string; name:string; source:string; schedule:string; retentionDays:number; lastSuccess:string; owner:string; rtoTargetMin:number; rpoTargetMin:number; sample?:boolean;
  immutable?:boolean|null; backupTimestamps?:string[]; provenance?:string; importedAt?:string; externalKey?:string }
export interface Drill { id:string; jobId:string; date:string; result:'pass'|'fail'|'partial'; rtoActualMin:number; rpoActualMin:number; checksumOk:boolean|null; notes:string; sample?:boolean;
  rpoSource?:'derived'|'manual'; backupPointAt?:string }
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
  if(!(iso||'').trim())return 'unknown';
  const n=daysSince(iso,now);if(n===null)return 'invalid date';
  if(n===0)return 'today';if(n===1)return 'yesterday';if(n>1)return `${n}d ago`;
  return n===-1?'tomorrow':`in ${-n}d (future)`;
}
/** Parse a backup timestamp in the shapes real tools emit: ISO 8601 with offset
    (restic), naive ISO (borg), "YYYY-MM-DD HH:MM:SS UTC" (AWS reports),
    RFC-2822-ish, or epoch seconds/ms. Null when unparseable — never guessed. */
export function parseTimestamp(raw:unknown):Date|null{
  if(typeof raw==='number'&&Number.isFinite(raw)){
    const ms=raw>1e12?raw:raw>1e9?raw*1000:NaN;
    if(!Number.isFinite(ms))return null;
    const d=new Date(ms);return Number.isNaN(d.getTime())?null:d;
  }
  if(typeof raw!=='string')return null;
  const s=raw.trim();if(!s)return null;
  if(/^\d{10,13}$/.test(s))return parseTimestamp(Number(s));
  let iso=s.replace(/\s+UTC$/i,'Z').replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/,'$1T$2');
  if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(iso))iso+='Z'; // naive tool time: treat as UTC, consistently
  const d=new Date(iso);
  if(!Number.isNaN(d.getTime())&&/\d{4}/.test(s))return d;
  const d2=new Date(s); // e.g. "Mon, 2026-12-26 02:00:00" from borg text list
  return Number.isNaN(d2.getTime())?null:d2;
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
  if(!Number.isFinite(m))return 'unknown';
  if(m<60)return `${Math.round(m)}m`;
  if(m<1440){const h=Math.floor(m/60),r=Math.round(m%60);return r?`${h}h ${r}m`:`${h}h`;}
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
/** Strip credentials embedded in a URL-ish source string before storing/showing it. */
export function redactSecrets(s:string):string{
  return (s||'')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi,'$1***@')
    .replace(/\b(password|passwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*\S+/gi,'$1=***');
}

export const LIMITS={retentionDays:[1,3650],rtoTargetMin:[1,10080],rpoTargetMin:[1,43200],rtoActualMin:[0,10080],rpoActualMin:[0,43200]} as const;
function numError(label:string,v:number,[lo,hi]:readonly[number,number]):string|null{
  if(!Number.isFinite(v))return `${label} must be a number.`;
  if(v<lo||v>hi)return `${label} must be between ${lo} and ${hi}.`;
  return null;
}
export function validateJobInput(f:{name:string;source:string;retentionDays:number;rtoTargetMin:number;rpoTargetMin:number;lastSuccess?:string},existing:Job[]=[],now=new Date(),selfId?:string):string[]{
  const e:string[]=[];
  if(!f.name.trim())e.push('Job name is required.');
  else if(existing.some(j=>j.id!==selfId&&j.name.trim().toLowerCase()===f.name.trim().toLowerCase()))e.push(`A job named “${f.name.trim()}” already exists.`);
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
export function validateDrillInput(d:{jobId:string;result:string;rtoActualMin:number;rpoActualMin:number;date?:string},jobs:Job[],now=new Date()):string[]{
  const e:string[]=[];
  if(!d.jobId)e.push('Select which job this drill restored.');
  else if(!jobs.some(j=>j.id===d.jobId))e.push('That job no longer exists — pick another.');
  if(!['pass','partial','fail'].includes(d.result))e.push('Result must be pass, partial or fail.');
  for(const [label,v,lim] of [['RTO actual (min)',d.rtoActualMin,LIMITS.rtoActualMin],['RPO actual (min)',d.rpoActualMin,LIMITS.rpoActualMin]] as const){
    const err=numError(label,v,lim);if(err)e.push(err);
  }
  if(d.date!==undefined&&d.date!==''){
    const n=daysSince(d.date,now);
    if(n===null)e.push('Drill date must be a real date (YYYY-MM-DD).');
    else if(n<0)e.push('Drill date cannot be in the future.');
  }
  return e;
}

/** RPO facts derived from real backup timestamps. Unknowns stay null:
    one timestamp gives an age but no interval; none gives nothing. */
export function deriveRpo(timestamps:string[]|undefined,now=new Date()){
  const pts=[...new Set((timestamps||[]).map(t=>parseTimestamp(t)?.getTime()).filter((t):t is number=>t!==undefined&&t!==null))]
    .sort((a,b)=>b-a);
  if(!pts.length)return {count:0,latestAt:null as string|null,ageMin:null as number|null,worstIntervalMin:null as number|null,medianIntervalMin:null as number|null};
  const gaps:number[]=[];
  for(let i=0;i<pts.length-1;i++)gaps.push((pts[i]-pts[i+1])/60000);
  const sorted=[...gaps].sort((a,b)=>a-b);
  return {count:pts.length,latestAt:new Date(pts[0]).toISOString(),
    ageMin:Math.max(0,Math.round((now.getTime()-pts[0])/60000)),
    worstIntervalMin:gaps.length?Math.round(Math.max(...gaps)):null,
    medianIntervalMin:gaps.length?Math.round(sorted[Math.floor(sorted.length/2)]):null};
}
/** Data age at restore: minutes between the backup point restored and the restore moment. */
export function rpoAtRestore(backupPointAt:string,restoreAt:Date=new Date()):number|null{
  const p=parseTimestamp(backupPointAt);if(!p)return null;
  const m=Math.round((restoreAt.getTime()-p.getTime())/60000);
  return m<0?null:m;
}
export const immutableLabel=(j:Job)=>j.immutable===true?'immutable / air-gapped':j.immutable===false?'mutable — no immutability / air-gap':'immutability unknown — not assessed';

/** Sample rows only ever describe themselves: once a real job exists, sample
    jobs/drills are excluded from coverage, totals, findings and exports. */
export function effectiveData(jobs:Job[],drills:Drill[]):{jobs:Job[];drills:Drill[];sampleOnly:boolean;sampleExcluded:number}{
  const real=jobs.filter(j=>!j.sample);
  if(!real.length)return {jobs,drills,sampleOnly:jobs.length>0,sampleExcluded:0};
  const ids=new Set(real.map(j=>j.id));
  return {jobs:real,drills:drills.filter(d=>!d.sample&&ids.has(d.jobId)),sampleOnly:false,
    sampleExcluded:jobs.length-real.length};
}
export function purgeSample(jobs:Job[],drills:Drill[]):{jobs:Job[];drills:Drill[];removed:number}{
  const keep=jobs.filter(j=>!j.sample);const ids=new Set(keep.map(j=>j.id));
  const keepDrills=drills.filter(d=>!d.sample&&ids.has(d.jobId));
  return {jobs:keep,drills:keepDrills,removed:(jobs.length-keep.length)+(drills.length-keepDrills.length)};
}

export function coverage(allJobs:Job[],allDrills:Drill[],now=new Date()){
  const {jobs,drills,sampleOnly,sampleExcluded}=effectiveData(allJobs,allDrills);
  const rows=jobs.map(j=>{
    const ds=drills.filter(d=>d.jobId===j.id).sort((a,b)=>b.date.localeCompare(a.date));
    const last=ds[0];
    const untestedDays=last?daysSince(last.date,now):null;
    const backupAge=j.lastSuccess?daysSince(j.lastSuccess,now):null;
    const rpo=deriveRpo(j.backupTimestamps,now);
    const gaps:string[]=[];
    if(!j.lastSuccess)gaps.push('last backup success unknown — not assessed');
    else if(backupAge===null)gaps.push('last backup success date is invalid');
    else if(backupAge<0)gaps.push('last backup success is in the future — check the date');
    else if(backupAge>scheduleGraceDays(j.schedule))gaps.push(`last backup success ${backupAge}d ago (schedule: ${j.schedule||'daily'})`);
    if(!Number.isFinite(j.retentionDays)||j.retentionDays<=0)gaps.push('retention unknown — not assessed');
    if(!Number.isFinite(j.rtoTargetMin)||j.rtoTargetMin<=0)gaps.push('RTO target unknown — not assessed');
    if(!Number.isFinite(j.rpoTargetMin)||j.rpoTargetMin<=0)gaps.push('RPO target unknown — not assessed');
    if(j.immutable===false)gaps.push('no immutability / air-gap — a ransomware event can delete these backups');
    else if(j.immutable!==true)gaps.push('immutability / air-gap unknown — not assessed');
    if(rpo.worstIntervalMin!==null&&j.rpoTargetMin>0&&rpo.worstIntervalMin>j.rpoTargetMin)
      gaps.push(`backup interval up to ${humanMinutes(rpo.worstIntervalMin)} > RPO target ${humanMinutes(j.rpoTargetMin)} (derived from ${rpo.count} backup timestamps)`);
    if(!last)gaps.push('never restore-tested');
    else{
      if(untestedDays===null)gaps.push('last drill date is invalid');
      else if(untestedDays<0)gaps.push('last drill date is in the future — check the date');
      else if(untestedDays>30)gaps.push(`untested ${untestedDays}d (>30)`);
      if(last.result==='fail')gaps.push('last drill FAILED');
      else if(last.result==='partial')gaps.push('last drill only partial — not a full restore');
      if(last.checksumOk===false)gaps.push('checksum mismatch');
      else if(last.checksumOk===null)gaps.push('checksum not verified in last drill');
      if(!Number.isFinite(last.rtoActualMin))gaps.push('RTO actual unknown — not assessed');
      else if(j.rtoTargetMin>0&&last.rtoActualMin>j.rtoTargetMin)gaps.push(`RTO ${humanMinutes(last.rtoActualMin)} > target ${humanMinutes(j.rtoTargetMin)}`);
      if(!Number.isFinite(last.rpoActualMin))gaps.push('RPO actual unknown — not assessed');
      else if(j.rpoTargetMin>0&&last.rpoActualMin>j.rpoTargetMin)gaps.push(`RPO ${humanMinutes(last.rpoActualMin)} > target ${humanMinutes(j.rpoTargetMin)}${last.rpoSource==='derived'?' (derived from backup point)':''}`);
    }
    // Verified means exactly what the banner promises: a recent, passing,
    // checksum-proved restore with no other gap — unknowns block it too.
    const verified=!!last&&last.result==='pass'&&last.checksumOk===true&&untestedDays!==null&&untestedDays>=0&&untestedDays<=30&&gaps.length===0;
    return {job:j,last,untestedDays,backupAge,gaps,verified,rpo};
  });
  const verified=rows.filter(r=>r.verified).length;
  // Empty vault = unknown / not assessed, never 0%.
  return {rows,verified,total:jobs.length,assessed:jobs.length>0,sampleOnly,sampleExcluded,
    pct:jobs.length?Math.round(verified/jobs.length*100):null as number|null,
    findings:rows.flatMap(r=>r.gaps.map(g=>({job:r.job.name,gap:g,sample:!!r.job.sample})))};
}
/** Drill-due digest: never tested first, then longest-untested. In-app reminder list. */
export function drillDue(allJobs:Job[],allDrills:Drill[],now=new Date(),thresholdDays=30){
  const cov=coverage(allJobs,allDrills,now);
  return cov.rows
    .filter(r=>!r.last||r.untestedDays===null||r.untestedDays>thresholdDays)
    .map(r=>({job:r.job,last:r.last,untestedDays:r.untestedDays,
      reason:!r.last?'never restore-tested':r.untestedDays===null?'last drill date invalid — re-test to assess':`untested ${r.untestedDays}d (>${thresholdDays})`}))
    .sort((a,b)=>(b.untestedDays??Number.MAX_SAFE_INTEGER)-(a.untestedDays??Number.MAX_SAFE_INTEGER));
}
export async function sha256Hex(buf:ArrayBuffer){
  if(!globalThis.crypto?.subtle)throw new Error('SHA-256 is not available in this browser context (needs a secure context).');
  const h=await crypto.subtle.digest('SHA-256',buf);
  return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join('');
}

/* ---------------- Import: CSV, restic, borg, AWS Backup ----------------
   Bad rows are skipped AND counted, never silently repaired into fake-fresh
   data. Fields the source does not carry stay unknown (0 / null), not defaults. */
export interface ImportResult { jobs:Job[]; errors:string[]; skipped:number; format:string }
const MAX_TIMESTAMPS=100;
function cleanTimestamps(raw:unknown[],now:Date,errors:string[],label:string):string[]{
  const out=new Set<string>();let bad=0,future=0;
  for(const r of raw){
    const d=parseTimestamp(r);
    if(!d){bad++;continue;}
    if(d.getTime()>now.getTime()+5*60000){future++;continue;} // small clock skew tolerated
    out.add(d.toISOString());
  }
  if(bad)errors.push(`${label}: skipped ${bad} unparseable backup timestamp${bad>1?'s':''}.`);
  if(future)errors.push(`${label}: skipped ${future} future backup timestamp${future>1?'s':''} — check the source clock.`);
  return [...out].sort().reverse().slice(0,MAX_TIMESTAMPS);
}
function inferSchedule(timestamps:string[]):string{
  const {medianIntervalMin}=deriveRpo(timestamps);
  if(medianIntervalMin===null)return 'unknown schedule';
  if(medianIntervalMin<=180)return 'hourly (inferred from backup timestamps)';
  if(medianIntervalMin<=2160)return 'daily (inferred from backup timestamps)';
  if(medianIntervalMin<=12960)return 'weekly (inferred from backup timestamps)';
  return 'monthly (inferred from backup timestamps)';
}
function importedJob(p:Partial<Job>&{name:string},format:string,now:Date):Job{
  const ts=p.backupTimestamps||[];
  return {id:uid(),source:'',schedule:inferSchedule(ts),retentionDays:0,owner:'',
    rtoTargetMin:0,rpoTargetMin:0,immutable:null,provenance:format,importedAt:now.toISOString(),
    lastSuccess:ts.length?localDateISO(new Date(ts[0])):'',...p,backupTimestamps:ts};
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
const normHead=(h:string)=>h.toLowerCase().replace(/[\s_-]+/g,'');
export function parseCsvDetailed(text:string,now=new Date()):ImportResult{
  const rows=parseCsvRows(text);const errors:string[]=[];let skipped=0;
  if(rows.length<2)return {jobs:[],errors:['CSV needs a header row plus at least one job row.'],skipped:0,format:'CSV import'};
  const head=rows[0].map(normHead);
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  if(ix('name','job')<0)return {jobs:[],errors:['CSV header must include a “name” column.'],skipped:0,format:'CSV import'};
  const jobs:Job[]=[];
  rows.slice(1).forEach((c,idx)=>{
    const line=idx+2;const g=(...n:string[])=>{const i=ix(...n);return i>=0?(c[i]||'').trim():'';};
    const name=g('name','job');if(!name){errors.push(`Row ${line}: skipped — no name.`);skipped++;return;}
    const num=(label:string,raw:string,lim:readonly[number,number])=>{
      if(raw==='')return 0; // unknown, not a fabricated default
      const v=Number(raw);
      if(!Number.isFinite(v)||v<lim[0]||v>lim[1]){errors.push(`Row ${line} (${name}): ${label} “${raw}” invalid — left unknown.`);return 0;}
      return v;
    };
    let lastSuccess=g('lastsuccess');
    if(lastSuccess){
      const age=daysSince(lastSuccess,now);
      if(age===null||age<0){errors.push(`Row ${line} (${name}): last success “${lastSuccess}” invalid/future — left unknown, not faked as today.`);lastSuccess='';}
    }
    const imm=g('immutable','immutability','airgap','airgapped').toLowerCase();
    jobs.push(importedJob({name,source:redactSecrets(g('source','system')),schedule:g('schedule')||'unknown schedule',
      retentionDays:num('retention days',g('retentiondays','retention'),LIMITS.retentionDays),
      lastSuccess,owner:g('owner'),
      rtoTargetMin:num('RTO target',g('rtotargetmin','rto'),LIMITS.rtoTargetMin),
      rpoTargetMin:num('RPO target',g('rpotargetmin','rpo'),LIMITS.rpoTargetMin),
      immutable:['true','yes','y','1','immutable','air-gapped','airgapped'].includes(imm)?true:
        ['false','no','n','0','mutable','none'].includes(imm)?false:null,
      externalKey:`csv|${name.trim().toLowerCase()}`},'CSV import',now));
  });
  return {jobs,errors,skipped,format:'CSV import'};
}
export function parseCsv(text:string):Job[]{return parseCsvDetailed(text).jobs;}

/** restic snapshots --json: array of {time,paths,hostname,username,tags,id,...}.
    One job per hostname+paths series; snapshot times become backup timestamps. */
export function parseResticSnapshots(data:unknown,now=new Date()):ImportResult{
  const errors:string[]=[];let skipped=0;
  const arr=Array.isArray(data)?data:(data as any)?.snapshots;
  if(!Array.isArray(arr))return {jobs:[],errors:['Not a restic snapshots JSON array (expected output of `restic snapshots --json`).'],skipped:0,format:'restic snapshots --json import'};
  const groups=new Map<string,{host:string;paths:string[];times:unknown[]}>();
  arr.forEach((s:any,i:number)=>{
    if(!s||typeof s!=='object'||!s.time){errors.push(`Snapshot #${i+1}: skipped — no time.`);skipped++;return;}
    const host=String(s.hostname||'unknown-host');
    const paths=Array.isArray(s.paths)?s.paths.map(String):[];
    const key=`${host}|${paths.join(',')}`;
    if(!groups.has(key))groups.set(key,{host,paths,times:[]});
    groups.get(key)!.times.push(s.time);
  });
  const jobs=[...groups.values()].map(g=>{
    const ts=cleanTimestamps(g.times,now,errors,`restic ${g.host}`);
    const label=g.paths[0]||'snapshots';
    return importedJob({name:`restic ${g.host} ${label}`,source:redactSecrets(g.host),
      backupTimestamps:ts,externalKey:`restic|${g.host}|${g.paths.join(',')}`},
      'restic snapshots --json import',now);
  }).filter(j=>{if(!j.backupTimestamps!.length){skipped++;errors.push(`restic ${j.source}: skipped — no usable snapshot timestamps.`);return false;}return true;});
  return {jobs,errors,skipped,format:'restic snapshots --json import'};
}

/** borg list --json ({archives:[{name,start,...}],repository:{location}}) and
    borg text list lines. Archives series-grouped by name minus its date suffix. */
export function parseBorgList(data:unknown,now=new Date()):ImportResult{
  const errors:string[]=[];let skipped=0;
  let archives:any[]=[];let repo='';
  if(typeof data==='string'){
    for(const line of data.split(/\r?\n/)){
      const m=/^(\S+)\s+(?:\w{3},?\s+)?(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)/.exec(line.trim());
      if(m)archives.push({name:m[1],start:m[2]});
      else if(line.trim())skipped++;
    }
    if(skipped)errors.push(`borg text list: skipped ${skipped} unparseable line${skipped>1?'s':''}.`);
  }else if(data&&typeof data==='object'){
    const d=data as any;
    archives=Array.isArray(d.archives)?d.archives:Array.isArray(d)?d:d.archive?[d.archive]:[];
    repo=String(d.repository?.location||d.repository?.id||'');
  }
  if(!archives.length)return {jobs:[],errors:[...errors,'No borg archives found (expected `borg list --json` output).'],skipped,format:'borg list import'};
  const seriesOf=(name:string)=>name.replace(/[-_.]?\d{4}[-_.]\d{2}[-_.]\d{2}([Tt _.-]\d{2}[:.-]?\d{2}([:.-]?\d{2})?)?$/,'')||name;
  const groups=new Map<string,unknown[]>();
  archives.forEach((a:any,i:number)=>{
    const name=String(a?.name||a?.archive||'');
    const when=a?.start||a?.time||a?.end;
    if(!name||!when){errors.push(`Archive #${i+1}: skipped — missing name or start time.`);skipped++;return;}
    const key=seriesOf(name);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(when);
  });
  const jobs=[...groups.entries()].map(([series,times])=>{
    const ts=cleanTimestamps(times,now,errors,`borg ${series}`);
    return importedJob({name:`borg ${series}`,source:redactSecrets(repo||'borg repository'),
      backupTimestamps:ts,externalKey:`borg|${redactSecrets(repo)}|${series}`},'borg list import',now);
  }).filter(j=>{if(!j.backupTimestamps!.length){skipped++;return false;}return true;});
  return {jobs,errors,skipped,format:'borg list import'};
}

/** AWS Backup job-report CSV. Only COMPLETED jobs are backup evidence;
    FAILED/ABORTED/etc. are counted, bad rows skipped and counted. */
export function parseAwsBackupCsv(text:string,now=new Date()):ImportResult{
  const rows=parseCsvRows(text);const errors:string[]=[];let skipped=0;
  if(rows.length<2)return {jobs:[],errors:['AWS Backup report needs a header row plus at least one job row.'],skipped:0,format:'AWS Backup job-report CSV import'};
  const head=rows[0].map(normHead);
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  const iStatus=ix('status','jobstatus','backupjobstatus');
  const iRes=ix('resourceid','resourcearn','resource');
  if(iStatus<0||iRes<0)return {jobs:[],errors:['Not an AWS Backup job report — expected status and resource columns.'],skipped:0,format:'AWS Backup job-report CSV import'};
  const groups=new Map<string,{vault:string;type:string;resource:string;times:unknown[];failed:number}>();
  rows.slice(1).forEach((c,idx)=>{
    const line=idx+2;const g=(...n:string[])=>{const i=ix(...n);return i>=0?(c[i]||'').trim():'';};
    const resource=g('resourceid','resourcearn','resource');
    const status=g('status','jobstatus','backupjobstatus').toUpperCase();
    if(!resource||!status){errors.push(`Row ${line}: skipped — missing resource or status.`);skipped++;return;}
    const vault=g('backupvaultname','backupvault','vaultname','vault')||'default vault';
    const key=`${vault}|${resource}`;
    if(!groups.has(key))groups.set(key,{vault,type:g('resourcetype','type'),resource,times:[],failed:0});
    const grp=groups.get(key)!;
    if(status!=='COMPLETED'){grp.failed++;return;}
    const when=g('completiondate','completiontime','creationdate','creationtime','starttime','createdat');
    if(!parseTimestamp(when)){errors.push(`Row ${line}: skipped — completed job with unparseable date “${when}”.`);skipped++;return;}
    grp.times.push(when);
  });
  const jobs:Job[]=[];
  for(const grp of groups.values()){
    if(grp.failed)errors.push(`AWS Backup ${grp.resource}: ${grp.failed} non-completed job${grp.failed>1?'s':''} not counted as backup evidence.`);
    const ts=cleanTimestamps(grp.times,now,errors,`AWS Backup ${grp.resource}`);
    if(!ts.length){skipped++;errors.push(`AWS Backup ${grp.resource}: skipped — no completed backups in report.`);continue;}
    const short=grp.resource.split(/[/:]/).filter(Boolean).pop()||grp.resource;
    jobs.push(importedJob({name:`AWS Backup ${grp.type?grp.type+' ':''}${short}`,
      source:redactSecrets(`${grp.vault} · ${grp.resource}`),backupTimestamps:ts,
      externalKey:`aws-backup|${grp.vault}|${grp.resource}`},'AWS Backup job-report CSV import',now));
  }
  return {jobs,errors,skipped,format:'AWS Backup job-report CSV import'};
}

/** Detect format from content (extension only as a hint) and parse. */
export function parseImport(text:string,filename='',now=new Date()):ImportResult{
  const t=text.trim();
  if(t.startsWith('{')||t.startsWith('[')){
    let data:unknown;
    try{data=JSON.parse(t);}catch{return {jobs:[],errors:['That file looks like JSON but does not parse — nothing imported.'],skipped:0,format:'unknown'};}
    const d=data as any;
    if(d&&!Array.isArray(d)&&Array.isArray(d.jobs)&&Array.isArray(d.drills))
      return {jobs:[],errors:['That is a VaultVerify JSON backup — use “Restore JSON” on the Vault Data tab so drills come with it.'],skipped:0,format:'VaultVerify backup'};
    if(Array.isArray(d)&&d.some((s:any)=>s&&('hostname' in s||'paths' in s)))return parseResticSnapshots(d,now);
    if(d&&!Array.isArray(d)&&(Array.isArray(d.archives)||d.repository))return parseBorgList(d,now);
    if(Array.isArray(d)&&d.some((s:any)=>s&&('archive' in s||'start' in s)))return parseBorgList(d,now);
    if(Array.isArray(d))return parseResticSnapshots(d,now); // gives the precise error
    return {jobs:[],errors:['Unrecognized JSON — expected restic snapshots --json or borg list --json output.'],skipped:0,format:'unknown'};
  }
  const firstLine=t.split(/\r?\n/)[0]||'';
  const heads=firstLine.split(',').map(normHead);
  if(heads.some(h=>['backupvaultname','recoveryPointArn'.toLowerCase(),'jobid'].includes(h))&&heads.some(h=>h.includes('status')))
    return parseAwsBackupCsv(text,now);
  if(/borg/i.test(filename)||/^\S+\s+\w{3},?\s+\d{4}-\d{2}-\d{2}/m.test(t))return parseBorgList(text,now);
  return parseCsvDetailed(text,now);
}

/** Merge imported jobs: first real import purges SAMPLE; re-import dedupes by
    externalKey (else name) and refreshes evidence without overwriting fields
    the user set by hand (targets/retention/owner/immutability when known). */
export function mergeImportedJobs(existingJobs:Job[],existingDrills:Drill[],incoming:Job[]){
  const purged=incoming.some(j=>!j.sample)?purgeSample(existingJobs,existingDrills):{jobs:existingJobs,drills:existingDrills,removed:0};
  const jobs=[...purged.jobs];let added=0,updated=0;
  const keyOf=(j:Job)=>j.externalKey||`name|${j.name.trim().toLowerCase()}`;
  for(const inc of incoming){
    const i=jobs.findIndex(j=>keyOf(j)===keyOf(inc)||(!inc.externalKey&&j.name.trim().toLowerCase()===inc.name.trim().toLowerCase()));
    if(i<0){jobs.push(inc);added++;continue;}
    const cur=jobs[i];
    const ts=[...new Set([...(cur.backupTimestamps||[]),...(inc.backupTimestamps||[])])].sort().reverse().slice(0,MAX_TIMESTAMPS);
    jobs[i]={...cur,
      source:cur.source||inc.source,schedule:cur.schedule&&cur.schedule!=='unknown schedule'?cur.schedule:inc.schedule,
      retentionDays:cur.retentionDays>0?cur.retentionDays:inc.retentionDays,
      rtoTargetMin:cur.rtoTargetMin>0?cur.rtoTargetMin:inc.rtoTargetMin,
      rpoTargetMin:cur.rpoTargetMin>0?cur.rpoTargetMin:inc.rpoTargetMin,
      owner:cur.owner||inc.owner,
      immutable:cur.immutable===true||cur.immutable===false?cur.immutable:inc.immutable??null,
      lastSuccess:[cur.lastSuccess,inc.lastSuccess].filter(Boolean).sort().pop()||'',
      backupTimestamps:ts,provenance:inc.provenance||cur.provenance,importedAt:inc.importedAt||cur.importedAt,
      externalKey:cur.externalKey||inc.externalKey};
    updated++;
  }
  return {jobs,drills:purged.drills,added,updated,samplePurged:purged.removed};
}

export const csvSafe=(s:string)=>/^[=+\-@\t\r]/.test(s)?"'"+s:s;
const csvCell=(x:unknown)=>{const s=csvSafe(String(x??''));return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;};
export function exportCsv(allJobs:Job[],allDrills:Drill[],now=new Date()){
  const cov=coverage(allJobs,allDrills,now); // sample excluded once real data exists
  return ['job,sample,source,owner,immutable,last_success,backup_points,derived_rpo_worst_interval_min,provenance,imported_at,last_drill,result,rto_actual_min,rto_target_min,rpo_actual_min,rpo_source,rpo_target_min,gaps',
   ...cov.rows.map(r=>[r.job.name,r.job.sample?'SAMPLE':'',redactSecrets(r.job.source),r.job.owner,
     r.job.immutable===true?'yes':r.job.immutable===false?'no':'unknown',
     r.job.lastSuccess||'unknown',r.rpo.count,r.rpo.worstIntervalMin??'unknown',
     r.job.provenance||'manual entry',r.job.importedAt||'',
     r.last?.date||'never',r.last?.result||'',r.last?.rtoActualMin??'',r.job.rtoTargetMin||'unknown',
     r.last?.rpoActualMin??'',r.last?(r.last.rpoSource||'manual'):'',r.job.rpoTargetMin||'unknown',
     r.gaps.join('; ')].map(csvCell).join(','))].join('\n');
}

/* Sample data is generated relative to today and re-dated on every load, so it
   never goes stale in localStorage and always shows the intended story:
   one verified job, one failing/overdue job, one never-tested weekly job.
   The first real add/import purges it; it never mixes into real totals. */
const SAMPLE_JOB_OFFSETS:Record<string,number>={j1:0,j2:1,j3:6};
const SAMPLE_DRILL_OFFSETS:Record<string,number>={d1:9,d2:47};
export function makeSampleJobs(now=new Date()):Job[]{return [
 {id:'j1',name:'Postgres prod nightly',source:'db-prod-1',schedule:'daily 02:00',retentionDays:35,lastSuccess:daysAgoISO(0,now),owner:'Platform',rtoTargetMin:240,rpoTargetMin:1440,immutable:true,provenance:'SAMPLE data',sample:true},
 {id:'j2',name:'File server snapshot',source:'fs-01',schedule:'daily 01:00',retentionDays:14,lastSuccess:daysAgoISO(1,now),owner:'IT Ops',rtoTargetMin:480,rpoTargetMin:1440,immutable:false,provenance:'SAMPLE data',sample:true},
 {id:'j3',name:'CRM SaaS export',source:'CRM cloud',schedule:'weekly',retentionDays:90,lastSuccess:daysAgoISO(6,now),owner:'Sales Ops',rtoTargetMin:1440,rpoTargetMin:10080,immutable:null,provenance:'SAMPLE data',sample:true}];}
export function makeSampleDrills(now=new Date()):Drill[]{return [
 {id:'d1',jobId:'j1',date:daysAgoISO(9,now),result:'pass',rtoActualMin:96,rpoActualMin:720,checksumOk:true,notes:'Restored to staging, row counts matched.',rpoSource:'manual',sample:true},
 {id:'d2',jobId:'j2',date:daysAgoISO(47,now),result:'partial',rtoActualMin:610,rpoActualMin:1500,checksumOk:false,notes:'2 folders checksum mismatch.',rpoSource:'manual',sample:true}];}
export const sampleJobs:Job[]=makeSampleJobs();
export const sampleDrills:Drill[]=makeSampleDrills();
/** Re-date stored SAMPLE rows relative to today; real user rows are untouched. */
export function refreshSampleDates(jobs:Job[],drills:Drill[],now=new Date()):{jobs:Job[];drills:Drill[]}{
  return {
    jobs:jobs.map(j=>j.sample&&j.id in SAMPLE_JOB_OFFSETS?{...j,lastSuccess:daysAgoISO(SAMPLE_JOB_OFFSETS[j.id],now)}:j),
    drills:drills.map(d=>d.sample&&d.id in SAMPLE_DRILL_OFFSETS?{...d,date:daysAgoISO(SAMPLE_DRILL_OFFSETS[d.id],now)}:d),
  };
}
/** JSON backup shape. Sample presence is labelled; only whitelisted fields
    are written, so stray secrets in memory never reach the file. */
export function makeBackup(jobs:Job[],drills:Drill[],now=new Date()){
  const cleanJobs=jobs.map(j=>({id:j.id,name:j.name,source:redactSecrets(j.source),schedule:j.schedule,
    retentionDays:j.retentionDays,lastSuccess:j.lastSuccess,owner:j.owner,rtoTargetMin:j.rtoTargetMin,
    rpoTargetMin:j.rpoTargetMin,immutable:j.immutable??null,backupTimestamps:j.backupTimestamps||[],
    provenance:j.provenance||'',importedAt:j.importedAt||'',externalKey:redactSecrets(j.externalKey||''),
    ...(j.sample?{sample:true}:{})}));
  const cleanDrills=drills.map(d=>({id:d.id,jobId:d.jobId,date:d.date,result:d.result,
    rtoActualMin:d.rtoActualMin,rpoActualMin:d.rpoActualMin,checksumOk:d.checksumOk,notes:d.notes,
    rpoSource:d.rpoSource||'manual',backupPointAt:d.backupPointAt||'',...(d.sample?{sample:true}:{})}));
  return {app:'VaultVerify',version:APP_VERSION,exportedAt:now.toISOString(),
    containsSample:jobs.some(j=>j.sample)||drills.some(d=>d.sample),jobs:cleanJobs,drills:cleanDrills};
}
/** Validate a JSON backup before it replaces local data. Throws with a plain
    reason. Whitelist-only: unknown/secret fields are dropped, not restored. */
export function validateImportedData(raw:unknown):{jobs:Job[];drills:Drill[]}{
  if(!raw||typeof raw!=='object')throw new Error('That file is not a VaultVerify JSON backup.');
  const {jobs,drills}=raw as {jobs?:unknown;drills?:unknown};
  if(!Array.isArray(jobs)||!Array.isArray(drills))throw new Error('Backup must contain “jobs” and “drills” lists.');
  const str=(v:unknown)=>typeof v==='string'?v:'';
  const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:NaN;
  const seenIds=new Set<string>();
  const cleanJobs:Job[]=jobs.map((j:any,i:number)=>{
    if(!j||typeof j!=='object'||!str(j.name).trim())throw new Error(`Job #${i+1} in the backup has no name — nothing was imported.`);
    let id=str(j.id)||uid();
    if(seenIds.has(id))id=uid(); // duplicate ids would orphan/merge drills wrongly
    seenIds.add(id);
    const ts=Array.isArray(j.backupTimestamps)
      ?[...new Set(j.backupTimestamps.map((t:unknown)=>parseTimestamp(t)?.toISOString()).filter(Boolean) as string[])].sort().reverse().slice(0,MAX_TIMESTAMPS)
      :[];
    return {id,name:str(j.name),source:redactSecrets(str(j.source)),schedule:str(j.schedule)||'unknown schedule',
      retentionDays:num(j.retentionDays),lastSuccess:str(j.lastSuccess),owner:str(j.owner),
      rtoTargetMin:num(j.rtoTargetMin),rpoTargetMin:num(j.rpoTargetMin),
      immutable:j.immutable===true?true:j.immutable===false?false:null,
      backupTimestamps:ts,provenance:str(j.provenance),importedAt:str(j.importedAt),
      externalKey:redactSecrets(str(j.externalKey))||undefined,sample:j.sample===true||undefined};
  });
  const ids=new Set(cleanJobs.map(j=>j.id));
  const cleanDrills:Drill[]=drills.map((d:any,i:number)=>{
    if(!d||typeof d!=='object'||!ids.has(str(d.jobId)))throw new Error(`Drill #${i+1} in the backup points at a job that is not in the backup — nothing was imported.`);
    if(!['pass','partial','fail'].includes(d.result))throw new Error(`Drill #${i+1} has an invalid result — nothing was imported.`);
    return {id:str(d.id)||uid(),jobId:str(d.jobId),date:str(d.date),result:d.result,
      rtoActualMin:num(d.rtoActualMin),rpoActualMin:num(d.rpoActualMin),
      checksumOk:d.checksumOk===true?true:d.checksumOk===false?false:null,
      notes:str(d.notes),rpoSource:d.rpoSource==='derived'?'derived':'manual',
      backupPointAt:parseTimestamp(d.backupPointAt)?.toISOString()||undefined,
      sample:d.sample===true||undefined};
  });
  return {jobs:cleanJobs,drills:cleanDrills};
}
export const checklist=['Pick a real restore point (not the newest only)','Restore to isolated staging, never over production','Verify checksum / hash matches backup manifest','Open the app/data and run smoke checks','Measure RTO: start → usable; RPO: data age at restore','Record result, failures and follow-ups honestly'];
