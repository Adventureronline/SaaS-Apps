export type State='up'|'degraded'|'down'|'unknown';
export interface Integration{id:string;name:string;provider:string;url:string;method:'GET'|'HEAD';expected:number;keyword:string;timeoutMs:number;intervalMin:number;owner:string;criticality:'critical'|'high'|'normal';slowMs:number;sample?:boolean}
export interface Check{at:number;state:State;latencyMs:number|null;status:number|null;error:string;mode:'full'|'reachable-only';sample?:boolean}
export interface Incident{id:string;integrationId:string;openedAt:number;closedAt:number|null;reason:string}
export const PRESETS:Omit<Integration,'id'>[]=[
{name:'GitHub Status',provider:'GitHub',url:'https://www.githubstatus.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'critical',slowMs:2000},
{name:'Cloudflare Status',provider:'Cloudflare',url:'https://www.cloudflarestatus.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'critical',slowMs:2000},
{name:'Discord Status',provider:'Discord',url:'https://discordstatus.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Support',criticality:'normal',slowMs:2000},
{name:'OpenAI Status',provider:'OpenAI',url:'https://status.openai.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'AI',criticality:'high',slowMs:2000},
{name:'Vercel Status',provider:'Vercel',url:'https://www.vercel-status.com/api/v2/status.json',method:'GET',expected:200,keyword:'indicator',timeoutMs:8000,intervalMin:5,owner:'Platform',criticality:'high',slowMs:2000},
{name:'JSONPlaceholder API',provider:'JSONPlaceholder',url:'https://jsonplaceholder.typicode.com/posts/1',method:'GET',expected:200,keyword:'userId',timeoutMs:8000,intervalMin:5,owner:'Engineering',criticality:'normal',slowMs:2000},
{name:'httpbin 200',provider:'httpbin',url:'https://httpbin.org/status/200',method:'GET',expected:200,keyword:'',timeoutMs:8000,intervalMin:5,owner:'Engineering',criticality:'normal',slowMs:2000}];
export function classify(status:number|null,expected:number,latency:number|null,slowMs:number,keywordOk:boolean,err=''): {state:State;error:string}{
 if(err) return {state:'down',error:err};
 if(status===null) return {state:'unknown',error:'no response'};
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
export function uptime(checks:Check[],since:number):number|null{
 const c=checks.filter(x=>x.at>=since&&x.state!=='unknown'); if(!c.length)return null;
 return Math.round(1000*c.filter(x=>x.state==='up').length/c.length)/10;
}
export function applyCheck(prev:State|undefined,check:Check,incidents:Incident[],integrationId:string):Incident[]{
 let out=[...incidents];
 const open=out.find(i=>i.integrationId===integrationId&&!i.closedAt);
 if((check.state==='down'||check.state==='degraded')&&!open) out.push({id:Math.random().toString(36).slice(2),integrationId,openedAt:check.at,closedAt:null,reason:check.error||check.state});
 if(check.state==='up'&&open) out=out.map(i=>i===open?{...i,closedAt:check.at}:i);
 return out;
}
export function mttr(incidents:Incident[]):number|null{
 const c=incidents.filter(i=>i.closedAt); if(!c.length)return null;
 return Math.round(c.reduce((a,i)=>a+(i.closedAt!-i.openedAt),0)/c.length/60000);
}
export const csvCell=(v:string)=>{const s=/^[=+\-@]/.test(v)?"'"+v:v;return `"${s.replace(/"/g,'""')}"`};
export function toCsv(items:Integration[]):string{
 const h='name,provider,url,method,expected,keyword,timeoutMs,intervalMin,owner,criticality,slowMs';
 return [h,...items.map(i=>[i.name,i.provider,i.url,i.method,i.expected,i.keyword,i.timeoutMs,i.intervalMin,i.owner,i.criticality,i.slowMs].map(x=>csvCell(String(x))).join(','))].join('\n');
}
export function parseCsv(text:string):Integration[]{
 const lines=text.trim().split(/\r?\n/); if(lines.length<2)return[];
 const split=(l:string)=>{const o:string[]=[];let c='',q=false;for(let i=0;i<l.length;i++){const ch=l[i];if(q){if(ch==='"'&&l[i+1]==='"'){c+='"';i++}else if(ch==='"')q=false;else c+=ch}else if(ch==='"')q=true;else if(ch===','){o.push(c);c=''}else c+=ch}o.push(c);return o};
 const head=split(lines[0]).map(s=>s.trim().toLowerCase());
 return lines.slice(1).map(l=>{const v=split(l);const g=(k:string)=>v[head.indexOf(k)]?.trim()||'';
  return {id:Math.random().toString(36).slice(2),name:g('name')||'Unnamed',provider:g('provider'),url:g('url'),method:(g('method')==='HEAD'?'HEAD':'GET') as 'GET'|'HEAD',expected:+g('expected')||200,keyword:g('keyword'),timeoutMs:+g('timeoutms')||8000,intervalMin:+g('intervalmin')||5,owner:g('owner'),criticality:(['critical','high'].includes(g('criticality'))?g('criticality'):'normal') as Integration['criticality'],slowMs:+g('slowms')||2000};
 }).filter(i=>/^https:\/\//.test(i.url));
}
export function samples(now=Date.now()):{items:Integration[];history:Record<string,Check[]>;incidents:Incident[]}{
 const items=PRESETS.slice(0,4).map((p,i)=>({...p,id:'sample'+i,sample:true}));
 const history:Record<string,Check[]>={};
 items.forEach((it,idx)=>{history[it.id]=Array.from({length:24},(_,k)=>{const down=idx===2&&k>18&&k<22;const slow=idx===1&&k===23;return{at:now-(23-k)*3600000,state:down?'down':slow?'degraded':'up',latencyMs:down?null:180+((k*37+idx*91)%420)+(slow?2400:0),status:down?503:200,error:down?'HTTP 503, expected 200':slow?'slow':'',mode:'full',sample:true} as Check})});
 const incidents:Incident[]=[{id:'sinc',integrationId:items[2].id,openedAt:now-5*3600000,closedAt:now-2*3600000,reason:'HTTP 503 (sample)'}];
 return{items,history,incidents};
}
export type Display='UNKNOWN'|'UP'|'SUSPECT'|'DOWN'|'RECOVERING'|'DEGRADED';
export function displayState(checks:Check[]):Display{
 const c=checks.filter(x=>x.mode==='full'); if(!c.length)return'UNKNOWN';
 const last=c[c.length-1]; if(last.state==='degraded')return'DEGRADED';
 let run=0; for(let i=c.length-1;i>=0;i--){if(c[i].state===last.state)run++;else break}
 const prev=c[c.length-run-1];
 if(last.state==='down')return run>=3?'DOWN':'SUSPECT';
 if(last.state==='up'&&prev?.state==='down')return run>=2?'UP':'RECOVERING';
 return'UP';
}
export function validateUrl(u:string,allowLocal=false):string{
 let url:URL; try{url=new URL(u)}catch{return'invalid URL'}
 if(!['https:','http:'].includes(url.protocol))return'only http/https';
 if(url.username||url.password)return'credentials in URL not allowed — no secrets v1';
 const h=url.hostname.toLowerCase();
 if(/^(169\.254\.|metadata\.google|100\.100\.100\.200)/.test(h))return'metadata/link-local blocked';
 if(!allowLocal&&(/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1)/.test(h)))return'localhost/LAN needs per-monitor opt-in';
 return'';
}
export const redactUrl=(u:string)=>u.replace(/([?&](token|key|secret|password|auth)=)[^&]*/gi,'$1REDACTED');
export function percentile(vals:number[],p:number):number|null{if(!vals.length)return null;const s=[...vals].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p/100*s.length))]}
export function weightedUptime(checks:Check[],since:number,now:number,intervalMs:number):{pct:number|null;coverage:number}{
 const c=checks.filter(x=>x.at>=since&&x.mode==='full'&&x.state!=='unknown').sort((a,b)=>a.at-b.at);
 let up=0,total=0; c.forEach((x,i)=>{const end=Math.min(now,(c[i+1]?.at??now),x.at+2*intervalMs);const d=Math.max(0,end-x.at);total+=d;if(x.state==='up')up+=d});
 return{pct:total?Math.round(1000*up/total)/10:null,coverage:Math.round(100*total/Math.max(1,now-since))};
}
