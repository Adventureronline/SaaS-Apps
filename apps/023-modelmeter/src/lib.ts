export type Price={model:string;provider:string;input:number;output:number;cached?:number;asOf:string;source:string;note?:string}
export type Usage={id:string;date:string;model:string;feature:string;inputTokens:number;outputTokens:number;cachedTokens:number;calls:number;sample?:boolean}
export const PRICES:Price[]=[
 {model:'gpt-5.4-mini',provider:'OpenAI',input:.75,output:4.5,cached:.075,asOf:'2026-12-05',source:'https://goingstellar.ro/research/llm-api-prices-per-million-tokens-december-2026-openai-anthropic-gemini-mistral-xai-deepseek/'},
 {model:'claude-sonnet-5.6',provider:'Anthropic',input:2,output:10,cached:.1,asOf:'2026-12-28',source:'https://aicostdesk.com/cost/anthropic-api-cost'},
 {model:'claude-haiku-5.5',provider:'Anthropic',input:.1,output:.5,cached:.01,asOf:'2026-12-28',source:'https://aicostdesk.com/cost/anthropic-api-cost',note:'≤100K prompt; >100K is $0.50/$2.50 — edit if that is your traffic'},
 {model:'gemini-3.8-flash',provider:'Google',input:.75,output:3.75,cached:.075,asOf:'2026-12-31',source:'https://broadrouter.com/tools/gemini-api-cost-calculator/',note:'Promo through 2026-12-31; $1.50/$7.50 from 2027-01-01 — update price then'},
 {model:'gemini-3.5-flash-lite',provider:'Google',input:.3,output:2.5,cached:.03,asOf:'2026-12-31',source:'https://broadrouter.com/tools/gemini-api-cost-calculator/'},
 {model:'gemini-2.5-flash-lite',provider:'Google',input:.1,output:.4,cached:.01,asOf:'2026-12-31',source:'https://broadrouter.com/tools/gemini-api-cost-calculator/'},
]
export const norm=(s:string)=>s.trim().toLowerCase().replace(/[\s_]+/g,'-')
export const findPrice=(m:string,prices:Price[])=>prices.find(p=>norm(p.model)===norm(m))
export function cost(u:Usage,prices:Price[]){const p=findPrice(u.model,prices);if(!p)return null;const cached=Math.min(Math.max(u.cachedTokens||0,0),Math.max(u.inputTokens,0));const fresh=Math.max(u.inputTokens,0)-cached;return (fresh*p.input+cached*(p.cached??p.input)+Math.max(u.outputTokens,0)*p.output)/1e6}
export function summarize(rows:Usage[],prices:Price[]){
 const priced=rows.map(r=>({...r,cost:cost(r,prices)}));const known=priced.filter(r=>r.cost!=null);const unknown=priced.filter(r=>r.cost==null)
 const group=(k:'model'|'feature'|'date')=>{const m=new Map<string,{key:string;cost:number;calls:number;tokens:number}>();for(const r of known){const e=m.get(r[k])||{key:r[k],cost:0,calls:0,tokens:0};e.cost+=r.cost!;e.calls+=r.calls;e.tokens+=r.inputTokens+r.outputTokens;m.set(r[k],e)}return [...m.values()].sort((a,b)=>b.cost-a.cost)}
 const total=known.reduce((a,r)=>a+r.cost!,0);const dates=[...new Set(rows.map(r=>r.date))].sort();const days=dates.length?Math.max(1,(Date.parse(dates[dates.length-1])-Date.parse(dates[0]))/864e5+1):0
 const daily=days?total/days:0;const now=new Date();const dim=new Date(now.getFullYear(),now.getMonth()+1,0).getDate();const projected=daily*dim
 return {total,unknown,byModel:group('model'),byFeature:group('feature'),byDay:group('date').sort((a,b)=>a.key.localeCompare(b.key)),calls:rows.reduce((a,r)=>a+r.calls,0),tokens:rows.reduce((a,r)=>a+r.inputTokens+r.outputTokens,0),days,daily,projected,priced}
}
export function switchSaving(rows:Usage[],prices:Price[],from:string,to:string){const target=findPrice(to,prices);if(!target)return null;let cur=0,next=0,n=0;for(const r of rows.filter(r=>norm(r.model)===norm(from))){const c=cost(r,prices);if(c==null)continue;cur+=c;next+=cost({...r,model:to},prices)!;n++}return {rows:n,current:cur,switched:next,saving:cur-next,pct:cur?100*(cur-next)/cur:0}}
export function estimate(calls:number,inPer:number,outPer:number,model:string,prices:Price[],cachedPct=0){const p=findPrice(model,prices);if(!p||[calls,inPer,outPer].some(x=>!isFinite(x)||x<0))return null;const inp=calls*inPer,out=calls*outPer,cached=inp*Math.min(100,Math.max(0,cachedPct))/100;return {calls,inputTokens:inp,outputTokens:out,cachedTokens:cached,cost:cost({id:'e',date:'',model,feature:'estimate',inputTokens:inp,outputTokens:out,cachedTokens:cached,calls},prices)!}}
const num=(v:unknown)=>{const n=Number(String(v??'').replace(/[,_\s]/g,''));return isFinite(n)&&n>=0?n:NaN}
function validDate(s:string){if(!/^\d{4}-\d{2}-\d{2}/.test(s))return false;const d=new Date(s.slice(0,10)+'T00:00:00Z');return !isNaN(+d)&&d.toISOString().slice(0,10)===s.slice(0,10)}
function row(o:Record<string,unknown>,i:number):Usage|null{const g=(...ks:string[])=>{for(const k of ks){const hit=Object.keys(o).find(x=>norm(x)===norm(k));if(hit!=null&&o[hit]!==''&&o[hit]!=null)return o[hit]}return undefined}
 const date=String(g('date','day','timestamp','created')??'').slice(0,10),model=String(g('model','model_id','deployment')??'').trim();const inp=num(g('input_tokens','inputTokens','prompt_tokens','input')),out=num(g('output_tokens','outputTokens','completion_tokens','output'));if(!validDate(date)||!model||isNaN(inp)||isNaN(out))return null
 const cached=num(g('cached_tokens','cachedTokens','cache_read_tokens'));const calls=num(g('calls','requests','count'))
 return {id:`imp-${Date.now()}-${i}`,date,model,feature:String(g('feature','app','route','tag')??'untagged').trim()||'untagged',inputTokens:inp,outputTokens:out,cachedTokens:isNaN(cached)?0:Math.min(cached,inp),calls:isNaN(calls)?1:calls}}
export function parseCSV(text:string){const lines=text.trim().split(/\r?\n/).filter(Boolean);if(lines.length<2)return{rows:[] as Usage[],errors:['Need a header row plus data']};const split=(l:string)=>{const a:string[]=[];let c='',q=false;for(let i=0;i<l.length;i++){if(l[i]=='"'){if(q&&l[i+1]=='"'){c+='"';i++}else q=!q}else if(l[i]==','&&!q){a.push(c);c=''}else c+=l[i]}a.push(c);return a.map(x=>x.trim())};const h=split(lines[0]);const rows:Usage[]=[];let bad=0;lines.slice(1).forEach((l,i)=>{const v=split(l);const o=Object.fromEntries(h.map((k,j)=>[k,v[j]]));const r=row(o,i);if(r)rows.push(r);else bad++});return{rows,errors:bad?[`Skipped ${bad} invalid row(s) — bad date/model/tokens are never guessed`]:[]}}
export function parseImport(text:string){const t=text.trim();if(!t)return{rows:[] as Usage[],errors:['Paste CSV or JSON first']};if(t.startsWith('{')||t.startsWith('[')){try{const j=JSON.parse(t);const arr=Array.isArray(j)?j:(j.usage||j.rows||j.data);if(!Array.isArray(arr))return{rows:[],errors:['JSON must be an array or {usage:[...]}']};const rows:Usage[]=[];let bad=0;arr.forEach((o:any,i:number)=>{const r=o&&typeof o==='object'?row(o,i):null;if(r)rows.push(r);else bad++});return{rows,errors:bad?[`Skipped ${bad} invalid row(s)`]:[]}}catch{return{rows:[],errors:['Invalid JSON']}}}return parseCSV(t)}
export const safeCell=(s:unknown)=>{const v=String(s??'');return /^[=+\-@\t\r]/.test(v)?"'"+v:v}
export function toCSV(rows:Usage[],prices:Price[]){const esc=(v:unknown)=>`"${safeCell(v).replace(/"/g,'""')}"`;return ['date,model,feature,calls,input_tokens,cached_tokens,output_tokens,cost_usd_or_unknown',...rows.map(r=>{const c=cost(r,prices);return [r.date,r.model,r.feature,r.calls,r.inputTokens,r.cachedTokens,r.outputTokens,c==null?'unknown':c.toFixed(6)].map(esc).join(',')})].join('\n')}
export const safeUrl=(u:string)=>/^https?:\/\//i.test(u)?u:'#'
export const money=(n:number)=>'$'+n.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:n<1?4:2})
export function sample():Usage[]{const d=(n:number)=>new Date(Date.now()-n*864e5).toISOString().slice(0,10);return [
 {id:'s1',date:d(2),model:'claude-sonnet-5.6',feature:'support-chat (SAMPLE)',inputTokens:4200000,outputTokens:900000,cachedTokens:3000000,calls:8200,sample:true},
 {id:'s2',date:d(1),model:'gemini-3.5-flash-lite',feature:'classifier (SAMPLE)',inputTokens:9000000,outputTokens:700000,cachedTokens:0,calls:45000,sample:true},
 {id:'s3',date:d(0),model:'gpt-5.4-mini',feature:'summaries (SAMPLE)',inputTokens:2600000,outputTokens:1100000,cachedTokens:500000,calls:3100,sample:true},
 {id:'s4',date:d(0),model:'claude-haiku-5.5',feature:'support-chat (SAMPLE)',inputTokens:1800000,outputTokens:420000,cachedTokens:900000,calls:6100,sample:true},
]}
