export type State='up'|'degraded'|'down'|'unknown';
export interface Integration{id:string;name:string;provider:string;url:string;method:'GET'|'HEAD';expected:number;keyword:string;timeoutMs:number;intervalMin:number;owner:string;criticality:'critical'|'high'|'normal';slowMs:number;allowLocal?:boolean;sample?:boolean}
export interface Check{at:number;state:State;latencyMs:number|null;status:number|null;error:string;mode:'full'|'reachable-only';sample?:boolean}
export interface Incident{id:string;integrationId:string;openedAt:number;closedAt:number|null;reason:string;sample?:boolean}
export const PRESETS:Omit<Integration,'id'>[]=[
{name:'GitHub Status',provider:'GitHub',url:'https://www.githubstatus.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'critical',slowMs:2000},
{name:'Cloudflare Status',provider:'Cloudflare',url:'https://www.cloudflarestatus.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'critical',slowMs:2000},
{name:'Discord Status',provider:'Discord',url:'https://discordstatus.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Support',criticality:'normal',slowMs:2000},
{name:'OpenAI Status',provider:'OpenAI',url:'https://status.openai.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'AI',criticality:'high',slowMs:2000},
{name:'Vercel Status',provider:'Vercel',url:'https://www.vercel-status.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'high',slowMs:2000},
{name:'JSONPlaceholder API',provider:'JSONPlaceholder',url:'https://jsonplaceholder.typicode.com/posts/1',method:'GET',expected:200,keyword:'userId',timeoutMs:8000,intervalMin:5,owner:'Engineering',criticality:'normal',slowMs:2000},
{name:'Stripe Status',provider:'Stripe',url:'https://status.stripe.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Payments',criticality:'critical',slowMs:2000},
{name:'Atlassian Status',provider:'Atlassian',url:'https://status.atlassian.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'normal',slowMs:2000},
{name:'Datadog Status',provider:'Datadog',url:'https://status.datadoghq.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'high',slowMs:2000},
{name:'Sentry Status',provider:'Sentry',url:'https://status.sentry.io/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Engineering',criticality:'normal',slowMs:2000},
{name:'npm Status',provider:'npm',url:'https://status.npmjs.org/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Engineering',criticality:'normal',slowMs:2000},
{name:'Docker Status',provider:'Docker',url:'https://status.docker.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'normal',slowMs:2000},
{name:'Twilio Status',provider:'Twilio',url:'https://status.twilio.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Support',criticality:'high',slowMs:2000},
{name:'PagerDuty Status',provider:'PagerDuty',url:'https://status.pagerduty.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'high',slowMs:2000},
{name:'httpbin 200',provider:'httpbin',url:'https://httpbin.org/status/200',method:'GET',expected:200,keyword:'',timeoutMs:8000,intervalMin:5,owner:'Engineering',criticality:'normal',slowMs:2000}];
export function classify(status:number|null,expected:number,latency:number|null,slowMs:number,keywordOk:boolean,err=''): {state:State;error:string}{
 if(err) return {state:'down',error:err};
 if(status===null) return {state:'unknown',error:'no response'};
 // 429 is the monitor being throttled, not the integration being down —
 // unless 429 is exactly what this monitor expects.
 if(status===429&&expected!==429) return {state:'degraded',error:'throttled (429) — not counted down'};
 if(status!==expected) return {state:'down',error:`HTTP ${status}, expected ${expected}`};
 if(!keywordOk) return {state:'degraded',error:'expected keyword missing in body'};
 if(latency!==null&&latency>slowMs) return {state:'degraded',error:`slow: ${latency}ms > ${slowMs}ms`};
 return {state:'up',error:''};
}
export function errorClass(e:unknown,aborted:boolean):string{
 if(aborted) return 'timeout';
 const m=e instanceof Error?e.message:String(e);
 if(/failed to fetch|networkerror|load failed/i.test(m)) return 'network/CORS-blocked (browser cannot distinguish DNS, offline, or CORS)';
 return m;
}
// A 429 says something about the monitor, not the integration: it is neutral
// for streaks and excluded from uptime. Slow/keyword degraded still counts
// against uptime (the integration answered, but wrongly or too slowly).
export const isNeutral=(c:Check)=>c.mode!=='full'||c.state==='unknown'||c.state==='degraded'||c.status===429;
export function uptime(checks:Check[],since:number):number|null{
 const c=checks.filter(x=>!x.sample&&x.at>=since&&x.mode==='full'&&x.state!=='unknown'&&x.status!==429); if(!c.length)return null;
 return Math.round(1000*c.filter(x=>x.state==='up').length/c.length)/10;
}
// Opens/closes a single incident record. The 3-down / 2-up thresholds live in
// displayState(); callers invoke this only on the DOWN / recovered transition.
// A lone degraded check never opens an incident.
export function applyCheck(_prev:State|undefined,check:Check,incidents:Incident[],integrationId:string,openedAt?:number):Incident[]{
 let out=[...incidents];
 const open=out.find(i=>i.integrationId===integrationId&&!i.closedAt);
 if(check.state==='down'&&!open) out.push({id:Math.random().toString(36).slice(2),integrationId,openedAt:openedAt??check.at,closedAt:null,reason:check.error||check.state});
 if(check.state==='up'&&open) out=out.map(i=>i===open?{...i,closedAt:check.at}:i);
 return out;
}
export function mttr(incidents:Incident[]):number|null{
 const c=incidents.filter(i=>i.closedAt&&!i.sample); if(!c.length)return null;
 return Math.round(c.reduce((a,i)=>a+(i.closedAt!-i.openedAt),0)/c.length/60000);
}
export const csvCell=(v:string)=>{const s=/^[=+\-@\t\r]/.test(v)?"'"+v:v;return `"${s.replace(/"/g,'""')}"`};
export function toCsv(items:Integration[]):string{
 const h='name,provider,url,method,expected,keyword,timeoutMs,intervalMin,owner,criticality,slowMs,allowLocal,sample';
 return [h,...items.map(i=>[i.name,i.provider,i.url,i.method,i.expected,i.keyword,i.timeoutMs,i.intervalMin,i.owner,i.criticality,i.slowMs,i.allowLocal?'true':'false',i.sample?'SAMPLE':''].map(x=>csvCell(String(x))).join(','))].join('\n');
}
export function parseCsv(text:string):Integration[]{
 const lines=text.trim().split(/\r?\n/); if(lines.length<2)return[];
 const split=(l:string)=>{const o:string[]=[];let c='',q=false;for(let i=0;i<l.length;i++){const ch=l[i];if(q){if(ch==='"'&&l[i+1]==='"'){c+='"';i++}else if(ch==='"')q=false;else c+=ch}else if(ch==='"')q=true;else if(ch===','){o.push(c);c=''}else c+=ch}o.push(c);return o};
 const head=split(lines[0]).map(s=>s.trim().toLowerCase());
 return lines.slice(1).map(l=>{const v=split(l);const g=(k:string)=>v[head.indexOf(k)]?.trim()||'';
  const allowLocal=g('allowlocal')==='true';
  return {id:Math.random().toString(36).slice(2),name:g('name')||'Unnamed',provider:g('provider'),url:g('url'),method:(g('method')==='HEAD'?'HEAD':'GET') as 'GET'|'HEAD',expected:Math.min(599,Math.max(100,+g('expected')||200)),keyword:g('keyword'),timeoutMs:Math.min(20000,Math.max(1000,+g('timeoutms')||8000)),intervalMin:Math.min(1440,Math.max(1,+g('intervalmin')||5)),owner:g('owner'),criticality:(['critical','high'].includes(g('criticality'))?g('criticality'):'normal') as Integration['criticality'],slowMs:Math.max(0,+g('slowms')||2000),allowLocal};
 // Imported rows get the same SSRF guard as hand-typed ones: a CSV must not
 // smuggle in a metadata/LAN monitor the form would have rejected.
 }).filter(i=>validateUrl(i.url,i.allowLocal)==='').filter((i,idx,a)=>a.findIndex(x=>x.url===i.url)===idx); // dedupe re-import by URL
}
// Sample history is generated relative to `now` at the monitors' own 5-minute
// interval over the last 12 hours, so uptime/coverage/MTTR on screen are the
// same numbers the real rules would produce from this history: one closed
// Discord outage (incident opens at the first 503, closes at the confirming
// second success), one slow Cloudflare spell (degraded, no incident), one
// throttled GitHub check (429, neutral), OpenAI currently slow.
export function samples(now=Date.now()):{items:Integration[];history:Record<string,Check[]>;incidents:Incident[]}{
 const items=PRESETS.slice(0,4).map((p,i)=>({...p,id:'sample'+i,sample:true}));
 const step=5*60000, end=now-2*60000, n=145; // 12h at 5-min intervals
 const base=[140,110,190,260];
 const history:Record<string,Check[]>={};
 let discordFirstDown=0,discordConfirmUp=0;
 items.forEach((it,idx)=>{
  history[it.id]=Array.from({length:n},(_,k)=>{
   const at=end-(n-1-k)*step, agoMin=(end-at)/60000;
   const jitter=Math.round(45*Math.sin(k*1.7+idx*2.3)+30*Math.sin(k*0.43+idx));
   let c:Check={at,state:'up',latencyMs:Math.max(35,base[idx]+jitter),status:200,error:'',mode:'full',sample:true};
   if(idx===2&&agoMin<=200&&agoMin>=155){ // ~45 min outage, ended ~2.5h ago
    c={at,state:'down',latencyMs:null,status:503,error:'HTTP 503, expected 200',mode:'full',sample:true};
    if(!discordFirstDown)discordFirstDown=at;
   }
   if(idx===2&&agoMin<155&&agoMin>=145&&!discordConfirmUp)discordConfirmUp=at; // 2nd success
   if(idx===1&&agoMin<=305&&agoMin>=285){const lat=2400+((k*137)%700);c={at,state:'degraded',latencyMs:lat,status:200,error:`slow: ${lat}ms > 2000ms`,mode:'full',sample:true}}
   if(idx===0&&agoMin===60)c={at,state:'degraded',latencyMs:210,status:429,error:'throttled (429) — not counted down',mode:'full',sample:true};
   if(idx===3&&agoMin<=10){const lat=2550+((k*89)%420);c={at,state:'degraded',latencyMs:lat,status:200,error:`slow: ${lat}ms > 2000ms`,mode:'full',sample:true}}
   return c;
  });
 });
 const incidents:Incident[]=[{id:'sinc',integrationId:items[2].id,openedAt:discordFirstDown,closedAt:discordConfirmUp,reason:'HTTP 503, expected 200 (sample)',sample:true}];
 return{items,history,incidents};
}
export type Display='UNKNOWN'|'UP'|'SUSPECT'|'DOWN'|'RECOVERING'|'DEGRADED';
// State machine: 3 consecutive down = DOWN, 2 consecutive up after a DOWN =
// recovered. Degraded/unknown/429 checks are neutral — they neither advance
// nor reset a streak (a throttled check mid-outage must not hide the outage,
// and one slow check must not restart recovery). A degraded latest check
// still displays DEGRADED unless the underlying streak is already DOWN.
export function displayState(checks:Check[]):Display{
 const full=checks.filter(x=>x.mode==='full');
 const meaningful=full.filter(x=>x.state==='up'||x.state==='down');
 if(!meaningful.length)return full.some(x=>x.state==='degraded')?'DEGRADED':'UNKNOWN';
 const last=meaningful[meaningful.length-1];
 let run=0; for(let i=meaningful.length-1;i>=0;i--){if(meaningful[i].state===last.state)run++;else break}
 const prevState=meaningful[meaningful.length-run-1]?.state;
 let prevRun=0; for(let i=meaningful.length-run-1;i>=0;i--){if(meaningful[i].state===prevState)prevRun++;else break}
 let base:Display;
 if(last.state==='down')base=run>=3?'DOWN':'SUSPECT';
 else base=(prevState==='down'&&prevRun>=3&&run<2)?'RECOVERING':'UP';
 const latest=full[full.length-1];
 if(latest.state==='degraded'&&base!=='DOWN')return'DEGRADED';
 return base;
}
// First down of the current down-streak (incident opened_at), neutrals skipped.
export function streakStart(checks:Check[]):number|null{
 const m=checks.filter(x=>x.mode==='full'&&(x.state==='up'||x.state==='down'));
 if(!m.length||m[m.length-1].state!=='down')return null;
 let i=m.length-1; while(i>0&&m[i-1].state==='down')i--;
 return m[i].at;
}
const METADATA_HOSTS=new Set(['metadata.google.internal','metadata.google','instance-data','instance-data-compute']);
function ipv4Reason(parts:number[],allowLocal:boolean):string{
 const[a,b]=parts;
 if(a===169&&b===254)return'metadata/link-local blocked';
 if(a===0||a>=240)return'reserved address blocked';
 const lan=a===127||a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);
 if(lan&&!allowLocal)return'localhost/LAN needs per-monitor opt-in';
 return'';
}
export function validateUrl(u:string,allowLocal=false):string{
 let url:URL; try{url=new URL(u)}catch{return'invalid URL'}
 if(!['https:','http:'].includes(url.protocol))return'only http/https';
 if(url.username||url.password)return'credentials in URL not allowed — no secrets v1';
 if(url.port==='0')return'invalid port';
 const h=url.hostname.toLowerCase().replace(/^\[|\]$/g,'').replace(/\.$/,'');
 if(!h)return'missing hostname';
 if(METADATA_HOSTS.has(h))return'metadata/link-local blocked';
 // Non-canonical IP spellings (2130706433, 0x7f000001, 0177.0.0.1) are
 // parsed as loopback by some resolvers — reject rather than reinterpret.
 if(/^[0-9]+$/.test(h)||/^0x[0-9a-f]+$/i.test(h))return'non-canonical IP form blocked';
 if(/^[0-9a-fx.]+$/i.test(h)&&h.includes('.')&&!/^\d+\.\d+\.\d+\.\d+$/.test(h))return'non-canonical IP form blocked';
 const quad=h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
 if(quad){
  if(quad.slice(1).some(p=>p.length>1&&p.startsWith('0')))return'non-canonical IP form blocked';
  const parts=quad.slice(1).map(Number);
  if(parts.some(p=>p>255))return'invalid IP address';
  return ipv4Reason(parts,allowLocal);
 }
 if(h.includes(':')){ // IPv6 literal
  if(h==='::')return'reserved address blocked';
  if(h==='fd00:ec2::254')return'metadata/link-local blocked';
  const mapped=h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if(mapped)return ipv4Reason(mapped[1].split('.').map(Number),allowLocal);
  const mappedHex=h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/); // URL parsers normalize to this
  if(mappedHex){const hi=parseInt(mappedHex[1],16),lo=parseInt(mappedHex[2],16);return ipv4Reason([hi>>8,hi&255,lo>>8,lo&255],allowLocal)}
  if(/^fe[89ab]/.test(h))return'metadata/link-local blocked';
  if(h==='::1'||/^f[cd]/.test(h))return allowLocal?'':'localhost/LAN needs per-monitor opt-in';
  return'';
 }
 if(h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local'))
  return allowLocal?'':'localhost/LAN needs per-monitor opt-in';
 return'';
}
export const redactUrl=(u:string)=>u.replace(/([?&](?:token|key|api[-_]?key|secret|password|auth|access_token|sig|signature|credential)=)[^&]*/gi,'$1REDACTED');
export function percentile(vals:number[],p:number):number|null{
 if(!vals.length)return null;
 const s=[...vals].sort((a,b)=>a-b);
 return s[Math.min(s.length-1,Math.max(0,Math.ceil(p/100*s.length)-1))]; // nearest-rank
}
export function weightedUptime(checks:Check[],since:number,now:number,intervalMs:number):{pct:number|null;coverage:number}{
 // Segment boundaries come from the next check of any kind, so an excluded
 // 429/unknown minute is credited to nobody instead of extending the last up.
 const c=checks.filter(x=>!x.sample&&x.at>=since&&x.mode==='full').sort((a,b)=>a.at-b.at);
 let up=0,total=0; c.forEach((x,i)=>{if(x.state==='unknown'||x.status===429)return;const end=Math.min(now,(c[i+1]?.at??now),x.at+2*intervalMs);const d=Math.max(0,end-x.at);total+=d;if(x.state==='up')up+=d});
 return{pct:total?Math.round(1000*up/total)/10:null,coverage:Math.min(100,Math.round(100*total/Math.max(1,now-since)))};
}
export function relativeTime(t:number,now=Date.now()):string{
 const s=Math.round((now-t)/1000);
 if(s<45)return'just now';
 const m=Math.round(s/60); if(m<60)return`${m}m ago`;
 const h=Math.round(m/60); if(h<24)return`${h}h ago`;
 return`${Math.round(h/24)}d ago`;
}

// ---- Advance pass v0.3.0 ----
export const VERSION='0.3.0';
export interface StoreLike{items:Integration[];history:Record<string,Check[]>;incidents:Incident[]}
// First real data purges SAMPLE: sample monitors/history/incidents removed;
// a sample monitor being live-checked is kept but unmarked with clean history.
export function purgeSamples<T extends StoreLike>(store:T,keepId?:string):T{
 const items=store.items.filter(i=>!i.sample||i.id===keepId).map(i=>i.id===keepId?{...i,sample:false}:i);
 const ids=new Set(items.map(i=>i.id));const history:Record<string,Check[]>={};
 for(const id of ids)history[id]=(store.history[id]||[]).filter(c=>!c.sample);
 return{...store,items,history,incidents:store.incidents.filter(i=>!i.sample&&ids.has(i.integrationId))};
}
export const hasSample=(s:StoreLike)=>s.items.some(i=>i.sample)||s.incidents.some(i=>i.sample)||Object.values(s.history).flat().some(c=>c.sample);
// Alert webhook: http/https only, no credentials, no private/metadata targets.
export function validateWebhookUrl(u:string):string{
 if(!u)return'';
 const err=validateUrl(u,false); if(err)return err;
 try{const url=new URL(u); if(url.protocol!=='https:'&&url.protocol!=='http:')return'only http/https'}catch{return'invalid URL'}
 return'';
}
// Payload carries no secrets: no headers/tokens, URL query secrets redacted.
export function buildAlertPayload(it:Integration,state:string,check:Check){
 return{app:'IntegrationPulse',version:VERSION,monitor:it.name,provider:it.provider,state,
  checkedAt:new Date(check.at).toISOString(),status:check.status,latencyMs:check.latencyMs,
  error:check.error.replace(/([?&](?:token|key|secret|password|auth)=)[^&\s]*/gi,'$1REDACTED'),
  url:redactUrl(it.url),source:'device-observed'};
}
export function makeBackup<T extends StoreLike>(store:T){return{app:'IntegrationPulse',version:VERSION,exportedAt:new Date().toISOString(),sample:hasSample(store),store}}
export function parseBackup(text:string):StoreLike|null{
 try{const raw=JSON.parse(text);const s=(raw&&raw.store)?raw.store:raw;
  if(!s||!Array.isArray(s.items))return null;
  const seen=new Set<string>();
  const items:Integration[]=s.items.filter((i:Integration)=>i&&typeof i.url==='string'&&validateUrl(i.url,!!i.allowLocal)===''&&!seen.has(i.url)&&(seen.add(i.url),true)).slice(0,20);
  const ids=new Set(items.map((i:Integration)=>i.id));const history:Record<string,Check[]>={};
  for(const id of ids)if(Array.isArray(s.history?.[id]))history[id]=s.history[id].filter((c:Check)=>c&&typeof c.at==='number').slice(-200);
  return{items,history,incidents:(Array.isArray(s.incidents)?s.incidents:[]).filter((i:Incident)=>i&&ids.has(i.integrationId))};
 }catch{return null}
}
export function editIntegration(items:Integration[],id:string,patch:Partial<Integration>):Integration[]{
 return items.map(i=>i.id===id?{...i,...patch,id:i.id,sample:false}:i);
}
