
export type Row={id:string;date:string;provider:string;service:string;resource:string;amount:number;currency:string;team:string;product:string;env:string;utilization:number|null;tags:string;sample?:boolean};
export const uid=()=>Math.random().toString(36).slice(2,9);
export const sample:Row[]=[
{id:'1',date:'2026-12-01',provider:'AWS',service:'EC2',resource:'api-prod-1',amount:1240,currency:'USD',team:'Platform',product:'Core API',env:'prod',utilization:72,tags:'team=platform;env=prod',sample:true},
{id:'2',date:'2026-12-01',provider:'AWS',service:'RDS',resource:'db-prod',amount:860,currency:'USD',team:'Platform',product:'Core API',env:'prod',utilization:64,tags:'team=platform;env=prod',sample:true},
{id:'3',date:'2026-12-01',provider:'AWS',service:'EC2',resource:'old-worker',amount:420,currency:'USD',team:'',product:'',env:'',utilization:3,tags:'',sample:true},
{id:'4',date:'2026-12-01',provider:'GCP',service:'Compute',resource:'ml-train',amount:980,currency:'USD',team:'Data',product:'ML',env:'dev',utilization:18,tags:'team=data;env=dev',sample:true},
{id:'5',date:'2026-12-01',provider:'Azure',service:'Storage',resource:'backups',amount:210,currency:'EUR',team:'Ops',product:'Backup',env:'prod',utilization:null,tags:'team=ops;env=prod',sample:true},
{id:'6',date:'2026-11-01',provider:'AWS',service:'EC2',resource:'api-prod-1',amount:3300,currency:'USD',team:'Platform',product:'Core API',env:'prod',utilization:70,tags:'team=platform;env=prod',sample:true}];
export function parseCSV(text:string):Row[]{const lines=text.trim().split(/\r?\n/).filter(Boolean);if(lines.length<2)return[];const split=(l:string)=>{const o:string[]=[];let c='',q=false;for(const ch of l){if(ch==='"')q=!q;else if(ch===','&&!q){o.push(c.trim());c=''}else c+=ch}o.push(c.trim());return o};const h=split(lines[0]).map(x=>x.toLowerCase());const get=(v:string[],...ks:string[])=>{for(const k of ks){const i=h.indexOf(k);if(i>=0&&v[i])return v[i]}return''};
return lines.slice(1).map(l=>{const v=split(l);const tags=get(v,'tags','tag');const tag=(k:string)=>{const m=tags.match(new RegExp(k+'[=:]\\s*([^;|]+)','i'));return m?m[1].trim():''};const util=get(v,'utilization','utilisation','cpu','usage_pct');return{id:uid(),date:get(v,'date','month','billing_date')||new Date().toISOString().slice(0,10),provider:get(v,'provider','cloud','vendor')||'Unknown',service:get(v,'service')||'Service',resource:get(v,'resource','resource_id','name')||'resource',amount:parseFloat(get(v,'amount','cost','total').replace(/[^0-9.-]/g,''))||0,currency:(get(v,'currency')||'USD').toUpperCase(),team:get(v,'team','owner')||tag('team'),product:get(v,'product','app')||tag('product'),env:get(v,'env','environment')||tag('env'),utilization:util?parseFloat(util):null,tags}}).filter(r=>r.amount!==0)}
export const guard=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s;
export function toCSV(rows:Row[]){return 'date,provider,service,resource,amount,currency,team,product,env,utilization,tags\n'+rows.map(r=>[r.date,r.provider,r.service,r.resource,r.amount,r.currency,r.team,r.product,r.env,r.utilization??'',r.tags].map(x=>`"${guard(String(x)).replace(/"/g,'""')}"`).join(',')).join('\n')}
export type Rates=Record<string,number>;
export function convert(r:Row,home:string,rates:Rates){if(r.currency===home)return r.amount;const from=rates[r.currency],to=rates[home];if(!from||!to)return null;return r.amount/from*to}
export function analyze(rows:Row[],home:string,rates:Rates){
 const conv=rows.map(r=>({...r,home:convert(r,home,rates)})).filter(r=>r.home!==null) as (Row&{home:number})[];
 const months=[...new Set(conv.map(r=>r.date.slice(0,7)))].sort();const latest=months[months.length-1]||'';
 const cur=conv.filter(r=>r.date.startsWith(latest));
 const total=cur.reduce((s,r)=>s+r.home,0);
 const by=(k:'team'|'product'|'env'|'provider'|'service')=>{const m=new Map<string,number>();cur.forEach(r=>m.set(r[k]||'Untagged',(m.get(r[k]||'Untagged')||0)+r.home));return[...m].map(([name,amount])=>({name,amount,pct:total?amount/total*100:0})).sort((a,b)=>b.amount-a.amount)};
 const untagged=cur.filter(r=>!r.team||!r.product||!r.env);
 const idle=cur.filter(r=>r.utilization!==null&&r.utilization<10);
 const low=cur.filter(r=>r.utilization!==null&&r.utilization>=10&&r.utilization<30);
 const dev=cur.filter(r=>/dev|test|staging/i.test(r.env));
 const findings=[
  ...untagged.map(r=>({sev:'HIGH',text:`Untagged ${r.resource} (${r.provider} ${r.service}) — ${home} ${r.home.toFixed(0)}/mo missing ${[!r.team&&'team',!r.product&&'product',!r.env&&'env'].filter(Boolean).join('/')}`})),
  ...idle.map(r=>({sev:'HIGH',text:`Idle ${r.resource} at ${r.utilization}% utilisation — ${home} ${r.home.toFixed(0)}/mo, stop or downsize`})),
  ...low.map(r=>({sev:'MEDIUM',text:`Low use ${r.resource} at ${r.utilization}% — ${home} ${r.home.toFixed(0)}/mo, rightsizing candidate`})),
  ...dev.filter(r=>total&&r.home>total*0.15).map(r=>({sev:'MEDIUM',text:`Non-prod ${r.resource} (${r.env}) is ${home} ${r.home.toFixed(0)}/mo — schedule off-hours shutdown`}))];
 const monthly=months.map(m=>({month:m,total:conv.filter(r=>r.date.startsWith(m)).reduce((s,r)=>s+r.home,0)}));
 let growth=0;if(monthly.length>1&&monthly[monthly.length-2].total>0)growth=(monthly[monthly.length-1].total/monthly[monthly.length-2].total-1)*100;
 const forecast=Array.from({length:6},(_,i)=>({month:`+${i+1} mo`,total:total*Math.pow(1+Math.max(-20,Math.min(30,growth))/100,i+1)}));
 return{total,latest,byTeam:by('team'),byProduct:by('product'),byEnv:by('env'),byProvider:by('provider'),untagged:untagged.reduce((s,r)=>s+r.home,0),idleCost:idle.reduce((s,r)=>s+r.home,0),findings,monthly,growth,forecast,excluded:rows.length-conv.length}}
