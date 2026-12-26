export interface Sub { id:string; tool:string; vendor:string; category:string; owner:string; department:string;
  amount:number; currency:string; cycle:'monthly'|'annual'|'quarterly'; seats:number; renewal:string;
  noticeDays:number; contractEnd:string; autoRenew:boolean; criticality:'critical'|'important'|'nice'; sample?:boolean }
export const uid=()=>Math.random().toString(36).slice(2,10);
export const monthly=(s:Sub)=> s.cycle==='monthly'?s.amount : s.cycle==='annual'?s.amount/12 : s.amount/3;
export const toHome=(amt:number,cur:string,home:string,rates:Record<string,number>)=>{
  if(cur===home) return amt; const r=rates[cur], h=rates[home];
  if(!r||!h) return null; return amt/r*h; };
export interface Intel { monthlyHome:number; annualHome:number; unknownFx:string[];
  byCategory:{category:string;monthly:number;tools:string[]}[]; overlaps:{category:string;tools:string[];monthly:number;saveIfOne:number}[];
  byVendor:{vendor:string;monthly:number;share:number}[]; concentration:{topVendor:string;topShare:number;hhi:number};
  renewals:{sub:Sub;days:number;noticePassed:boolean}[]; forecast:{month:string;total:number}[]; findings:string[] }
export function intelligence(subs:Sub[],home='USD',rates:Record<string,number>={USD:1},now=new Date()):Intel{
  const rows=subs.map(s=>({s,m:toHome(monthly(s),s.currency,home,rates)}));
  const unknownFx=[...new Set(rows.filter(r=>r.m===null).map(r=>r.s.currency))];
  const known=rows.filter(r=>r.m!==null) as {s:Sub;m:number}[];
  const monthlyHome=known.reduce((a,r)=>a+r.m,0);
  const cat=new Map<string,{monthly:number;tools:string[]}>(); const ven=new Map<string,number>();
  for(const r of known){ const c=cat.get(r.s.category)||{monthly:0,tools:[]}; c.monthly+=r.m; c.tools.push(r.s.tool); cat.set(r.s.category,c);
    ven.set(r.s.vendor,(ven.get(r.s.vendor)||0)+r.m); }
  const byCategory=[...cat.entries()].map(([category,v])=>({category,...v})).sort((a,b)=>b.monthly-a.monthly);
  const overlaps=byCategory.filter(c=>c.tools.length>1).map(c=>{
    const ms=known.filter(r=>r.s.category===c.category).map(r=>r.m).sort((a,b)=>a-b);
    return {category:c.category,tools:c.tools,monthly:c.monthly,saveIfOne:ms.slice(0,-1).reduce((a,x)=>a+x,0)};});
  const byVendor=[...ven.entries()].map(([vendor,m])=>({vendor,monthly:m,share:monthlyHome?m/monthlyHome:0})).sort((a,b)=>b.monthly-a.monthly);
  const hhi=Math.round(byVendor.reduce((a,v)=>a+Math.pow(v.share*100,2),0));
  const renewals=subs.map(s=>{const days=Math.ceil((new Date(s.renewal).getTime()-now.getTime())/86400000);
    return {sub:s,days,noticePassed:days>=0&&days<s.noticeDays&&s.autoRenew};}).sort((a,b)=>a.days-b.days);
  const forecast=Array.from({length:12},(_,i)=>{const d=new Date(now.getFullYear(),now.getMonth()+i,1);
    let total=known.filter(r=>r.s.cycle==='monthly').reduce((a,r)=>a+r.m,0);
    for(const r of known){ if(r.s.cycle==='monthly')continue;
      const ren=new Date(r.s.renewal); const step=r.s.cycle==='annual'?12:3;
      const diff=(d.getFullYear()-ren.getFullYear())*12+(d.getMonth()-ren.getMonth());
      if(diff>=0&&diff%step===0) total+=toHome(r.s.amount,r.s.currency,home,rates)||0; }
    return {month:d.toISOString().slice(0,7),total:Math.round(total)};});
  const findings:string[]=[];
  for(const o of overlaps) findings.push(`Overlap: ${o.tools.join(' + ')} all in ${o.category} — consolidating to one could save up to ${Math.round(o.saveIfOne)}/mo`);
  for(const r of renewals){ if(r.days<0) findings.push(`${r.sub.tool} renewal date passed ${-r.days}d ago — verify still active`);
    else if(r.noticePassed) findings.push(`${r.sub.tool} auto-renews in ${r.days}d but notice window (${r.sub.noticeDays}d) already passed`);
    else if(r.days<=30) findings.push(`${r.sub.tool} renews in ${r.days}d (${r.sub.owner||'no owner'})`); }
  if(byVendor[0]&&byVendor[0].share>0.4) findings.push(`Vendor concentration: ${byVendor[0].vendor} is ${Math.round(byVendor[0].share*100)}% of SaaS spend`);
  for(const s of subs) if(!s.owner) findings.push(`${s.tool} has no owner`);
  if(unknownFx.length) findings.push(`No FX rate for ${unknownFx.join(', ')} — excluded from totals, never guessed`);
  return {monthlyHome,annualHome:monthlyHome*12,unknownFx,byCategory,overlaps,byVendor,
    concentration:{topVendor:byVendor[0]?.vendor||'—',topShare:byVendor[0]?.share||0,hhi},renewals,forecast,findings};
}
export function parseCsv(text:string):Sub[]{const lines=text.trim().split(/\r?\n/);if(lines.length<2)return[];
  const head=lines[0].toLowerCase().split(',').map(s=>s.trim());
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  return lines.slice(1).filter(Boolean).map(l=>{const c=l.split(',').map(s=>s.trim().replace(/^"|"$/g,''));
    const g=(...n:string[])=>{const i=ix(...n);return i>=0?c[i]||'':'';};
    const cyc=g('cycle','billing').toLowerCase();
    return {id:uid(),tool:g('tool','name','product')||'Unnamed tool',vendor:g('vendor')||g('tool','name'),category:g('category')||'Other',
      owner:g('owner'),department:g('department','dept'),amount:+g('amount','cost','price')||0,currency:(g('currency')||'USD').toUpperCase(),
      cycle:cyc.startsWith('ann')||cyc.startsWith('year')?'annual':cyc.startsWith('quart')?'quarterly':'monthly',
      seats:+g('seats','users')||0,renewal:g('renewal','renewal_date')||new Date().toISOString().slice(0,10),
      noticeDays:+g('noticedays','notice_days','notice')||30,contractEnd:g('contractend','contract_end'),
      autoRenew:!['no','false','0'].includes(g('autorenew','auto_renew').toLowerCase()),
      criticality:(['critical','important','nice'].includes(g('criticality'))?g('criticality'):'important') as Sub['criticality']};});}
export const csvSafe=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s;
export function exportCsv(subs:Sub[],home:string,rates:Record<string,number>){
  return ['tool,vendor,category,owner,department,amount,currency,cycle,monthly_home,seats,renewal,notice_days,auto_renew,criticality',
   ...subs.map(s=>{const m=toHome(monthly(s),s.currency,home,rates);
     return [s.tool,s.vendor,s.category,s.owner,s.department,s.amount,s.currency,s.cycle,m===null?'unknown-fx':m.toFixed(2),s.seats,s.renewal,s.noticeDays,s.autoRenew,s.criticality]
       .map(x=>csvSafe(String(x))).join(',');})].join('\n');}
const d=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
export const sampleSubs:Sub[]=[
 {id:'s1',tool:'Slack',vendor:'Salesforce',category:'Chat',owner:'IT Lead',department:'All',amount:750,currency:'USD',cycle:'monthly',seats:50,renewal:d(74),noticeDays:30,contractEnd:d(74),autoRenew:true,criticality:'critical',sample:true},
 {id:'s2',tool:'Microsoft Teams',vendor:'Microsoft',category:'Chat',owner:'IT Lead',department:'All',amount:6000,currency:'USD',cycle:'annual',seats:50,renewal:d(18),noticeDays:60,contractEnd:d(18),autoRenew:true,criticality:'important',sample:true},
 {id:'s3',tool:'Notion',vendor:'Notion Labs',category:'Docs/Wiki',owner:'Ops',department:'Product',amount:400,currency:'USD',cycle:'monthly',seats:40,renewal:d(40),noticeDays:30,contractEnd:'',autoRenew:true,criticality:'important',sample:true},
 {id:'s4',tool:'Confluence',vendor:'Atlassian',category:'Docs/Wiki',owner:'',department:'Engineering',amount:350,currency:'USD',cycle:'monthly',seats:35,renewal:d(9),noticeDays:30,contractEnd:'',autoRenew:true,criticality:'nice',sample:true},
 {id:'s5',tool:'GitHub',vendor:'Microsoft',category:'Dev tools',owner:'Eng Lead',department:'Engineering',amount:8400,currency:'USD',cycle:'annual',seats:35,renewal:d(120),noticeDays:30,contractEnd:d(120),autoRenew:true,criticality:'critical',sample:true},
 {id:'s6',tool:'Figma',vendor:'Figma',category:'Design',owner:'Design Lead',department:'Product',amount:675,currency:'EUR',cycle:'monthly',seats:15,renewal:d(25),noticeDays:30,contractEnd:'',autoRenew:true,criticality:'important',sample:true}];
export const categories=['Chat','Docs/Wiki','Dev tools','Design','CRM','Finance','HR','Support','Analytics','Security','Project mgmt','Other'];
