export type Indicator='none'|'minor'|'major'|'critical'|'maintenance'|'unknown';
export interface Dependency{id:string;name:string;provider:string;statusUrl:string;pageUrl:string;features:string[];owner:string;criticality:'critical'|'high'|'normal';sample?:boolean}
export interface Check{at:number;indicator:Indicator;description:string;latencyMs:number|null;error:string;sample?:boolean}
export interface Incident{id:string;depId:string;title:string;startedAt:number;resolvedAt:number|null;impact:'minor'|'major'|'critical';note:string;sample?:boolean}
export const PRESETS:Omit<Dependency,'id'>[]=[
{name:'GitHub',provider:'GitHub',statusUrl:'https://www.githubstatus.com/api/v2/status.json',pageUrl:'https://www.githubstatus.com',features:['CI builds','Code hosting'],owner:'Platform',criticality:'critical'},
{name:'Cloudflare',provider:'Cloudflare',statusUrl:'https://www.cloudflarestatus.com/api/v2/status.json',pageUrl:'https://www.cloudflarestatus.com',features:['CDN','DNS'],owner:'Platform',criticality:'critical'},
{name:'Discord',provider:'Discord',statusUrl:'https://discordstatus.com/api/v2/status.json',pageUrl:'https://discordstatus.com',features:['Community','Support chat'],owner:'Support',criticality:'normal'},
{name:'OpenAI',provider:'OpenAI',statusUrl:'https://status.openai.com/api/v2/status.json',pageUrl:'https://status.openai.com',features:['AI chat','Embeddings'],owner:'AI',criticality:'high'},
{name:'Vercel',provider:'Vercel',statusUrl:'https://www.vercel-status.com/api/v2/status.json',pageUrl:'https://www.vercel-status.com',features:['Web hosting','Deploys'],owner:'Platform',criticality:'high'},
{name:'Atlassian',provider:'Atlassian',statusUrl:'https://status.atlassian.com/api/v2/status.json',pageUrl:'https://status.atlassian.com',features:['Jira','Confluence'],owner:'IT',criticality:'normal'}];
export function parseStatus(json:any):{indicator:Indicator;description:string}{
 const ind=String(json?.status?.indicator??'').toLowerCase();
 const ok:Indicator[]=['none','minor','major','critical','maintenance'];
 return {indicator:(ok.includes(ind as Indicator)?ind:'unknown') as Indicator,description:String(json?.status?.description??'No description')};
}
export function isDown(i:Indicator){return i==='major'||i==='critical'}
export function isDegraded(i:Indicator){return i==='minor'||i==='maintenance'}
export function latest(checks:Check[]){return checks.length?checks[checks.length-1]:null}
export function impactedFeatures(deps:Dependency[],history:Record<string,Check[]>){
 const out:{feature:string;dep:string;indicator:Indicator}[]=[];
 for(const d of deps){const l=latest(history[d.id]||[]);if(l&&(isDown(l.indicator)||isDegraded(l.indicator)))for(const f of d.features)out.push({feature:f,dep:d.name,indicator:l.indicator})}
 return out;
}
export function uptimePct(checks:Check[]){const real=checks.filter(c=>c.indicator!=='unknown');if(!real.length)return null;return Math.round(real.filter(c=>c.indicator==='none').length/real.length*1000)/10}
export function mttrMin(incidents:Incident[]){const done=incidents.filter(i=>i.resolvedAt);if(!done.length)return null;return Math.round(done.reduce((s,i)=>s+(i.resolvedAt!-i.startedAt),0)/done.length/60000)}
export function csvCell(v:string){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
export function incidentsCsv(deps:Dependency[],incidents:Incident[]){
 const name=(id:string)=>deps.find(d=>d.id===id)?.name||id;
 return ['Dependency,Incident,Impact,Started,Resolved,DurationMin,Note',...incidents.map(i=>[name(i.depId),i.title,i.impact,new Date(i.startedAt).toISOString(),i.resolvedAt?new Date(i.resolvedAt).toISOString():'open',i.resolvedAt?String(Math.round((i.resolvedAt-i.startedAt)/60000)):'',i.note].map(csvCell).join(','))].join('\n');
}
export function sampleData(){
 const now=Date.now();
 const deps:Dependency[]=PRESETS.slice(0,5).map((p,i)=>({...p,id:'sample'+i,sample:true}));
 const history:Record<string,Check[]>={};
 deps.forEach((d,idx)=>{history[d.id]=Array.from({length:12},(_,k)=>{
   const bad=idx===3&&k>=9; const minor=idx===1&&k===11;
   return {at:now-(11-k)*3600000,indicator:bad?'major':minor?'minor':'none',description:bad?'Partial outage (SAMPLE)':minor?'Minor degradation (SAMPLE)':'All Systems Operational',latencyMs:140+((k*53+idx*97)%380),error:'',sample:true} as Check})});
 const incidents:Incident[]=[
  {id:'inc1',depId:'sample3',title:'OpenAI partial outage (SAMPLE)',startedAt:now-2*3600000,resolvedAt:null,impact:'major',note:'AI chat degraded; fallback model on',sample:true},
  {id:'inc2',depId:'sample0',title:'GitHub Actions delay (SAMPLE)',startedAt:now-26*3600000,resolvedAt:now-24.5*3600000,impact:'minor',note:'CI queued',sample:true}];
 return {deps,history,incidents};
}
