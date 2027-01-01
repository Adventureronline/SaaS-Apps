export interface PricePoint { date:string; amount:number; source?:string }
export interface Sub { id:string; tool:string; vendor:string; category:string; owner:string; department:string;
  amount:number; currency:string; cycle:'monthly'|'annual'|'quarterly'; seats:number; renewal:string;
  noticeDays:number; contractEnd:string; autoRenew:boolean; criticality:'critical'|'important'|'nice'; sample?:boolean;
  priceHistory?:PricePoint[]; source?:string }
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
export function fxStatus(fxDate:string,now=new Date(),refreshFailed=false,checkedAt=''):FxStatus{
  const checked=checkedAt?` Checked ${checkedAt}.`:'';
  if(!fxDate||!parseDateOnly(fxDate)) return {kind:'sample',ageDays:null,
    label:'SAMPLE RATES — built-in approximations, not live. Fetch live FX before trusting conversions.'};
  const age=-(daysUntil(fxDate,now)??0);
  if(refreshFailed) return {kind:'stale',ageDays:age,label:`STALE FX — refresh failed; using cached ECB reference from ${fxDate} (${age}d old).${checked}`};
  if(age>4) return {kind:'stale',ageDays:age,label:`STALE FX — ECB reference from ${fxDate} is ${age}d old. Fetch live FX to refresh.${checked}`};
  return {kind:'live',ageDays:age,label:`Live FX — Frankfurter / ECB daily reference ${fxDate}${age>0?` (${age}d old, latest business day)`:''}.${checked}`}; }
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
        if(!end) total+=r.m;
        else if(end>=d){
          // Partial final month is prorated by active days (end day / days in month),
          // never billed as a full month after a mid-month contract end.
          const dim=monthEnd.getDate();
          total+=end<=monthEnd?r.m*(end.getDate()/dim):r.m; }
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
  for(const s of subs){const pc=priceChange(s);
    if(pc&&pc.pct>0) findings.push(`Price increase: ${s.tool} rose ${pc.pct.toFixed(1)}% (${s.currency} ${pc.from} → ${pc.to}${pc.date?` on ${pc.date}`:''}) — check renewal terms before it locks in.`);
    else if(pc&&pc.pct<0) findings.push(`Price decrease: ${s.tool} fell ${Math.abs(pc.pct).toFixed(1)}% (${s.currency} ${pc.from} → ${pc.to}${pc.date?` on ${pc.date}`:''}).`); }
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
      criticality:(['critical','important','nice'].includes(g('criticality'))?g('criticality'):'important') as Sub['criticality'],
      sample:['yes','true','1','sample'].includes(g('sample').toLowerCase())||undefined,
      priceHistory:parsePriceHistory(g('price_history','pricehistory'))};});}
export function parsePriceHistory(text:string):PricePoint[]|undefined{
  if(!text) return undefined;
  const pts=text.split(';').map(part=>{const m=/^(\d{4}-\d{2}-\d{2})?:([0-9]+(?:\.[0-9]+)?)$/.exec(part.trim());
    return m&&parseFloat(m[2])>0?{date:m[1]||'',amount:parseFloat(m[2])}:null;})
    .filter((x):x is PricePoint=>x!==null);
  return pts.length?pts:undefined; }
export const formatPriceHistory=(h?:PricePoint[])=>h?.length?h.map(p=>`${p.date}:${p.amount}`).join(';'):'';
export const csvSafe=(s:string)=>/^[\s\u0000-\u001f]*[=+\-@|%]/.test(s)?"'"+s.replace(/^[\s\u0000-\u001f]+/,''):s;
export const csvField=(s:string)=>{const safe=csvSafe(s); return /[",\n]/.test(safe)?`"${safe.replace(/"/g,'""')}"`:safe;};
export function exportCsv(subs:Sub[],home:string,rates:Record<string,number>,fxBasis='fx-basis-unknown'){
  return ['tool,vendor,category,owner,department,amount,currency,cycle,monthly_home,seats,renewal,notice_days,auto_renew,criticality,sample,fx_basis,price_history',
   ...subs.map(s=>{const m=toHome(monthly(s),s.currency,home,rates);
     return [s.tool,s.vendor,s.category,s.owner,s.department,s.amount,s.currency,s.cycle,m===null?'unknown-fx':m.toFixed(2),s.seats,s.renewal,s.noticeDays,s.autoRenew,s.criticality,s.sample?'SAMPLE':'no',fxBasis,formatPriceHistory(s.priceHistory)]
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

/* ---------- Advance pass v0.3.0: sample purge, dedupe, edit, price history ---------- */
/** Exact-identity key for re-import dedupe (same tool/vendor/terms = same record). */
export const subKey=(s:Sub)=>[norm(s.tool),norm(s.vendor),s.amount,s.currency.toUpperCase(),s.cycle,s.renewal].join('|');
export interface MergeResult { subs:Sub[]; added:number; duplicates:number; purgedSamples:number }
/** Merge incoming records: first real data auto-clears SAMPLE rows, re-imports dedupe. */
export function mergeSubs(existing:Sub[],incoming:Sub[]):MergeResult{
  const realIncoming=incoming.filter(s=>!s.sample);
  const purgedSamples=realIncoming.length?existing.filter(s=>s.sample).length:0;
  const base=realIncoming.length?existing.filter(s=>!s.sample):[...existing];
  const seen=new Set(base.map(subKey)); let added=0,duplicates=0; const out=[...base];
  for(const s of incoming){const k=subKey(s);
    if(seen.has(k)){duplicates++;continue;} seen.add(k); out.unshift(s); added++; }
  return {subs:out,added,duplicates,purgedSamples}; }
/** On load, a legacy mixed portfolio (real + sample) drops the samples. */
export function purgeMixedSamples(subs:Sub[]):Sub[]{
  return subs.some(s=>!s.sample)?subs.filter(s=>!s.sample):subs; }
export interface PriceChange { from:number; to:number; pct:number; date:string }
export function priceChange(s:Sub):PriceChange|null{
  const h=[...(s.priceHistory||[])].sort((a,b)=>a.date.localeCompare(b.date));
  if(h.length>=2){const prev=h[h.length-2],last=h[h.length-1];
    if(prev.amount>0&&last.amount!==prev.amount)
      return {from:prev.amount,to:last.amount,pct:(last.amount-prev.amount)/prev.amount*100,date:last.date}; }
  if(h.length===1&&h[0].amount>0&&s.amount!==h[0].amount)
    return {from:h[0].amount,to:s.amount,pct:(s.amount-h[0].amount)/h[0].amount*100,date:''};
  return null; }
/** Edit-in-place. An amount change appends price history (seeding the old amount,
 *  date unknown, if there was none) so increases are flagged, never silently overwritten. */
export function updateSub(subs:Sub[],id:string,patch:Partial<Sub>,today=dateOnly(new Date())):Sub[]{
  return subs.map(s=>{ if(s.id!==id) return s;
    const next={...s,...patch,id:s.id};
    if(patch.amount!==undefined&&patch.amount>0&&patch.amount!==s.amount){
      const h=s.priceHistory?.length?[...s.priceHistory]:[{date:'',amount:s.amount,source:'before edit (date unknown)'}];
      h.push({date:today,amount:patch.amount,source:'manual edit'});
      next.priceHistory=h; }
    return next; }); }

/* ---------- Bank/card statement CSV + recurring-charge detection ---------- */
export interface StatementTxn { date:string; description:string; merchant:string; amount:number; currency:string }
export interface StatementParse { txns:StatementTxn[]; skipped:number }
export interface RecurringProposal { merchant:string; amount:number; currency:string; cycle:'monthly';
  count:number; firstDate:string; lastDate:string; nextRenewal:string; medianGapDays:number;
  priceHistory:PricePoint[]; changePct:number; lastChangePct:number; alreadyTracked:boolean }
const merchantKey=(s:string)=>norm(s).replace(/[^a-z0-9]/g,'');
export function cleanMerchant(desc:string):string{
  let m=desc.trim().replace(/\s+/g,' ');
  m=m.replace(/^(pos|ach debit|ach|recurring( payment)?|debit card purchase|card purchase|visa|mastercard|payment to|direct debit|dd|subscription)\b[\s:*#-]+/i,'');
  m=m.replace(/\s*\*.*$/,'').replace(/[\s#]*\d{4,}.*$/,'').replace(/[\s.,-]+$/,'').trim();
  return m||desc.trim(); }
function parseStatementDate(raw:string,slashOrder:'dmy'|'mdy'):string|null{
  const t=raw.trim(); if(!t) return null;
  if(parseDateOnly(t)) return t;
  let m=/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t);
  if(m){const a=+m[1],b=+m[2],y=+m[3];
    const [d,mo]=slashOrder==='dmy'?[a,b]:[b,a];
    const iso=`${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    return parseDateOnly(iso)?iso:null; }
  const months:Record<string,number>={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
  m=/^(\d{1,2})[ -]([A-Za-z]{3,9})[ -](\d{4})$/.exec(t);
  if(m&&months[m[2].slice(0,3).toLowerCase()]){
    const iso=`${m[3]}-${String(months[m[2].slice(0,3).toLowerCase()]).padStart(2,'0')}-${String(+m[1]).padStart(2,'0')}`;
    return parseDateOnly(iso)?iso:null; }
  m=/^([A-Za-z]{3,9}) (\d{1,2}),? (\d{4})$/.exec(t);
  if(m&&months[m[1].slice(0,3).toLowerCase()]){
    const iso=`${m[3]}-${String(months[m[1].slice(0,3).toLowerCase()]).padStart(2,'0')}-${String(+m[2]).padStart(2,'0')}`;
    return parseDateOnly(iso)?iso:null; }
  return null; }
function parseStatementAmount(raw:string):{value:number;symbolCurrency:string}|null{
  let t=(raw||'').trim(); if(!t) return null;
  const symbolCurrency=t.includes('$')?'USD':t.includes('€')?'EUR':t.includes('£')?'GBP':t.includes('₹')?'INR':'';
  let neg=false;
  if(/^\(.*\)$/.test(t)){neg=true;t=t.slice(1,-1);}
  if(/\bcr$/i.test(t)){neg=false;t=t.replace(/\bcr$/i,'');}
  else if(/\bdr$/i.test(t)){t=t.replace(/\bdr$/i,'');}
  if(t.trim().endsWith('-')){neg=true;t=t.trim().slice(0,-1);}
  const n=parseFloat(t.replace(/[$€£₹,\s]/g,'').replace(/^(USD|EUR|GBP|INR)/i,''));
  if(!isFinite(n)) return null;
  return {value:neg?-Math.abs(n):n,symbolCurrency}; }
/** Parse common bank/card statement shapes. Charges only: credits/payments/refunds skipped.
 *  Sign convention: a debit column is positive-charge; a generic amount column with any
 *  negatives means negatives are charges; all-positive means a card statement (charges).
 *  Slash dates: order inferred from the file (a part >12 decides), else DD/MM/YYYY. */
export function parseStatementCsv(text:string,defaultCurrency='USD'):StatementParse{
  const lines=text.trim().split(/\r?\n/).filter(l=>l.trim());
  if(lines.length<2) return {txns:[],skipped:0};
  const head=splitCsvLine(lines[0]).map(h=>h.toLowerCase().replace(/[^a-z]/g,''));
  const ix=(...n:string[])=>head.findIndex(h=>n.includes(h));
  const iDate=ix('date','transactiondate','posteddate','postingdate','valuedate','transdate','bookingdate');
  const iDesc=ix('description','merchant','payee','name','narrative','details','transactiondescription','particulars','memo');
  const iDebit=ix('debit','debitamount','withdrawal','amountdebited','charge');
  const iAmt=iDebit>=0?iDebit:ix('amount','transactionamount','value');
  const iCredit=ix('credit','creditamount','deposit');
  const iCur=ix('currency','ccy','curr');
  const iType=ix('type','drcr','debitcredit','transactiontype');
  if(iDate<0||iDesc<0||iAmt<0) return {txns:[],skipped:lines.length-1};
  const rows=lines.slice(1).map(l=>splitCsvLine(l));
  // Infer slash-date order from any unambiguous row.
  let slashOrder:'dmy'|'mdy'='dmy';
  for(const c of rows){const m=/^(\d{1,2})[/-](\d{1,2})[/-]\d{4}$/.exec((c[iDate]||'').trim());
    if(m&&+m[1]>12){slashOrder='dmy';break;} if(m&&+m[2]>12){slashOrder='mdy';break;} }
  const parsed=rows.map(c=>{
    const date=parseStatementDate(c[iDate]||'',slashOrder);
    const amt=parseStatementAmount(c[iAmt]||'');
    const credit=iCredit>=0?parseStatementAmount(c[iCredit]||''):null;
    const type=(iType>=0?c[iType]||'':'').trim().toLowerCase();
    return {c,date,amt,credit,type}; });
  const anyNegative=parsed.some(r=>r.amt&&r.amt.value<0);
  const txns:StatementTxn[]=[]; let skipped=0; const seen=new Set<string>();
  for(const r of parsed){
    const desc=(r.c[iDesc]||'').trim();
    if(!r.date||!desc){skipped++;continue;}
    let charge:number|null=null;
    if(r.type==='cr'||r.type==='credit') charge=null;
    else if(r.type==='dr'||r.type==='debit') charge=r.amt?Math.abs(r.amt.value):null;
    else if(iDebit>=0) charge=r.amt&&r.amt.value>0?r.amt.value:null;
    else if(anyNegative) charge=r.amt&&r.amt.value<0?Math.abs(r.amt.value):null;
    else charge=r.amt&&r.amt.value>0?r.amt.value:null;
    if(charge===null||charge<=0){skipped++;continue;}
    const curCol=iCur>=0?(r.c[iCur]||'').trim().toUpperCase():'';
    const currency=/^[A-Z]{3}$/.test(curCol)?curCol:(r.amt?.symbolCurrency||defaultCurrency.toUpperCase());
    const merchant=cleanMerchant(desc);
    const key=`${r.date}|${merchantKey(merchant)}|${charge}|${currency}`;
    if(seen.has(key)){skipped++;continue;} seen.add(key);
    txns.push({date:r.date,description:desc,merchant,amount:Math.round(charge*100)/100,currency}); }
  return {txns,skipped}; }
/** Recurring = same merchant+currency, >=2 charges, every gap 20–40 days (monthly-ish),
 *  amounts similar (max/min <= 1.5, so a price rise still proposes and is flagged).
 *  One-offs and irregular/varying spend are never proposed. User confirms before adding. */
export function detectRecurring(txns:StatementTxn[],existing:Sub[]=[]):RecurringProposal[]{
  const seen=new Set<string>(); const uniq=txns.filter(t=>{
    const k=`${t.date}|${merchantKey(t.merchant)}|${t.amount}|${t.currency}`;
    if(seen.has(k)) return false; seen.add(k); return true; });
  const groups=new Map<string,StatementTxn[]>();
  for(const t of uniq){const k=`${merchantKey(t.merchant)}|${t.currency}`;
    groups.set(k,[...(groups.get(k)||[]),t]); }
  const out:RecurringProposal[]=[];
  for(const g of groups.values()){
    if(g.length<2) continue;
    const sorted=[...g].sort((a,b)=>a.date.localeCompare(b.date));
    const gaps:number[]=[];
    for(let i=1;i<sorted.length;i++)
      gaps.push(Math.round((parseDateOnly(sorted[i].date)!.getTime()-parseDateOnly(sorted[i-1].date)!.getTime())/86400000));
    if(!gaps.every(d=>d>=20&&d<=40)) continue;
    const amounts=sorted.map(t=>t.amount);
    if(Math.max(...amounts)/Math.min(...amounts)>1.5) continue;
    const medianGap=[...gaps].sort((a,b)=>a-b)[Math.floor(gaps.length/2)];
    const last=sorted[sorted.length-1],first=sorted[0],prev=sorted[sorted.length-2];
    const next=parseDateOnly(last.date)!; next.setDate(next.getDate()+medianGap);
    const mk=merchantKey(last.merchant);
    out.push({merchant:last.merchant,amount:last.amount,currency:last.currency,cycle:'monthly',
      count:sorted.length,firstDate:first.date,lastDate:last.date,nextRenewal:dateOnly(next),
      medianGapDays:medianGap,
      priceHistory:sorted.map(t=>({date:t.date,amount:t.amount,source:'statement'})),
      changePct:(last.amount-first.amount)/first.amount*100,
      lastChangePct:(last.amount-prev.amount)/prev.amount*100,
      alreadyTracked:existing.some(s=>!s.sample&&(merchantKey(s.tool)===mk||merchantKey(s.vendor)===mk))}); }
  return out.sort((a,b)=>b.count-a.count||b.amount-a.amount); }
export function proposalToSub(p:RecurringProposal):Sub{
  return {id:uid(),tool:p.merchant,vendor:p.merchant,category:'Other',owner:'',department:'',
    amount:p.amount,currency:p.currency,cycle:'monthly',seats:0,renewal:p.nextRenewal,
    noticeDays:30,contractEnd:'',autoRenew:true,criticality:'important',
    priceHistory:p.priceHistory,source:'bank/card statement (user-confirmed)'}; }

/* ---------- Renewal / notice-deadline .ics export ---------- */
export interface IcsEvent { uid:string; date:string; summary:string; description:string }
export function nextRenewalDate(s:Sub,now=new Date()):string|null{
  let d=parseDateOnly(s.renewal); if(!d) return null;
  const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  if(!s.autoRenew) return d>=today?s.renewal:null;
  const step=s.cycle==='monthly'?1:s.cycle==='quarterly'?3:12;
  let guard=0;
  while(d<today&&guard++<600) d=addMonthsClamped(d,step);
  return dateOnly(d); }
export function icsEvents(subs:Sub[],now=new Date()):IcsEvent[]{
  const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const out:IcsEvent[]=[];
  for(const s of subs){
    const ren=nextRenewalDate(s,now); if(!ren) continue;
    const label=s.sample?'[SAMPLE] ':'';
    out.push({uid:`${s.id}-renewal@spendscope`,date:ren,
      summary:`${label}${s.tool} ${s.autoRenew?'renews':'expires'} — ${s.currency} ${s.amount} ${s.cycle}`,
      description:`${label}Vendor ${s.vendor||s.tool}. Category ${s.category}. Owner ${s.owner||'none recorded'}. ${s.autoRenew?'Auto-renews.':'Does not auto-renew.'} Exported from SpendScope.`});
    if(s.autoRenew&&s.noticeDays>0){
      const nd=parseDateOnly(ren)!; nd.setDate(nd.getDate()-s.noticeDays);
      if(nd>=today) out.push({uid:`${s.id}-notice@spendscope`,date:dateOnly(nd),
        summary:`${label}Notice deadline: cancel ${s.tool} by today to stop ${ren} renewal`,
        description:`${label}${s.tool} auto-renews ${ren} (${s.currency} ${s.amount} ${s.cycle}); ${s.noticeDays}d notice required. Owner ${s.owner||'none recorded'}.`}); } }
  return out.sort((a,b)=>a.date.localeCompare(b.date)); }
const icsEscape=(s:string)=>s.replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n');
function icsFold(line:string):string{
  if(line.length<=73) return line;
  const parts=[line.slice(0,73)]; let rest=line.slice(73);
  while(rest.length>72){parts.push(' '+rest.slice(0,72));rest=rest.slice(72);}
  if(rest) parts.push(' '+rest);
  return parts.join('\r\n'); }
export function exportIcs(subs:Sub[],now=new Date()):string{
  const stamp=now.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SpendScope//Renewals//EN','CALSCALE:GREGORIAN'];
  for(const e of icsEvents(subs,now)){
    const d=parseDateOnly(e.date)!; const end=new Date(d); end.setDate(end.getDate()+1);
    const ymd=(x:Date)=>`${x.getFullYear()}${String(x.getMonth()+1).padStart(2,'0')}${String(x.getDate()).padStart(2,'0')}`;
    lines.push('BEGIN:VEVENT',`UID:${e.uid}`,`DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(d)}`,`DTEND;VALUE=DATE:${ymd(end)}`,
      `SUMMARY:${icsEscape(e.summary)}`,`DESCRIPTION:${icsEscape(e.description)}`,'END:VEVENT'); }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n')+'\r\n'; }

/* ---------- Backup export / restore (round-trip, sanitized) ---------- */
export interface BackupState { subs:Sub[]; home:string; rates:Record<string,number>;
  fxDate:string; fxCheckedAt:string; fxSource:string }
export function makeBackup(state:BackupState,now=new Date()){
  return {app:'spendscope',version:'0.3.0',exportedAt:now.toISOString(),
    subs:state.subs,home:state.home,rates:state.rates,fxDate:state.fxDate,
    fxCheckedAt:state.fxCheckedAt,fxSource:state.fxSource}; }
function sanitizeSub(raw:any):Sub|null{
  if(!raw||typeof raw!=='object') return null;
  const str=(v:any)=>typeof v==='string'?v:'';
  const tool=str(raw.tool).trim(); const amount=Number(raw.amount);
  if(!tool||!isFinite(amount)||amount<=0) return null;
  if(!['monthly','quarterly','annual'].includes(raw.cycle)) return null;
  const history=Array.isArray(raw.priceHistory)?raw.priceHistory
    .filter((p:any)=>p&&isFinite(Number(p.amount))&&Number(p.amount)>0)
    .map((p:any)=>({date:parseDateOnly(str(p.date))?str(p.date):'',amount:Number(p.amount),
      ...(str(p.source)?{source:str(p.source)}:{})})):undefined;
  // Only known fields survive restore — secrets/URLs/extra fields in a backup never round-trip.
  return {id:str(raw.id)||uid(),tool,vendor:str(raw.vendor)||tool,
    category:str(raw.category)||'Other',owner:str(raw.owner),department:str(raw.department),
    amount,currency:/^[A-Za-z]{3}$/.test(str(raw.currency))?str(raw.currency).toUpperCase():'USD',
    cycle:raw.cycle,seats:Math.max(0,Math.round(Number(raw.seats)||0)),
    renewal:str(raw.renewal),noticeDays:Math.max(0,Math.round(Number(raw.noticeDays??30)||0)),
    contractEnd:str(raw.contractEnd),autoRenew:raw.autoRenew!==false,
    criticality:['critical','important','nice'].includes(raw.criticality)?raw.criticality:'important',
    ...(raw.sample?{sample:true}:{}),...(history?.length?{priceHistory:history}:{}),
    ...(str(raw.source)?{source:str(raw.source)}:{})}; }
export interface BackupParse extends BackupState { skipped:number; duplicates:number }
export function parseBackup(text:string):BackupParse{
  let j:any; try{j=JSON.parse(text);}catch{throw new Error('Backup is not valid JSON.');}
  if(!j||!Array.isArray(j.subs)) throw new Error('Backup has no subs list — not a SpendScope backup.');
  const seen=new Set<string>(); const subs:Sub[]=[]; let skipped=0,duplicates=0;
  for(const raw of j.subs){const s=sanitizeSub(raw);
    if(!s){skipped++;continue;}
    const k=subKey(s); if(seen.has(k)){duplicates++;continue;} seen.add(k); subs.push(s); }
  const rates:Record<string,number>={};
  if(j.rates&&typeof j.rates==='object')
    for(const [k,v] of Object.entries(j.rates))
      if(/^[A-Za-z]{3}$/.test(k)&&isFinite(Number(v))&&Number(v)>0) rates[k.toUpperCase()]=Number(v);
  if(!rates.USD) rates.USD=1;
  return {subs,skipped,duplicates,
    home:/^[A-Za-z]{3}$/.test(j.home||'')?String(j.home).toUpperCase():'USD',
    rates,fxDate:parseDateOnly(j.fxDate||'')?j.fxDate:'',
    fxCheckedAt:typeof j.fxCheckedAt==='string'?j.fxCheckedAt:'',
    fxSource:typeof j.fxSource==='string'?j.fxSource:''}; }
