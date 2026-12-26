export interface Sub { id:string; tool:string; vendor:string; category:string; owner:string; department:string;
  amount:number; currency:string; cycle:'monthly'|'annual'|'quarterly'; seats:number; renewal:string;
  noticeDays:number; contractEnd:string; autoRenew:boolean; criticality:'critical'|'important'|'nice'; sample?:boolean }
export const uid=()=>Math.random().toString(36).slice(2,10);
export const monthly=(s:Sub)=> s.cycle==='monthly'?s.amount : s.cycle==='annual'?s.amount/12 : s.amount/3;
export const toHome=(amt:number,cur:string,home:string,rates:Record<string,number>)=>{
  if(cur===home) return amt; const r=rates[cur], h=rates[home];
  if(!r||!h) return null; return amt/r*h; };
/** Parse a YYYY-MM-DD date as a local calendar date (never UTC-shifted). Null if invalid. */
export function parseDateOnly(s:string):Date|null{
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec((s||'').trim()); if(!m) return null;
  const d=new Date(+m[1],+m[2]-1,+m[3]);
  return d.getFullYear()===+m[1]&&d.getMonth()===+m[2]-1&&d.getDate()===+m[3]?d:null; }
export const dateOnly=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
/** Whole calendar days from today (local) until the date; negative = passed. Null if invalid. */
export function daysUntil(s:string,now=new Date()):number|null{
  const d=parseDateOnly(s); if(!d) return null;
  const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  return Math.round((d.getTime()-today.getTime())/86400000); }
export const relativeDays=(days:number|null)=>days===null?'date invalid':days<0?`${-days}d ago`:days===0?'today':days===1?'tomorrow':`in ${days}d`;
export interface FxStatus { kind:'sample'|'live'|'stale'; label:string; ageDays:number|null }
/** ECB publishes on business days, so a reference date up to 4 days old can still be the latest.
 *  No fetch yet = built-in SAMPLE rates; older than that, or a failed refresh, = STALE. */
export function fxStatus(fxDate:string,now=new Date(),refreshFailed=false):FxStatus{
  if(!fxDate||!parseDateOnly(fxDate)) return {kind:'sample',ageDays:null,
    label:'SAMPLE RATES — built-in approximations, not live. Fetch live FX before trusting conversions.'};
  const age=-(daysUntil(fxDate,now)??0);
  if(refreshFailed) return {kind:'stale',ageDays:age,label:`STALE FX — refresh failed; using cached ECB reference from ${fxDate} (${age}d old).`};
  if(age>4) return {kind:'stale',ageDays:age,label:`STALE FX — ECB reference from ${fxDate} is ${age}d old. Fetch live FX to refresh.`};
  return {kind:'live',ageDays:age,label:`Live FX — ECB daily reference ${fxDate}${age>0?` (${age}d old, latest business day)`:''}.`}; }
export interface Overlap { category:string; tools:string[]; monthly:number; saveIfOne:number;
  keeperMonthly:number; basis:'per-seat'|'priciest' }
export interface Intel { monthlyHome:number; annualHome:number; unknownFx:string[]; sampleCount:number;
  byCategory:{category:string;monthly:number;tools:string[]}[]; overlaps:Overlap[];
  byVendor:{vendor:string;monthly:number;share:number}[]; concentration:{topVendor:string;topShare:number;hhi:number};
  renewals:{sub:Sub;days:number|null;noticePassed:boolean}[]; forecast:{month:string;total:number}[]; findings:string[] }
const norm=(s:string)=>s.trim().toLowerCase();
/** Consolidation ceiling: keep ONE tool for the whole seat count.
 *  With seat data, price the keeper at the cheapest per-seat rate × the largest seat count
 *  (everyone migrates to the best per-seat deal). Without seats, assume you keep the priciest tool. */
export function overlapMath(rows:{s:Sub;m:number}[]):{saveIfOne:number;keeperMonthly:number;basis:Overlap['basis']}{
  const total=rows.reduce((a,r)=>a+r.m,0);
  const seated=rows.filter(r=>r.s.seats>0);
  if(seated.length===rows.length&&rows.length>1){
    const cheapestPerSeat=Math.min(...seated.map(r=>r.m/r.s.seats));
    const maxSeats=Math.max(...seated.map(r=>r.s.seats));
    const keeper=Math.min(total,cheapestPerSeat*maxSeats);
    return {saveIfOne:Math.max(0,total-keeper),keeperMonthly:keeper,basis:'per-seat'}; }
  const keeper=Math.max(...rows.map(r=>r.m),0);
  return {saveIfOne:Math.max(0,total-keeper),keeperMonthly:keeper,basis:'priciest'}; }
function addMonthsClamped(d:Date,months:number):Date{
  const day=d.getDate(); const out=new Date(d.getFullYear(),d.getMonth()+months,1);
  const last=new Date(out.getFullYear(),out.getMonth()+1,0).getDate();
  out.setDate(Math.min(day,last)); return out; }
export function intelligence(subs:Sub[],home='USD',rates:Record<string,number>={USD:1},now=new Date()):Intel{
  const rows=subs.map(s=>({s,m:toHome(monthly(s),s.currency,home,rates)}));
  const unknownFx=[...new Set(rows.filter(r=>r.m===null).map(r=>r.s.currency))];
  const known=rows.filter(r=>r.m!==null) as {s:Sub;m:number}[];
  const monthlyHome=known.reduce((a,r)=>a+r.m,0);
  const sampleCount=subs.filter(s=>s.sample).length;
  const cat=new Map<string,{category:string;monthly:number;tools:string[];rows:{s:Sub;m:number}[]}>();
  const ven=new Map<string,{vendor:string;monthly:number}>();
  for(const r of known){
    const ck=norm(r.s.category)||'other';
    const c=cat.get(ck)||{category:r.s.category.trim()||'Other',monthly:0,tools:[],rows:[]};
    c.monthly+=r.m; if(!c.tools.some(t=>norm(t)===norm(r.s.tool))) c.tools.push(r.s.tool);
    c.rows.push(r); cat.set(ck,c);
    const vk=norm(r.s.vendor)||norm(r.s.tool);
    const v=ven.get(vk)||{vendor:r.s.vendor.trim()||r.s.tool,monthly:0}; v.monthly+=r.m; ven.set(vk,v); }
  const byCategory=[...cat.values()].map(({category,monthly:m,tools})=>({category,monthly:m,tools}))
    .sort((a,b)=>b.monthly-a.monthly);
  // An overlap needs 2+ DISTINCT tools in the category; duplicate rows of one tool are a data finding, not overlap.
  const overlaps:Overlap[]=[...cat.values()].filter(c=>c.tools.length>1).map(c=>{
    const math=overlapMath(c.rows);
    return {category:c.category,tools:c.tools,monthly:c.monthly,...math}; })
    .sort((a,b)=>b.saveIfOne-a.saveIfOne);
  const byVendor=[...ven.values()].map(v=>({vendor:v.vendor,monthly:v.monthly,share:monthlyHome?v.monthly/monthlyHome:0}))
    .sort((a,b)=>b.monthly-a.monthly);
  const hhi=Math.round(byVendor.reduce((a,v)=>a+Math.pow(v.share*100,2),0));
  const renewals=subs.map(s=>{const days=daysUntil(s.renewal,now);
    return {sub:s,days,noticePassed:days!==null&&days>=0&&days<s.noticeDays&&s.autoRenew};})
    .sort((a,b)=>(a.days??Infinity)-(b.days??Infinity));
  // 12-month cash forecast. Monthly tools bill every month until contract end (if set).
  // Annual/quarterly lumps land on actual occurrence dates: a renewal that already passed
  // this month is NOT counted again — the next occurrence is one cycle later.
  // Non-auto-renew contracts are forecast only through their current term (no renewal lump).
  const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const forecast=Array.from({length:12},(_,i)=>{
    const d=new Date(now.getFullYear(),now.getMonth()+i,1);
    const monthEnd=new Date(d.getFullYear(),d.getMonth()+1,0);
    let total=0;
    for(const r of known){
      // Auto-renew contracts roll past their current term end. Non-auto-renew spend
      // stops at contract end (or at the renewal date if no contract end is recorded).
      const end=r.s.autoRenew?null:(parseDateOnly(r.s.contractEnd)||parseDateOnly(r.s.renewal));
      if(r.s.cycle==='monthly'){
        if(!end||end>=d) total+=r.m;
        continue; }
      if(!r.s.autoRenew) continue;
      const ren=parseDateOnly(r.s.renewal); if(!ren) continue;
      const step=r.s.cycle==='annual'?12:3;
      // Walk occurrences around the window; renewal dates may be years in the past or future.
      const approx=Math.floor(((d.getFullYear()-ren.getFullYear())*12+(d.getMonth()-ren.getMonth()))/step);
      for(let k=approx-1;k<=approx+1;k++){
        const occ=addMonthsClamped(ren,k*step);
        if(occ>=today&&occ>=d&&occ<=monthEnd){
          total+=toHome(r.s.amount,r.s.currency,home,rates)||0; break; } } }
    return {month:`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`,total:Math.round(total)}; });
  const findings:string[]=[];
  if(sampleCount) findings.push(`Sample data: ${sampleCount} of ${subs.length} tools are labelled SAMPLE — totals are illustrative until you replace them with your own portfolio.`);
  for(const o of overlaps) findings.push(`Overlap: ${o.tools.join(' + ')} all in ${o.category} — consolidating to one tool could save up to ${home} ${Math.round(o.saveIfOne)}/mo (${o.basis==='per-seat'?'cheapest per-seat rate × largest seat count':'keeping the priciest tool; add seat counts for per-seat math'}).`);
  const seen=new Map<string,number>();
  for(const s of subs){const k=`${norm(s.tool)}|${norm(s.vendor)}`; seen.set(k,(seen.get(k)||0)+1);}
  for(const s of subs) if((seen.get(`${norm(s.tool)}|${norm(s.vendor)}`)||0)>1&&norm(s.tool))
    { findings.push(`Duplicate entry: ${s.tool} (${s.vendor}) appears more than once — check for double-counted spend.`); break; }
  for(const r of renewals){
    if(r.days===null) findings.push(`${r.sub.tool} has an invalid renewal date (“${r.sub.renewal||'empty'}”) — excluded from renewal radar and forecast lumps.`);
    else if(r.days<0) findings.push(`${r.sub.tool} renewal date passed ${-r.days}d ago — verify still active`);
    else if(r.noticePassed) findings.push(`${r.sub.tool} auto-renews in ${r.days}d but notice window (${r.sub.noticeDays}d) already passed`);
    else if(r.days<=30) findings.push(`${r.sub.tool} renews in ${r.days}d (${r.sub.owner||'no owner'})`); }
  if(byVendor[0]&&byVendor[0].share>0.4) findings.push(`Vendor concentration: ${byVendor[0].vendor} is ${Math.round(byVendor[0].share*100)}% of SaaS spend`);
  for(const s of subs) if(!s.owner) findings.push(`${s.tool} has no owner`);
  if(unknownFx.length) findings.push(`No FX rate for ${unknownFx.join(', ')} — excluded from totals, overlaps and forecast, never guessed`);
  return {monthlyHome,annualHome:monthlyHome*12,unknownFx,sampleCount,byCategory,overlaps,byVendor,
    concentration:{topVendor:byVendor[0]?.vendor||'—',topShare:byVendor[0]?.share||0,hhi},renewals,forecast,findings}; }
/** Split one CSV line respecting double-quoted fields (commas and "" escapes inside quotes). */
export function splitCsvLine(line:string):string[]{
  const out:string[]=[]; let cur=''; let quoted=false;
  for(let i=0;i<line.length;i++){const ch=line[i];
    if(quoted){ if(ch==='"'){ if(line[i+1]==='"'){cur+='"';i++;} else quoted=false; } else cur+=ch; }
    else if(ch==='"') quoted=true;
    else if(ch===','){ out.push(cur); cur=''; }
    else cur+=ch; }
  out.push(cur); return out.map(s=>s.trim()); }
export function parseCsv(text:string):Sub[]{const lines=text.trim().split(/\r?\n/);if(lines.length<2)return[];
  const head=splitCsvLine(lines[0]).map(s=>s.toLowerCase());
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  return lines.slice(1).filter(l=>l.trim()).map(l=>{const c=splitCsvLine(l);
    const g=(...n:string[])=>{const i=ix(...n);return i>=0?c[i]||'':'';};
    const cyc=g('cycle','billing').toLowerCase();
    const amount=parseFloat(g('amount','cost','price').replace(/[$€£₹,\s]/g,''))||0;
    const renewal=g('renewal','renewal_date');
    return {id:uid(),tool:g('tool','name','product')||'Unnamed tool',vendor:g('vendor')||g('tool','name'),category:g('category')||'Other',
      owner:g('owner'),department:g('department','dept'),amount:Math.max(0,amount),
      currency:(/^[A-Za-z]{3}$/.test(g('currency'))?g('currency'):'USD').toUpperCase(),
      cycle:cyc.startsWith('ann')||cyc.startsWith('year')?'annual':cyc.startsWith('quart')?'quarterly':'monthly',
      seats:Math.max(0,Math.round(+g('seats','users')||0)),
      renewal:parseDateOnly(renewal)?renewal:dateOnly(new Date()),
      noticeDays:Math.max(0,Math.round(+g('noticedays','notice_days','notice')||30)),
      contractEnd:parseDateOnly(g('contractend','contract_end'))?g('contractend','contract_end'):'',
      autoRenew:!['no','false','0'].includes(g('autorenew','auto_renew').toLowerCase()),
      criticality:(['critical','important','nice'].includes(g('criticality'))?g('criticality'):'important') as Sub['criticality']};});}
export const csvSafe=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s;
export const csvField=(s:string)=>{const safe=csvSafe(s); return /[",\n]/.test(safe)?`"${safe.replace(/"/g,'""')}"`:safe;};
export function exportCsv(subs:Sub[],home:string,rates:Record<string,number>){
  return ['tool,vendor,category,owner,department,amount,currency,cycle,monthly_home,seats,renewal,notice_days,auto_renew,criticality',
   ...subs.map(s=>{const m=toHome(monthly(s),s.currency,home,rates);
     return [s.tool,s.vendor,s.category,s.owner,s.department,s.amount,s.currency,s.cycle,m===null?'unknown-fx':m.toFixed(2),s.seats,s.renewal,s.noticeDays,s.autoRenew,s.criticality]
       .map(x=>csvField(String(x))).join(',');})].join('\n');}
/** Sample portfolio with renewal dates RELATIVE to `now`, so the demo never rots into the past.
 *  Amounts are illustrative list-price-style figures, labelled SAMPLE everywhere they appear. */
export function makeSampleSubs(now=new Date()):Sub[]{
  const d=(n:number)=>dateOnly(new Date(now.getFullYear(),now.getMonth(),now.getDate()+n));
  return [
   {id:'s1',tool:'Slack',vendor:'Salesforce',category:'Chat',owner:'IT Lead',department:'All',amount:750,currency:'USD',cycle:'monthly',seats:50,renewal:d(74),noticeDays:30,contractEnd:d(74),autoRenew:true,criticality:'critical',sample:true},
   {id:'s2',tool:'Microsoft Teams',vendor:'Microsoft',category:'Chat',owner:'IT Lead',department:'All',amount:6000,currency:'USD',cycle:'annual',seats:50,renewal:d(18),noticeDays:60,contractEnd:d(18),autoRenew:true,criticality:'important',sample:true},
   {id:'s3',tool:'Notion',vendor:'Notion Labs',category:'Docs/Wiki',owner:'Ops',department:'Product',amount:400,currency:'USD',cycle:'monthly',seats:40,renewal:d(40),noticeDays:30,contractEnd:'',autoRenew:true,criticality:'important',sample:true},
   {id:'s4',tool:'Confluence',vendor:'Atlassian',category:'Docs/Wiki',owner:'',department:'Engineering',amount:350,currency:'USD',cycle:'monthly',seats:35,renewal:d(9),noticeDays:30,contractEnd:'',autoRenew:true,criticality:'nice',sample:true},
   {id:'s5',tool:'GitHub',vendor:'Microsoft',category:'Dev tools',owner:'Eng Lead',department:'Engineering',amount:8400,currency:'USD',cycle:'annual',seats:35,renewal:d(120),noticeDays:30,contractEnd:d(120),autoRenew:true,criticality:'critical',sample:true},
   {id:'s6',tool:'Figma',vendor:'Figma',category:'Design',owner:'Design Lead',department:'Product',amount:675,currency:'EUR',cycle:'monthly',seats:15,renewal:d(25),noticeDays:30,contractEnd:'',autoRenew:true,criticality:'important',sample:true}]; }
export const sampleSubs:Sub[]=makeSampleSubs();
export const categories=['Chat','Docs/Wiki','Dev tools','Design','CRM','Finance','HR','Support','Analytics','Security','Project mgmt','Other'];
