export type Indicator='none'|'minor'|'major'|'critical'|'maintenance'|'unknown';
export interface Dependency{id:string;name:string;provider:string;statusUrl:string;pageUrl:string;features:string[];owner:string;criticality:'critical'|'high'|'normal';sample?:boolean}
export interface Check{at:number;indicator:Indicator;description:string;latencyMs:number|null;error:string;sample?:boolean}
export interface Incident{id:string;depId:string;title:string;startedAt:number;resolvedAt:number|null;impact:'minor'|'major'|'critical';note:string;sample?:boolean}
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
const SYNONYMS:Record<string,Indicator>={none:'none',operational:'none',ok:'none',up:'none',minor:'minor',degraded:'minor',partial:'minor',partial_outage:'major',major:'major',major_outage:'major',critical:'critical',outage:'critical',down:'critical',maintenance:'maintenance',under_maintenance:'maintenance',scheduled_maintenance:'maintenance'};
export function normalizeIndicator(raw:unknown):Indicator{
 const k=String(raw??'').trim().toLowerCase().replace(/[\s-]+/g,'_');
 return SYNONYMS[k]??'unknown';
}
export function parseStatus(json:any):{indicator:Indicator;description:string}{
 if(!json||typeof json!=='object'||Array.isArray(json))return{indicator:'unknown',description:'Unrecognised status payload'};
 let indicator=normalizeIndicator(json.status?.indicator);
 let description=typeof json.status?.description==='string'?json.status.description.trim():'';
 if(indicator==='unknown'&&Array.isArray(json.components)){
   for(const c of json.components){const ci=normalizeIndicator(c?.status);if(severity(ci)>severity(indicator))indicator=ci;}
   if(indicator!=='unknown'&&!description)description='Derived from component statuses';
 }
 if(!description)description=indicator==='none'?'All Systems Operational':indicator==='unknown'?'No description':'Status: '+indicator;
 return{indicator,description};
}
export function isDown(i:Indicator){return i==='major'||i==='critical'}
export function isDegraded(i:Indicator){return i==='minor'||i==='maintenance'}
export function latest(checks:Check[]){return checks.length?checks[checks.length-1]:null}
export function impactedFeatures(deps:Dependency[],history:Record<string,Check[]>){
 const out:{feature:string;dep:string;indicator:Indicator}[]=[];
 for(const d of deps){const l=latest(history[d.id]||[]);if(l&&(isDown(l.indicator)||isDegraded(l.indicator)))for(const f of d.features)out.push({feature:f,dep:d.name,indicator:l.indicator})}
 return out.sort((a,b)=>severity(b.indicator)-severity(a.indicator)||a.feature.localeCompare(b.feature));
}
export function uptimePct(checks:Check[]){const real=checks.filter(c=>c.indicator!=='unknown');if(!real.length)return null;return Math.round(real.filter(c=>c.indicator==='none').length/real.length*1000)/10}
export function mttrMin(incidents:Incident[]){const done=incidents.filter(i=>i.resolvedAt&&i.resolvedAt>i.startedAt);if(!done.length)return null;return Math.round(done.reduce((s,i)=>s+(i.resolvedAt!-i.startedAt),0)/done.length/60000)}
export function csvCell(v:string){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
export function incidentsCsv(deps:Dependency[],incidents:Incident[]){
 const name=(id:string)=>deps.find(d=>d.id===id)?.name||id;
 return ['Dependency,Incident,Impact,Started,Resolved,DurationMin,Note',...incidents.map(i=>[name(i.depId),i.title,i.impact,new Date(i.startedAt).toISOString(),i.resolvedAt?new Date(i.resolvedAt).toISOString():'open',i.resolvedAt?String(Math.round((i.resolvedAt-i.startedAt)/60000)):'',i.note].map(csvCell).join(','))].join('\n');
}
export interface CustomInput{name:string;statusUrl:string;features:string;owner:string;criticality?:Dependency['criticality']}
export function validateCustomDependency(input:CustomInput,existing:Dependency[]):{ok:true;dep:Omit<Dependency,'id'>}|{ok:false;error:string}{
 const name=input.name.trim().replace(/\s+/g,' ');
 if(name.length<2||name.length>60)return{ok:false,error:'Name must be 2–60 characters.'};
 let url:URL;
 try{url=new URL(input.statusUrl.trim())}catch{return{ok:false,error:'Status URL is not a valid URL — paste the full https://…/api/v2/status.json address.'}}
 if(url.protocol!=='https:')return{ok:false,error:'Status URL must start with https:// (plain http is not accepted).'};
 if(url.username||url.password)return{ok:false,error:'Remove the username/password from the URL — status pages are public.'};
 if(!url.hostname.includes('.'))return{ok:false,error:'Status URL host looks incomplete (no domain).'};
 if(!/\/api\/v2\/status\.json$/.test(url.pathname))return{ok:false,error:'URL must end in /api/v2/status.json — that is the Statuspage JSON feed OutageWire reads. The human status page itself will not parse.'};
 url.search='';url.hash='';
 const statusUrl=url.toString();
 if(existing.some(d=>d.statusUrl.replace(/\/$/,'')===statusUrl.replace(/\/$/,'')))return{ok:false,error:name+' is already on the wire (same status URL).'};
 if(existing.some(d=>d.name.toLowerCase()===name.toLowerCase()))return{ok:false,error:'A dependency named “'+name+'” already exists — rename it or remove the old one first.'};
 const features=[...new Set(input.features.split(',').map(s=>s.trim()).filter(Boolean))].slice(0,12);
 const owner=input.owner.trim().slice(0,40)||'Platform';
 return{ok:true,dep:{name,provider:name,statusUrl,pageUrl:statusUrl.replace(/\/api\/v2\/status\.json$/,''),features,owner,criticality:input.criticality??'high'}};
}
// Abort timer covers headers AND body parsing, and is always cleared.
export async function fetchStatus(statusUrl:string,timeoutMs=8000,fetchFn:typeof fetch=fetch):Promise<{indicator:Indicator;description:string;latencyMs:number}>{
 const ctl=new AbortController();
 const timer=setTimeout(()=>ctl.abort(),timeoutMs);
 const t0=Date.now();
 try{
   const r=await fetchFn(statusUrl,{signal:ctl.signal,headers:{Accept:'application/json'}});
   if(!r.ok)throw new Error('HTTP '+r.status+' from status page');
   let json:any;
   try{json=await r.json()}catch{throw new Error('Status page did not return JSON (not a Statuspage /api/v2/status.json feed?)')}
   const p=parseStatus(json);
   return{...p,latencyMs:Date.now()-t0};
 }catch(e:any){
   if(e?.name==='AbortError')throw new Error('Timed out after '+Math.round(timeoutMs/1000)+'s waiting for the status page');
   throw e;
 }finally{clearTimeout(timer)}
}
const normTitle=(t:string)=>t.trim().toLowerCase().replace(/\s+/g,' ');
// Duplicate = same dependency already has an open incident, or same title
// logged for it within 6 hours (repeated Check-all / flapping feeds).
export function addIncidentDeduped(incidents:Incident[],candidate:Incident):{incidents:Incident[];added:boolean}{
 const dup=incidents.some(i=>i.depId===candidate.depId&&(!i.resolvedAt||(normTitle(i.title)===normTitle(candidate.title)&&candidate.startedAt-i.startedAt<6*3600000&&candidate.startedAt>=i.startedAt)));
 return dup?{incidents,added:false}:{incidents:[candidate,...incidents],added:true};
}
export function dedupeIncidents(incidents:Incident[]):Incident[]{
 const seen=new Set<string>();const out:Incident[]=[];
 for(const i of [...incidents].sort((a,b)=>a.startedAt-b.startedAt)){
   const key=i.depId+'|'+normTitle(i.title)+'|'+Math.floor(i.startedAt/(6*3600000));
   const openKey=i.depId+'|open';
   if(seen.has(key)||(!i.resolvedAt&&seen.has(openKey)))continue;
   seen.add(key);if(!i.resolvedAt)seen.add(openKey);out.push(i);
 }
 return out.sort((a,b)=>b.startedAt-a.startedAt);
}
// SAMPLE edition — every timestamp relative to now.
export function sampleData(now=Date.now()){
 const H=3600000;
 const deps:Dependency[]=PRESETS.map((p,i)=>({...p,id:'sample'+i,sample:true}));
 const history:Record<string,Check[]>={};
 deps.forEach((d,idx)=>{
   history[d.id]=Array.from({length:48},(_,k)=>{
     const hoursAgo=47-k;
     let indicator:Indicator='none';let description='All Systems Operational';
     if(idx===3&&hoursAgo<=2){indicator='major';description='Partial outage affecting API responses (SAMPLE)'}
     else if(idx===1&&hoursAgo===0){indicator='minor';description='Partially degraded service in some regions (SAMPLE)'}
     else if(idx===4&&(hoursAgo===20||hoursAgo===19)){indicator='minor';description='Elevated build queue times (SAMPLE)'}
     else if(idx===2&&hoursAgo===30){indicator='maintenance';description='Scheduled maintenance (SAMPLE)'}
     else if(idx===0&&hoursAgo===26){indicator='minor';description='Actions runs delayed (SAMPLE)'}
     else if(idx===5&&hoursAgo===5){indicator='unknown';description='Check failed'}
     return{at:now-hoursAgo*H,indicator,description,latencyMs:indicator==='unknown'?null:120+((k*53+idx*97)%420),error:indicator==='unknown'?'Timed out after 8s waiting for the status page (SAMPLE)':'',sample:true} as Check;
   });
 });
 const incidents:Incident[]=[
  {id:'inc1',depId:'sample3',title:'OpenAI: Partial outage affecting API responses (SAMPLE)',startedAt:now-2*H-14*60000,resolvedAt:null,impact:'major',note:'AI chat on fallback model; embeddings queueing. Customer banner drafted, not yet sent.',sample:true},
  {id:'inc2',depId:'sample1',title:'Cloudflare: Partially degraded service in some regions (SAMPLE)',startedAt:now-38*60000,resolvedAt:null,impact:'minor',note:'CDN cache-hit ratio dipping in EU; DNS unaffected. Watching, no customer impact yet.',sample:true},
  {id:'inc3',depId:'sample4',title:'Vercel: Elevated build queue times (SAMPLE)',startedAt:now-20*H,resolvedAt:now-18*H-30*60000,impact:'minor',note:'Preview deploys delayed ~40 min; production hosting unaffected.',sample:true},
  {id:'inc4',depId:'sample0',title:'GitHub: Actions runs delayed (SAMPLE)',startedAt:now-26*H,resolvedAt:now-24*H-30*60000,impact:'minor',note:'CI queued up to 25 min; merges paused briefly, then drained.',sample:true},
  {id:'inc5',depId:'sample3',title:'OpenAI: Elevated API error rates (SAMPLE)',startedAt:now-3*24*H,resolvedAt:now-3*24*H+52*60000,impact:'major',note:'Retry storm from our side made it worse; backoff cap shipped after.',sample:true},
  {id:'inc6',depId:'sample2',title:'Discord: Scheduled maintenance (SAMPLE)',startedAt:now-30*H,resolvedAt:now-29*H-15*60000,impact:'minor',note:'Announced in advance; support chat banner posted beforehand.',sample:true}];
 return{deps,history,incidents};
}
export function blankData(){return{deps:[] as Dependency[],history:{} as Record<string,Check[]>,incidents:[] as Incident[]}}
