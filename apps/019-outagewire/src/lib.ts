export const APP_VERSION='0.3.0';
export type Indicator='none'|'minor'|'major'|'critical'|'maintenance'|'unknown';
export interface ComponentStatus{id:string;name:string;status:Indicator;rawStatus:string;group?:boolean}
export interface Dependency{id:string;name:string;provider:string;statusUrl:string;pageUrl:string;features:string[];owner:string;criticality:'critical'|'high'|'normal';componentName?:string;sample?:boolean}
export interface Check{at:number;indicator:Indicator;description:string;latencyMs:number|null;error:string;sourceUrl?:string;components?:ComponentStatus[];sample?:boolean}
export interface Incident{id:string;depId:string;title:string;startedAt:number;resolvedAt:number|null;impact:'minor'|'major'|'critical';note:string;externalId?:string;link?:string;sourceUrl?:string;checkedAt?:number;sample?:boolean}
export interface WireState{deps:Dependency[];history:Record<string,Check[]>;incidents:Incident[]}
export const PRESETS:Omit<Dependency,'id'>[]=[
{name:'GitHub',provider:'GitHub',statusUrl:'https://www.githubstatus.com/api/v2/status.json',pageUrl:'https://www.githubstatus.com',features:['CI builds','Code hosting','Pull-request reviews'],owner:'Platform',criticality:'critical'},
{name:'Cloudflare',provider:'Cloudflare',statusUrl:'https://www.cloudflarestatus.com/api/v2/status.json',pageUrl:'https://www.cloudflarestatus.com',features:['CDN','DNS','Web application firewall'],owner:'Platform',criticality:'critical'},
{name:'Discord',provider:'Discord',statusUrl:'https://discordstatus.com/api/v2/status.json',pageUrl:'https://discordstatus.com',features:['Community','Support chat','Release announcements'],owner:'Support',criticality:'normal'},
{name:'OpenAI',provider:'OpenAI',statusUrl:'https://status.openai.com/api/v2/status.json',pageUrl:'https://status.openai.com',features:['AI chat','Embeddings','Content moderation'],owner:'AI',criticality:'high'},
{name:'Vercel',provider:'Vercel',statusUrl:'https://www.vercel-status.com/api/v2/status.json',pageUrl:'https://www.vercel-status.com',features:['Web hosting','Deploys','Preview environments'],owner:'Platform',criticality:'high'},
{name:'Atlassian',provider:'Atlassian',statusUrl:'https://status.atlassian.com/api/v2/status.json',pageUrl:'https://status.atlassian.com',features:['Jira','Confluence','Incident comms'],owner:'IT',criticality:'normal'}];
const RANK:Record<Indicator,number>={unknown:-1,none:0,maintenance:1,minor:2,major:3,critical:4};
export function severity(i:Indicator){return RANK[i]??-1}
// Statuspage uses none/minor/major/critical/maintenance, but real feeds vary:
// casing, whitespace, synonyms, missing status block with only components,
// or plain junk. Anything not positively read stays 'unknown'.
const SYNONYMS:Record<string,Indicator>={none:'none',operational:'none',ok:'none',up:'none',minor:'minor',degraded:'minor',degraded_performance:'minor',partial:'minor',partial_outage:'major',major:'major',major_outage:'major',critical:'critical',outage:'critical',down:'critical',maintenance:'maintenance',under_maintenance:'maintenance',scheduled_maintenance:'maintenance'};
export function normalizeIndicator(raw:unknown):Indicator{
 const k=String(raw??'').trim().toLowerCase().replace(/[\s-]+/g,'_');
 return SYNONYMS[k]??'unknown';
}
export function parseComponents(json:any):ComponentStatus[]{
 if(!json||typeof json!=='object'||!Array.isArray(json.components))return[];
 const out:ComponentStatus[]=[];
 for(const c of json.components){
  if(!c||typeof c!=='object')continue;
  const name=String(c.name??'').trim().slice(0,120)||'(unnamed component)';
  out.push({id:String(c.id??name).slice(0,120),name,status:normalizeIndicator(c.status),rawStatus:String(c.status??'').slice(0,60),group:!!c.group});
 }
 return out.slice(0,300);
}
// Worst KNOWN component; unknown components never mask a real outage and
// never read as operational. All-unknown / none present => 'unknown'.
export function worstComponent(components:ComponentStatus[]=[]):{status:Indicator;hasUnknown:boolean;worst:ComponentStatus|null}{
 const known=components.filter(c=>c.status!=='unknown');
 const hasUnknown=components.some(c=>c.status==='unknown');
 if(!known.length)return{status:'unknown',hasUnknown,worst:null};
 const worst=[...known].sort((a,b)=>severity(b.status)-severity(a.status)||a.name.localeCompare(b.name))[0];
 return{status:worst.status,hasUnknown,worst};
}
export function parseStatus(json:any):{indicator:Indicator;description:string;components:ComponentStatus[]}{
 if(!json||typeof json!=='object'||Array.isArray(json))return{indicator:'unknown',description:'Unrecognised status payload',components:[]};
 const components=parseComponents(json);
 let indicator=normalizeIndicator(json.status?.indicator);
 let description=typeof json.status?.description==='string'?json.status.description.trim():'';
 if(indicator==='unknown'&&components.length){
   indicator=worstComponent(components).status;
   if(indicator!=='unknown'&&!description)description='Derived from component statuses';
 }
 if(!description)description=indicator==='none'?'All Systems Operational':indicator==='unknown'?'No description':'Status: '+indicator;
 return{indicator,description,components};
}
export function isDown(i:Indicator){return i==='major'||i==='critical'}
export function isDegraded(i:Indicator){return i==='minor'||i==='maintenance'}
// Latest REAL check only — sample checks never drive status/metrics.
export function latest(checks:Check[]){const real=checks.filter(c=>!c.sample);return real.length?real[real.length-1]:null}
export function latestAny(checks:Check[]){return checks.length?checks[checks.length-1]:null}
// A dependency may map to one named component; that component's own status
// is then the effective status. Missing/unknown component => unknown,
// never the (possibly green) overall indicator.
export function effectiveIndicator(dep:Dependency,check:Check|null):Indicator{
 if(!check)return'unknown';
 if(dep.componentName){
  const c=(check.components||[]).find(x=>x.name.toLowerCase()===dep.componentName!.toLowerCase());
  return c?c.status:'unknown';
 }
 return check.indicator;
}
export function impactedFeatures(deps:Dependency[],history:Record<string,Check[]>){
 const out:{feature:string;dep:string;indicator:Indicator}[]=[];
 for(const d of deps){if(d.sample)continue;const ind=effectiveIndicator(d,latest(history[d.id]||[]));
  if(isDown(ind)||isDegraded(ind))for(const f of d.features)out.push({feature:f,dep:d.name,indicator:ind})}
 return out.sort((a,b)=>severity(b.indicator)-severity(a.indicator)||a.feature.localeCompare(b.feature));
}
// ---- Time-weighted uptime -------------------------------------------------
// Each known-status check is weighted by the time until the next check
// (the last one until `now`), capped per segment: time beyond the cap is
// unobserved => unknown => excluded from the denominator, as are unknown
// segments, sample checks, future checks and duplicate timestamps.
// Insufficient observed time => null (unknown), never 100% or 0%.
export const UPTIME_CAP_MS=2*3600000;
export const UPTIME_MIN_OBSERVED_MS=60000;
export function uptimeDetail(checks:Check[],now=Date.now(),capMs=UPTIME_CAP_MS){
 const sorted=[...checks].filter(c=>!c.sample&&Number.isFinite(c.at)&&c.at<=now).sort((a,b)=>a.at-b.at);
 const dedup:Check[]=[];
 for(const c of sorted){if(dedup.length&&dedup[dedup.length-1].at===c.at)dedup[dedup.length-1]=c;else dedup.push(c)}
 let upMs=0,knownMs=0;
 dedup.forEach((c,i)=>{
  const end=i+1<dedup.length?dedup[i+1].at:now;
  const w=Math.min(Math.max(0,end-c.at),capMs);
  if(c.indicator==='unknown'||w<=0)return;
  knownMs+=w;if(c.indicator==='none')upMs+=w;
 });
 return{upMs,knownMs,pct:knownMs>=UPTIME_MIN_OBSERVED_MS?Math.round(upMs/knownMs*1000)/10:null};
}
export function uptimePct(checks:Check[],now=Date.now()){return uptimeDetail(checks,now).pct}
// ---- MTTR: real, valid, resolved incidents only ---------------------------
export function incidentFlags(i:Incident,now=Date.now()):string[]{
 const f:string[]=[];
 if(i.sample)f.push('sample — excluded from metrics');
 if(!Number.isFinite(i.startedAt))f.push('invalid start date');
 else if(i.startedAt>now)f.push('starts in the future');
 if(i.resolvedAt!=null){
  if(!Number.isFinite(i.resolvedAt))f.push('invalid resolution date');
  else{
   if(i.resolvedAt>now)f.push('resolves in the future');
   if(Number.isFinite(i.startedAt)&&i.resolvedAt<=i.startedAt)f.push('resolved before/at start');
   if(Number.isFinite(i.startedAt)&&i.resolvedAt-i.startedAt>365*24*3600000)f.push('duration over a year — implausible');
  }
 }
 return f;
}
export function mttrMin(incidents:Incident[],now=Date.now()){
 const done=incidents.filter(i=>!i.sample&&i.resolvedAt!=null&&incidentFlags(i,now).length===0);
 if(!done.length)return null;
 return Math.round(done.reduce((s,i)=>s+(i.resolvedAt!-i.startedAt),0)/done.length/60000);
}
export function csvCell(v:string){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
export function incidentsCsv(deps:Dependency[],incidents:Incident[]){
 const name=(id:string)=>deps.find(d=>d.id===id)?.name||id;
 const real=incidents.filter(i=>!i.sample);
 const lines:string[]=[];
 if(incidents.some(i=>i.sample))lines.push('# SAMPLE incidents present in app — EXCLUDED from this export');
 lines.push('Dependency,Incident,Impact,Started,Resolved,DurationMin,Note,Source,Link');
 for(const i of real)lines.push([name(i.depId),i.title,i.impact,
  Number.isFinite(i.startedAt)?new Date(i.startedAt).toISOString():'invalid',
  i.resolvedAt!=null&&Number.isFinite(i.resolvedAt)?new Date(i.resolvedAt).toISOString():'open',
  i.resolvedAt!=null&&i.resolvedAt>i.startedAt?String(Math.round((i.resolvedAt-i.startedAt)/60000)):'',
  i.note,i.sourceUrl||'',safeHttpsUrl(i.link||'')].map(csvCell).join(','));
 return lines.join('\n');
}
// ---- URL safety (SSRF guard, basic) ----------------------------------------
function isPrivateIp(host:string):boolean{
 const h=host.toLowerCase().replace(/^\[|\]$/g,'');
 if(h==='::1'||h==='::'||h.startsWith('fe80:')||h.startsWith('fc')&&h.includes(':')||h.startsWith('fd')&&h.includes(':'))return true;
 const m=h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
 if(m){
  const[a,b]=[Number(m[1]),Number(m[2])];
  if([a,b,Number(m[3]),Number(m[4])].some(n=>n>255))return true;
  return a===0||a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||
   (a===169&&b===254)||(a===100&&b>=64&&b<=127)||a>=224;
 }
 // integer / hex IP encodings of loopback etc.
 if(/^\d+$/.test(h)||/^0x[0-9a-f]+$/i.test(h))return true;
 return false;
}
export function isBlockedHost(hostname:string):boolean{
 const h=hostname.toLowerCase().replace(/\.$/,'');
 return !h||h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local')||
  h.endsWith('.internal')||h==='metadata.google.internal'||h==='metadata'||
  isPrivateIp(h);
}
// Only https links with a public host and no credentials are ever rendered
// or exported. javascript:/data:/http: => '' (rejected).
export function safeHttpsUrl(raw:string):string{
 try{
  const u=new URL(String(raw||'').trim());
  if(u.protocol!=='https:'||u.username||u.password||isBlockedHost(u.hostname))return'';
  return u.toString();
 }catch{return''}
}
export function statuspageBase(statusUrl:string):string{
 return statusUrl.replace(/\/api\/v2\/(status|summary|incidents)\.json$/,'');
}
export const summaryUrl=(statusUrl:string)=>statuspageBase(statusUrl)+'/api/v2/summary.json';
export const incidentsUrl=(statusUrl:string)=>statuspageBase(statusUrl)+'/api/v2/incidents.json';
export interface CustomInput{name:string;statusUrl:string;features:string;owner:string;criticality?:Dependency['criticality'];componentName?:string}
// Accepts a Statuspage base URL (https://status.example.com[/path]) or its
// /api/v2/status.json|summary.json feed; normalises to the status feed.
export function validateCustomDependency(input:CustomInput,existing:Dependency[],ignoreId?:string):{ok:true;dep:Omit<Dependency,'id'>}|{ok:false;error:string}{
 const name=input.name.trim().replace(/\s+/g,' ');
 if(name.length<2||name.length>60)return{ok:false,error:'Name must be 2–60 characters.'};
 let url:URL;
 try{url=new URL(input.statusUrl.trim())}catch{return{ok:false,error:'Status URL is not a valid URL — paste the https://status.example.com base or its /api/v2/status.json feed.'}}
 if(url.protocol!=='https:')return{ok:false,error:'Status URL must start with https:// (plain http, javascript: and other schemes are not accepted).'};
 if(url.username||url.password)return{ok:false,error:'Remove the username/password from the URL — status pages are public.'};
 if(isBlockedHost(url.hostname))return{ok:false,error:'That host is localhost / a private or metadata address — OutageWire only reads public status pages.'};
 if(!url.hostname.includes('.'))return{ok:false,error:'Status URL host looks incomplete (no domain).'};
 let base=url.pathname.replace(/\/+$/,'');
 if(/\/api\/v2\/(status|summary|incidents)\.json$/.test(base))base=base.replace(/\/api\/v2\/(status|summary|incidents)\.json$/,'');
 else if(/\.json$/.test(base))return{ok:false,error:'That JSON path is not a Statuspage feed — use the base URL (https://status.example.com) or …/api/v2/status.json.'};
 url.search='';url.hash='';url.pathname=base+'/api/v2/status.json';
 const statusUrl=url.toString();
 const others=existing.filter(d=>d.id!==ignoreId);
 if(others.some(d=>d.statusUrl.replace(/\/$/,'')===statusUrl.replace(/\/$/,'')))return{ok:false,error:name+' is already on the wire (same status URL).'};
 if(others.some(d=>d.name.toLowerCase()===name.toLowerCase()))return{ok:false,error:'A dependency named “'+name+'” already exists — rename it or remove the old one first.'};
 const features=[...new Set(input.features.split(',').map(s=>s.trim()).filter(Boolean))].slice(0,12);
 const owner=input.owner.trim().slice(0,40)||'Platform';
 const componentName=(input.componentName||'').trim().slice(0,120);
 return{ok:true,dep:{name,provider:name,statusUrl,pageUrl:statuspageBase(statusUrl),features,owner,criticality:input.criticality??'high',...(componentName?{componentName}:{})}};
}
// ---- Real Statuspage history ----------------------------------------------
const IMPACTS:Record<string,Incident['impact']>={none:'minor',minor:'minor',major:'major',critical:'critical',maintenance:'minor'};
export function parseStatuspageIncidents(json:any,depId:string,sourceUrl:string,checkedAt=Date.now()):Incident[]{
 const list=Array.isArray(json?.incidents)?json.incidents:Array.isArray(json)?json:[];
 const out:Incident[]=[];
 for(const raw of list){
  if(!raw||typeof raw!=='object')continue;
  const ext=String(raw.id??'').trim().slice(0,120);
  const title=String(raw.name??raw.title??'').trim().slice(0,300);
  const startedAt=Date.parse(raw.started_at||raw.created_at||'');
  if(!title||!Number.isFinite(startedAt))continue; // unusable record, not guessed
  const resolvedRaw=raw.resolved_at||raw.completed_at||null;
  const resolvedAt=resolvedRaw?Date.parse(resolvedRaw):null;
  const status=String(raw.status??'').toLowerCase();
  out.push({
   id:ext?'sp-'+depId+'-'+ext:'sp-'+depId+'-'+startedAt+'-'+title.slice(0,24),
   depId,title,startedAt,
   resolvedAt:status==='resolved'||status==='completed'||status==='postmortem'
     ?(Number.isFinite(resolvedAt as number)?resolvedAt:null):null,
   impact:IMPACTS[String(raw.impact??'').toLowerCase()]??'major',
   note:'',externalId:ext||undefined,
   link:safeHttpsUrl(String(raw.shortlink??raw.link??''))||undefined,
   sourceUrl,checkedAt});
 }
 return out;
}
// Merge real incidents deduped by external id (then id): re-checking the
// same feed updates resolution/title in place, never duplicates. A local
// note the vendor feed does not carry is preserved.
export function mergeIncidents(existing:Incident[],incoming:Incident[]):{incidents:Incident[];added:number;updated:number}{
 const out=[...existing];let added=0,updated=0;
 for(const inc of incoming){
  const idx=out.findIndex(k=>k.depId===inc.depId&&!k.sample&&
   ((inc.externalId&&k.externalId===inc.externalId)||k.id===inc.id));
  if(idx>=0){
   const prev=out[idx];
   out[idx]={...prev,title:inc.title,impact:inc.impact,startedAt:inc.startedAt,
    resolvedAt:inc.resolvedAt,link:inc.link||prev.link,sourceUrl:inc.sourceUrl,
    checkedAt:inc.checkedAt,note:prev.note||inc.note};
   updated++;
  }else{out.push(inc);added++}
 }
 return{incidents:out.sort((a,b)=>b.startedAt-a.startedAt),added,updated};
}
async function fetchJson(url:string,timeoutMs:number,fetchFn:typeof fetch){
 const ctl=new AbortController();
 const timer=setTimeout(()=>ctl.abort(),timeoutMs);
 try{
  const r=await fetchFn(url,{signal:ctl.signal,headers:{Accept:'application/json'}});
  if(r.url&&!safeHttpsUrl(r.url))throw new Error('Status page redirected to a non-public or non-https address — refused');
  if(!r.ok)throw new Error('HTTP '+r.status+' from status page');
  try{return await r.json()}catch{throw new Error('Status page did not return JSON (not a Statuspage feed?)')}
 }catch(e:any){
  if(e?.name==='AbortError')throw new Error('Timed out after '+Math.round(timeoutMs/1000)+'s waiting for the status page');
  throw e;
 }finally{clearTimeout(timer)}
}
// Abort timer covers headers AND body parsing, and is always cleared.
export async function fetchStatus(statusUrl:string,timeoutMs=8000,fetchFn:typeof fetch=fetch):Promise<{indicator:Indicator;description:string;latencyMs:number;components:ComponentStatus[];sourceUrl:string}>{
 if(!safeHttpsUrl(statusUrl))throw new Error('Refused: status URL is not a public https address');
 const t0=Date.now();
 const json=await fetchJson(statusUrl,timeoutMs,fetchFn);
 return{...parseStatus(json),latencyMs:Date.now()-t0,components:parseComponents(json),sourceUrl:statusUrl};
}
export interface LiveResult{indicator:Indicator;description:string;latencyMs:number;components:ComponentStatus[];incidents:Incident[];sourceUrl:string;incidentsSourceUrl:string;checkedAt:number;incidentsError:string}
// Real history: /api/v2/summary.json (status + components + unresolved
// incidents) and /api/v2/incidents.json (incident history), deduped by id.
// Falls back to status.json if summary is unavailable; incident-history
// failure is reported, never silently treated as "no incidents ever".
export async function fetchLive(dep:Dependency,timeoutMs=8000,fetchFn:typeof fetch=fetch):Promise<LiveResult>{
 if(!safeHttpsUrl(dep.statusUrl))throw new Error('Refused: status URL is not a public https address');
 const checkedAt=Date.now();const t0=checkedAt;
 const sUrl=summaryUrl(dep.statusUrl),iUrl=incidentsUrl(dep.statusUrl);
 let parsed:{indicator:Indicator;description:string;components:ComponentStatus[]};
 let sourceUrl=sUrl;let summaryIncidents:Incident[]=[];
 try{
  const json=await fetchJson(sUrl,timeoutMs,fetchFn);
  parsed=parseStatus(json);
  summaryIncidents=parseStatuspageIncidents(json,dep.id,sUrl,checkedAt);
 }catch(summaryErr){
  const json=await fetchJson(dep.statusUrl,timeoutMs,fetchFn); // throws if this fails too
  parsed=parseStatus(json);sourceUrl=dep.statusUrl;
 }
 let incidents=summaryIncidents;let incidentsError='';
 try{
  const json=await fetchJson(iUrl,timeoutMs,fetchFn);
  incidents=mergeIncidents(summaryIncidents,parseStatuspageIncidents(json,dep.id,iUrl,checkedAt)).incidents;
 }catch(e:any){incidentsError='Incident history unavailable: '+String(e?.message||e)}
 return{...parsed,latencyMs:Date.now()-t0,incidents,sourceUrl,incidentsSourceUrl:iUrl,checkedAt,incidentsError};
}
const normTitle=(t:string)=>t.trim().toLowerCase().replace(/\s+/g,' ');
// Duplicate = same dependency already has an open incident, or same title
// logged for it within 6 hours (repeated Check-all / flapping feeds).
// Sample incidents never block a real one.
export function addIncidentDeduped(incidents:Incident[],candidate:Incident):{incidents:Incident[];added:boolean}{
 const dup=incidents.some(i=>!i.sample&&i.depId===candidate.depId&&(!i.resolvedAt||(normTitle(i.title)===normTitle(candidate.title)&&candidate.startedAt-i.startedAt<6*3600000&&candidate.startedAt>=i.startedAt)));
 return dup?{incidents,added:false}:{incidents:[candidate,...incidents],added:true};
}
export function dedupeIncidents(incidents:Incident[]):Incident[]{
 const byKey=new Map<string,Incident>();
 for(const i of incidents){
  const key=i.externalId?i.depId+'|ext|'+i.externalId:i.id;
  if(!byKey.has(key))byKey.set(key,i);
 }
 const out:Incident[]=[];
 for(const i of [...byKey.values()].sort((a,b)=>a.startedAt-b.startedAt)){
   const dup=!i.externalId&&out.some(k=>!k.externalId&&k.depId===i.depId&&!!k.sample===!!i.sample&&((!k.resolvedAt&&!i.resolvedAt)||(normTitle(k.title)===normTitle(i.title)&&i.startedAt-k.startedAt<6*3600000)));
   if(!dup)out.push(i);
 }
 return out.sort((a,b)=>b.startedAt-a.startedAt);
}
// ---- Sample purge ----------------------------------------------------------
// First live check / real add / import purges ALL sample data. Deps named
// in keepDepIds (the ones being live-checked — real presets) survive as
// real dependencies with their feature mapping; their sample history and
// every sample incident are dropped.
export function hasSample(s:WireState){return s.deps.some(d=>d.sample)||s.incidents.some(i=>i.sample)||Object.values(s.history).some(cs=>cs.some(c=>c.sample))}
export function purgeSample(s:WireState,keepDepIds:string[]=[]):WireState{
 const keep=new Set(keepDepIds);
 const deps=s.deps.filter(d=>!d.sample||keep.has(d.id)).map(d=>d.sample?{...d,sample:undefined}:d);
 const ids=new Set(deps.map(d=>d.id));
 const history:Record<string,Check[]>={};
 for(const d of deps)history[d.id]=(s.history[d.id]||[]).filter(c=>!c.sample);
 return{deps,history,incidents:s.incidents.filter(i=>!i.sample&&ids.has(i.depId))};
}
// ---- Backup export / import (round-trip, hostile-input safe) --------------
export function makeBackup(s:WireState,now=Date.now()){
 return{app:'outagewire',version:2,appVersion:APP_VERSION,exportedAt:new Date(now).toISOString(),
  containsSample:hasSample(s),deps:s.deps,history:s.history,incidents:s.incidents};
}
export function parseBackup(raw:unknown):{ok:true;state:WireState;containsSample:boolean}|{ok:false;error:string}{
 let obj:any=raw;
 if(typeof raw==='string'){try{obj=JSON.parse(raw)}catch{return{ok:false,error:'Backup is not valid JSON.'}}}
 if(!obj||typeof obj!=='object'||obj.app!=='outagewire'||!Array.isArray(obj.deps))
  return{ok:false,error:'Not an OutageWire backup (missing app/deps).'};
 const deps:Dependency[]=[];const seenUrl=new Set<string>();
 for(const d of obj.deps.slice(0,200)){
  if(!d||typeof d!=='object')continue;
  const statusUrl=safeHttpsUrl(String(d.statusUrl??''));
  if(!statusUrl||seenUrl.has(statusUrl))continue; // javascript:/private/dup feeds dropped
  seenUrl.add(statusUrl);
  deps.push({id:String(d.id||'d'+deps.length).slice(0,80),
   name:String(d.name||'Dependency').trim().slice(0,60)||'Dependency',
   provider:String(d.provider||d.name||'').slice(0,60),statusUrl,
   pageUrl:(safeHttpsUrl(String(d.pageUrl??''))||statuspageBase(statusUrl)).replace(/\/$/,''),
   features:Array.isArray(d.features)?d.features.map((f:any)=>String(f).slice(0,80)).filter(Boolean).slice(0,12):[],
   owner:String(d.owner||'Platform').slice(0,40),
   criticality:['critical','high','normal'].includes(d.criticality)?d.criticality:'high',
   ...(d.componentName?{componentName:String(d.componentName).slice(0,120)}:{}),
   ...(d.sample?{sample:true}:{})});
 }
 const ids=new Set(deps.map(d=>d.id));
 const history:Record<string,Check[]>={};
 for(const d of deps){
  const cs=Array.isArray(obj.history?.[d.id])?obj.history[d.id]:[];
  history[d.id]=cs.filter((c:any)=>c&&Number.isFinite(c.at)).slice(-500).map((c:any)=>({
   at:c.at,indicator:normalizeIndicator(c.indicator),description:String(c.description||'').slice(0,300),
   latencyMs:Number.isFinite(c.latencyMs)?c.latencyMs:null,error:String(c.error||'').slice(0,300),
   ...(c.sourceUrl&&safeHttpsUrl(String(c.sourceUrl))?{sourceUrl:safeHttpsUrl(String(c.sourceUrl))}:{}),
   ...(Array.isArray(c.components)?{components:parseComponents({components:c.components.map((x:any)=>({id:x?.id,name:x?.name,status:x?.rawStatus??x?.status,group:x?.group}))})}:{}),
   ...(c.sample?{sample:true}:{})})).sort((a:Check,b:Check)=>a.at-b.at);
 }
 const incidents:Incident[]=[];
 for(const i of (Array.isArray(obj.incidents)?obj.incidents:[]).slice(0,2000)){
  if(!i||typeof i!=='object'||!ids.has(i.depId)||!Number.isFinite(i.startedAt))continue;
  incidents.push({id:String(i.id||'i'+incidents.length).slice(0,160),depId:i.depId,
   title:String(i.title||'Incident').slice(0,300),startedAt:i.startedAt,
   resolvedAt:Number.isFinite(i.resolvedAt)?i.resolvedAt:null,
   impact:['minor','major','critical'].includes(i.impact)?i.impact:'major',
   note:String(i.note||'').slice(0,1000),
   ...(i.externalId?{externalId:String(i.externalId).slice(0,120)}:{}),
   ...(safeHttpsUrl(String(i.link??''))?{link:safeHttpsUrl(String(i.link))}:{}),
   ...(safeHttpsUrl(String(i.sourceUrl??''))?{sourceUrl:safeHttpsUrl(String(i.sourceUrl))}:{}),
   ...(Number.isFinite(i.checkedAt)?{checkedAt:i.checkedAt}:{}),
   ...(i.sample?{sample:true}:{})});
 }
 const state={deps,history,incidents:dedupeIncidents(incidents)};
 return{ok:true,state,containsSample:hasSample(state)};
}
// SAMPLE edition — explicit "Load sample" only; every timestamp relative to
// now, labelled, and excluded from every metric even before it is purged.
export function sampleData(now=Date.now()):WireState{
 const H=3600000;
 const deps:Dependency[]=PRESETS.map((p,i)=>({...p,id:'sample'+i,sample:true}));
 const history:Record<string,Check[]>={};
 deps.forEach((d,idx)=>{
   history[d.id]=Array.from({length:48},(_,k)=>{
     const hoursAgo=47-k;
     let indicator:Indicator='none';let description='All Systems Operational (SAMPLE)';
     if(idx===3&&hoursAgo<=2){indicator='major';description='Partial outage affecting API responses (SAMPLE)'}
     else if(idx===1&&hoursAgo===0){indicator='minor';description='Partially degraded service in some regions (SAMPLE)'}
     else if(idx===4&&(hoursAgo===20||hoursAgo===19)){indicator='minor';description='Elevated build queue times (SAMPLE)'}
     else if(idx===2&&hoursAgo===30){indicator='maintenance';description='Scheduled maintenance (SAMPLE)'}
     else if(idx===0&&hoursAgo===26){indicator='minor';description='Actions runs delayed (SAMPLE)'}
     else if(idx===5&&hoursAgo===5){indicator='unknown';description='Check failed (SAMPLE)'}
     return{at:now-hoursAgo*H,indicator,description,latencyMs:indicator==='unknown'?null:120+((k*53+idx*97)%420),error:indicator==='unknown'?'Timed out (SAMPLE)':'',sample:true} as Check;
   });
 });
 const incidents:Incident[]=[
  {id:'inc1',depId:'sample3',title:'OpenAI: Partial outage affecting API responses (SAMPLE)',startedAt:now-2*H-14*60000,resolvedAt:null,impact:'major',note:'AI chat on fallback model; embeddings queueing.',sample:true},
  {id:'inc2',depId:'sample1',title:'Cloudflare: Partially degraded service in some regions (SAMPLE)',startedAt:now-38*60000,resolvedAt:null,impact:'minor',note:'CDN cache-hit ratio dipping in EU; DNS unaffected.',sample:true},
  {id:'inc3',depId:'sample4',title:'Vercel: Elevated build queue times (SAMPLE)',startedAt:now-20*H,resolvedAt:now-18*H-30*60000,impact:'minor',note:'Preview deploys delayed ~40 min.',sample:true},
  {id:'inc4',depId:'sample0',title:'GitHub: Actions runs delayed (SAMPLE)',startedAt:now-26*H,resolvedAt:now-24*H-30*60000,impact:'minor',note:'CI queued up to 25 min.',sample:true},
  {id:'inc5',depId:'sample3',title:'OpenAI: Elevated API error rates (SAMPLE)',startedAt:now-3*24*H,resolvedAt:now-3*24*H+52*60000,impact:'major',note:'Retry storm from our side made it worse.',sample:true},
  {id:'inc6',depId:'sample2',title:'Discord: Scheduled maintenance (SAMPLE)',startedAt:now-30*H,resolvedAt:now-29*H-15*60000,impact:'minor',note:'Announced in advance.',sample:true}];
 return{deps,history,incidents};
}
export function blankData():WireState{return{deps:[],history:{},incidents:[]}}
