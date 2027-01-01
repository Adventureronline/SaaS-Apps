import {useEffect,useMemo,useRef,useState} from 'react';
import {Sub,intelligence,parseCsv,exportCsv,makeSampleSubs,categories,uid,monthly,fxStatus,relativeDays,mergeSubs,purgeMixedSamples,updateSub,priceChange,parseStatementCsv,detectRecurring,proposalToSub,RecurringProposal,exportIcs,icsEvents,makeBackup,parseBackup} from './lib';
const load=(k:string,f:any)=>{try{const v=localStorage.getItem(k)??localStorage.getItem(k.replace('ss-','sl-'));
  return v?JSON.parse(v):f}catch{return f}};
const money=(n:number,cur:string)=>new Intl.NumberFormat(undefined,{style:'currency',currency:cur,maximumFractionDigits:0}).format(n);
const fmtDate=(s:string)=>{const d=new Date(s+'T00:00:00');
  return isNaN(d.getTime())?s:d.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});};
export default function App(){
 const [subs,setSubs]=useState<Sub[]>(()=>{
   const stored=load('ss-subs',null) as Sub[]|null;
   if(!stored) return makeSampleSubs();
   // A stored all-sample portfolio gets fresh relative renewal dates so the demo never rots.
   if(stored.length&&stored.every(s=>s.sample)) return makeSampleSubs();
   return purgeMixedSamples(stored);});
 const [tab,setTab]=useState('Terminal'); const [home,setHome]=useState(()=>load('ss-home','USD'));
 const [rates,setRates]=useState<Record<string,number>>(()=>load('ss-rates',{USD:1,EUR:0.92,GBP:0.79,INR:92.89}));
 const [fxDate,setFxDate]=useState(()=>load('ss-fxdate','')); const [fxFailed,setFxFailed]=useState(false);
 const [fxCheckedAt,setFxCheckedAt]=useState(()=>load('ss-fxchecked',''));
 const [proposals,setProposals]=useState<RecurringProposal[]>([]);
 const [editingId,setEditingId]=useState('');
 const [msg,setMsg]=useState('');
 const [form,setForm]=useState({tool:'',vendor:'',category:'Chat',owner:'',department:'',amount:'',currency:'USD',cycle:'monthly',seats:'',renewal:'',noticeDays:'30',contractEnd:'',autoRenew:true,criticality:'important'});
 const fileRef=useRef<HTMLInputElement>(null); const stmtRef=useRef<HTMLInputElement>(null);
 const backupRef=useRef<HTMLInputElement>(null);
 useEffect(()=>{localStorage.setItem('ss-subs',JSON.stringify(subs))},[subs]);
 useEffect(()=>{localStorage.setItem('ss-home',JSON.stringify(home))},[home]);
 const intel=useMemo(()=>intelligence(subs,home,rates),[subs,home,rates]);
 const fx=fxStatus(fxDate,new Date(),fxFailed,fxCheckedAt?new Date(fxCheckedAt).toLocaleString():'');
 const fxBasis=fx.kind==='live'?`live-ecb-${fxDate}`:fx.kind==='stale'?`stale-ecb-${fxDate}-flagged`:'sample-rates-flagged';
 const maxF=Math.max(...intel.forecast.map(f=>f.total),1);
 const forecastTotal=intel.forecast.reduce((a,f)=>a+f.total,0);
 const peak=intel.forecast.reduce((a,f)=>f.total>a.total?f:a,intel.forecast[0]);
 const empty=subs.length===0;
 async function fetchFx(){ setMsg('Fetching live FX (Frankfurter / ECB)…');
   try{ const r=await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,INR,JPY,AUD,CAD');
     if(!r.ok) throw new Error(String(r.status));
     const j=await r.json(); const nr={USD:1,...j.rates}; const checked=new Date().toISOString();
     setRates(nr); setFxDate(j.date); setFxFailed(false); setFxCheckedAt(checked);
     localStorage.setItem('ss-rates',JSON.stringify(nr)); localStorage.setItem('ss-fxdate',JSON.stringify(j.date));
     localStorage.setItem('ss-fxchecked',JSON.stringify(checked));
     setMsg(`Live FX updated — Frankfurter / ECB reference date ${j.date}, checked ${new Date(checked).toLocaleString()}. 1 USD = ${nr.INR} INR.`); }
   catch{ setFxFailed(true);
     setMsg('FX fetch failed (offline?) — rates below are labelled '+(fxDate?`STALE (cached ECB ${fxDate})`:'SAMPLE (built-in approximations)')+'.'); } }
 function add(){ const amount=+form.amount;
   if(!form.tool.trim()){setMsg('Add a tool name first.');return;}
   if(!amount||amount<=0){setMsg('Amount must be a positive number — the contract amount per cycle, not per seat.');return;}
   const patch={tool:form.tool.trim(),vendor:form.vendor.trim()||form.tool.trim(),category:form.category,
     owner:form.owner.trim(),department:form.department.trim(),amount,currency:form.currency,
     cycle:form.cycle as Sub['cycle'],seats:Math.max(0,Math.round(+form.seats||0)),
     renewal:form.renewal||new Date().toISOString().slice(0,10),
     noticeDays:Math.max(0,Math.round(+form.noticeDays||0)),contractEnd:form.contractEnd,
     autoRenew:form.autoRenew,criticality:form.criticality as Sub['criticality']};
   if(editingId){ setSubs(updateSub(subs,editingId,patch)); setEditingId('');
     setMsg(`Saved changes to ${patch.tool}. Amount changes are kept in its price history.`); }
   else{ const r=mergeSubs(subs,[{id:uid(),...patch}]); setSubs(r.subs);
     setMsg(r.duplicates?`${patch.tool} already tracked with identical terms — not double-counted.`
       :`Added ${patch.tool}.`+(r.purgedSamples?` Sample portfolio auto-cleared (${r.purgedSamples} SAMPLE tools removed).`:'')); }
   setForm({...form,tool:'',vendor:'',amount:'',owner:'',department:'',seats:'',contractEnd:''}); }
 function startEdit(s:Sub){ setEditingId(s.id);
   setForm({tool:s.tool,vendor:s.vendor,category:s.category,owner:s.owner,department:s.department,
     amount:String(s.amount),currency:s.currency,cycle:s.cycle,seats:String(s.seats||''),
     renewal:s.renewal,noticeDays:String(s.noticeDays),contractEnd:s.contractEnd,
     autoRenew:s.autoRenew,criticality:s.criticality});
   setTab('Portfolio'); window.scrollTo({top:0,behavior:'smooth'}); }
 function download(name:string,text:string){const a=document.createElement('a');
   a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download=name;a.click();}
 const emptyState=<section className="card empty"><h2>No tools tracked yet</h2>
   <p>Your portfolio is empty, so every total is honestly zero — nothing is being guessed or filled in.
   Add your first SaaS tool, import a CSV, or load the labelled sample portfolio to see how overlap,
   renewal and forecast intelligence works.</p>
   <div className="row"><button className="primary" onClick={()=>setTab('Portfolio')}>Add a tool</button>
   <button onClick={()=>setTab('Data')}>Import CSV</button>
   <button onClick={()=>{setSubs(makeSampleSubs());setMsg('Sample portfolio loaded (labelled SAMPLE, renewal dates relative to today).');}}>Load samples</button></div></section>;
 return <div className="wrap">
  <header><div className="logo">▦</div><div><h1>SPENDSCOPE</h1>
   <p>Every SaaS tool you pay for — overlap, renewals, who owns it, where spend goes.</p></div>
   <nav>{['Terminal','Portfolio','Forecast','Data'].map(t=>
     <button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  <div className="ticker"><span>● LIVE TERMINAL</span><span>{subs.length} tools tracked</span>
   <span>{intel.overlaps.length} overlap categories</span><span>top vendor {intel.concentration.topVendor} {Math.round(intel.concentration.topShare*100)}%</span>
   <span>HHI {intel.concentration.hhi}</span>
   <span className={`fxpill ${fx.kind}`}>{fx.kind==='sample'?'FX: SAMPLE RATES':fx.kind==='stale'?`FX: STALE (${fxDate})`:`FX: ECB ${fxDate}`}</span>
   {intel.sampleCount>0&&<span className="fxpill sample">SAMPLE DATA: {intel.sampleCount}/{subs.length} tools</span>}</div>
  {intel.sampleCount>0&&<div className="banner">⚠ <b>Sample portfolio{intel.sampleCount<subs.length?' mixed with your tools':''}.</b>{' '}
   {intel.sampleCount} of {subs.length} tools are labelled SAMPLE with illustrative amounts and renewal dates relative to today —
   totals are a demo until your first real add/import, which auto-clears them. <button onClick={()=>setSubs(subs.filter(s=>!s.sample))}>Remove samples</button></div>}
  {msg&&<div className="msg">{msg}</div>}
  {tab==='Terminal'&&(empty?emptyState:<>
   <section className="grid4">
    <div className="card big"><b>{money(intel.monthlyHome,home)}</b><span>monthly run-rate ({home}){intel.sampleCount?' · incl. SAMPLE tools':''}{fx.kind!=='live'?' · FX '+(fx.kind==='sample'?'SAMPLE RATES':'STALE')+' — flagged, fetch live FX':''}</span></div>
    <div className="card big"><b>{money(intel.annualHome,home)}</b><span>annualized spend</span></div>
    <div className="card big warn"><b>{money(intel.overlaps.reduce((a,o)=>a+o.saveIfOne,0),home)}/mo</b><span>overlap consolidation ceiling</span></div>
    <div className="card big"><b>{intel.renewals.filter(r=>r.days!==null&&r.days>=0&&r.days<=30).length}</b><span>renewals in next 30 days</span></div>
   </section>
   <section className="grid2">
    <div className="card"><h2>⚠ Intelligence findings</h2>
     {intel.findings.length?intel.findings.map((f,i)=><p key={i} className="find">{f}</p>):<p>No findings. Portfolio looks clean.</p>}</div>
    <div className="card"><h2>Spend by category</h2>
     {intel.byCategory.map(c=><div key={c.category} className="bar-row"><span>{c.category}<small> {c.tools.join(', ')}</small></span>
       <div className="bar"><i style={{width:`${intel.monthlyHome?c.monthly/intel.monthlyHome*100:0}%`}}/></div>
       <b>{money(c.monthly,home)}</b></div>)}
     <h2>Vendor concentration</h2>
     {intel.byVendor.slice(0,5).map(v=><div key={v.vendor} className="bar-row"><span>{v.vendor}</span>
       <div className="bar alt"><i style={{width:`${v.share*100}%`}}/></div><b>{Math.round(v.share*100)}%</b></div>)}
    </div>
   </section>
   {intel.overlaps.length>0&&<section className="card"><h2>Overlap — what consolidating could save</h2>
    {intel.overlaps.map(o=><div key={o.category} className="bar-row overlap-row">
      <span>{o.category}<small> {o.tools.join(' + ')}</small></span>
      <span className="dim">now {money(o.monthly,home)}/mo → keep one ≈ {money(o.keeperMonthly,home)}/mo
      ({o.basis==='per-seat'?'cheapest per-seat × largest seat count':'priciest tool; add seats for per-seat math'})</span>
      <b className="save">save ≤ {money(o.saveIfOne,home)}/mo</b></div>)}
    <p className="dim">A ceiling, not a promise: migration effort, feature gaps and contract terms decide what is actually saveable.</p></section>}
   <section className="card"><h2>Home currency & live FX</h2>
    <div className="row">{['USD','INR','EUR','GBP'].map(c=>
      <button key={c} className={home===c?'on':''} onClick={()=>setHome(c)}>{c}</button>)}
     <button onClick={fetchFx}>Fetch live FX</button>
     <span className={`fxpill ${fx.kind}`}>{fx.label}</span></div>
    <p className="dim">Frankfurter (ECB daily reference, business days). Unknown currencies are excluded from totals, never guessed.
    {fx.kind!=='live'&&' Conversions right now use '+(fx.kind==='sample'?'built-in sample approximations':'stale cached rates')+' — fetch live FX before quoting numbers.'}</p>
   </section></>)}
  {tab==='Portfolio'&&<>
   <section className="card"><h2>{editingId?'Edit tool (in place)':'Register a SaaS tool'}</h2><div className="form">
    <input placeholder="tool e.g. Slack" value={form.tool} onChange={e=>setForm({...form,tool:e.target.value})}/>
    <input placeholder="vendor" value={form.vendor} onChange={e=>setForm({...form,vendor:e.target.value})}/>
    <select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{categories.map(c=><option key={c}>{c}</option>)}</select>
    <input placeholder="owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/>
    <input placeholder="amount per cycle" type="number" min="0" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/>
    <select value={form.currency} onChange={e=>setForm({...form,currency:e.target.value})}>{['USD','INR','EUR','GBP'].map(c=><option key={c}>{c}</option>)}</select>
    <select value={form.cycle} onChange={e=>setForm({...form,cycle:e.target.value})}>{['monthly','quarterly','annual'].map(c=><option key={c}>{c}</option>)}</select>
    <input placeholder="seats" type="number" min="0" value={form.seats} onChange={e=>setForm({...form,seats:e.target.value})}/>
    <label>Renewal <input type="date" value={form.renewal} onChange={e=>setForm({...form,renewal:e.target.value})}/></label>
    <label>Notice days <input type="number" min="0" value={form.noticeDays} onChange={e=>setForm({...form,noticeDays:e.target.value})}/></label>
    <input placeholder="department" value={form.department} onChange={e=>setForm({...form,department:e.target.value})}/>
    <label>Contract end <input type="date" value={form.contractEnd} onChange={e=>setForm({...form,contractEnd:e.target.value})}/></label>
    <select value={form.criticality} onChange={e=>setForm({...form,criticality:e.target.value})}>{['critical','important','nice'].map(c=><option key={c}>{c}</option>)}</select>
    <label><input type="checkbox" checked={form.autoRenew} onChange={e=>setForm({...form,autoRenew:e.target.checked})}/> auto-renew</label>
    <button className="primary" onClick={add}>{editingId?'Save changes':'Add tool'}</button>
    {editingId&&<button onClick={()=>setEditingId('')}>Cancel edit</button>}</div>
    <p className="dim">Amount is the full contract amount per cycle (not per seat). Seats power the per-seat overlap math.</p></section>
   {empty?emptyState:<section className="grid3">{subs.map(s=>{const r=intel.renewals.find(x=>x.sub.id===s.id);
     return <div key={s.id} className="card tool"><div className="row spread"><b>{s.tool}</b>
       {s.sample&&<span className="tag">SAMPLE</span>}{r?.noticePassed&&<span className="tag red">NOTICE PASSED</span>}</div>
      <p>{s.vendor} · {s.category} · {s.department||'—'}</p>
      <p className="amt">{money(monthly(s),s.currency)}/mo <small>({s.amount} {s.currency} {s.cycle}{s.seats?`, ${s.seats} seats · ${money(monthly(s)/s.seats,s.currency)}/seat/mo`:''})</small></p>
      <p>Owner {s.owner||<b className="red">none</b>} · renews {fmtDate(s.renewal)} ({relativeDays(r?r.days:null)}) · notice {s.noticeDays}d{s.autoRenew?' · auto-renew':' · no auto-renew'}</p>
      {(()=>{const pc=priceChange(s); return pc?<p className={pc.pct>0?'red':''}>{pc.pct>0?'⚠ Price increase':'Price decrease'}: {s.currency} {pc.from} → {pc.to} ({pc.pct>0?'+':''}{pc.pct.toFixed(1)}%{pc.date?`, ${fmtDate(pc.date)}`:''})</p>:null;})()}
      {s.priceHistory&&s.priceHistory.length>1&&<p className="dim">Price history: {s.priceHistory.map(h=>`${h.date?fmtDate(h.date):'date unknown'} ${s.currency} ${h.amount}`).join(' · ')}</p>}
      {s.source&&<p className="dim">Source: {s.source}</p>}
      <div className="row"><button onClick={()=>startEdit(s)}>Edit</button>
      <button onClick={()=>setSubs(subs.filter(x=>x.id!==s.id))}>Remove</button></div></div>;})}</section>}</>}
  {tab==='Forecast'&&(empty?emptyState:<section className="card"><h2>12-month cash forecast ({home})</h2>
   <p className="dim">Monthly tools every month; annual/quarterly contracts land as lumps on their actual renewal dates
   (a renewal that already passed this month is not counted again). Non-auto-renew contracts stop at their term end; a monthly contract ending mid-month is prorated by active days in that final month, never billed full.
   This is contract math on your data{intel.sampleCount?', SAMPLE tools included and labelled':''}, not a prediction of price rises.</p>
   <div className="row"><span className="fxpill live">12-month cash out: {money(forecastTotal,home)}</span>
    <span className="fxpill stale">Peak month: {peak.month} · {money(peak.total,home)}</span>
    <span className={`fxpill ${fx.kind}`}>{fx.kind==='live'?`FX ECB ${fxDate}`:fx.kind==='stale'?'FX STALE — fetch live FX':'FX SAMPLE RATES — fetch live FX'}</span></div>
   <div className="chart">{intel.forecast.map(f=><div key={f.month} className="col">
     <b>{money(f.total,home)}</b><i style={{height:`${Math.max(4,f.total/maxF*180)}px`}}/><span>{f.month}</span></div>)}</div>
   <h2>Renewal radar</h2>{intel.renewals.map(r=><p key={r.sub.id} className="find">
     {r.sub.tool}{r.sub.sample?' (SAMPLE)':''} — {relativeDays(r.days)} · {fmtDate(r.sub.renewal)} · {money(r.sub.amount,r.sub.currency)} {r.sub.cycle}
     {r.noticePassed?' · ⚠ notice window passed, auto-renew locked':''}</p>)}</section>)}
  {tab==='Data'&&<><section className="card"><h2>Import / export</h2>
   <p className="dim">Portfolio CSV columns: tool,vendor,category,owner,department,amount,currency,cycle,seats,renewal,notice_days,auto_renew,criticality.
   Quoted fields with commas are supported. First real import/add auto-clears the SAMPLE portfolio;
   re-importing the same file dedupes instead of double-counting. Exports label SAMPLE rows and the FX basis
   (live ECB / stale / sample rates) — sample or stale rates are never presented as live.</p>
   <div className="row">
    <input ref={fileRef} type="file" accept=".csv" hidden onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;
      const rows=parseCsv(await f.text());
      if(!rows.length){setMsg('No portfolio rows found in that CSV — nothing changed.');return;}
      const r=mergeSubs(subs,rows); setSubs(r.subs);
      setMsg(`Imported ${r.added} tools from CSV`+(r.duplicates?`, ${r.duplicates} duplicates skipped`:'')
        +(r.purgedSamples?`. Sample portfolio auto-cleared (${r.purgedSamples} SAMPLE tools removed).`:'.'));}}/>
    <button onClick={()=>fileRef.current?.click()}>Import portfolio CSV</button>
    <button onClick={()=>download('spendscope-portfolio.csv',exportCsv(subs,home,rates,fxBasis))}>Export CSV (formula-safe, SAMPLE/FX labelled)</button>
    <button onClick={()=>{const ev=icsEvents(subs);
      download('spendscope-renewals.ics',exportIcs(subs));
      setMsg(ev.length?`Renewal calendar exported: ${ev.length} events (renewals/expiries + notice deadlines${intel.sampleCount?', SAMPLE labelled':''}).`
        :'No upcoming renewal or notice dates to export — check renewal dates.');}}>Export renewals .ics</button>
    <button onClick={()=>download('spendscope-backup.json',JSON.stringify(makeBackup({subs,home,rates,fxDate,fxCheckedAt,fxSource:'Frankfurter (ECB daily reference)'}),null,2))}>JSON backup</button>
    <input ref={backupRef} type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;
      try{const b=parseBackup(await f.text());
        setSubs(purgeMixedSamples(b.subs)); setHome(b.home); setRates(b.rates); setFxDate(b.fxDate);
        setFxCheckedAt(b.fxCheckedAt); setFxFailed(false);
        localStorage.setItem('ss-rates',JSON.stringify(b.rates));
        localStorage.setItem('ss-fxdate',JSON.stringify(b.fxDate));
        localStorage.setItem('ss-fxchecked',JSON.stringify(b.fxCheckedAt));
        setMsg(`Backup restored: ${b.subs.length} tools`+(b.skipped?`, ${b.skipped} invalid rows skipped`:'')
          +(b.duplicates?`, ${b.duplicates} duplicates skipped`:'')+'.');}
      catch(err){setMsg('Restore failed: '+(err instanceof Error?err.message:'unreadable backup')+' Nothing changed.');}}}/>
    <button onClick={()=>backupRef.current?.click()}>Restore JSON backup</button>
    <button onClick={()=>window.print()}>Print report</button>
    <button onClick={()=>{setSubs(makeSampleSubs());setProposals([]);setMsg('Sample portfolio restored (labelled SAMPLE, dates relative to today).');}}>Restore samples</button>
    {intel.sampleCount>0&&<button onClick={()=>setSubs(subs.filter(s=>!s.sample))}>Remove samples only</button>}
    <button onClick={()=>{setSubs([]);setProposals([]);}}>Clear all</button></div>
   {empty&&<p className="dim">Portfolio is empty — import a CSV or restore samples to get started.</p>}
   <p className="dim">Honest limits: no live bank/vendor connection — statement files you import are parsed on this device only.
   Overlap saving is a ceiling, not a guarantee. FX is ECB daily reference, not your card rate; sample/stale rates are labelled and flagged in totals.</p>
  </section>
  <section className="card"><h2>Bank / card statement → recurring charges</h2>
   <p className="dim">Import a statement CSV (date, description/merchant, amount or debit/credit, currency — common bank/card
   shapes and aliases). Charges only; payments, credits and refunds are skipped. Same merchant, similar amount,
   monthly-ish cadence (20–40 days) becomes a <b>proposed</b> subscription — nothing is added until you confirm it.
   One-off and irregular spend is never proposed. Price rises across charges are kept as price history and flagged.
   Importing a real statement auto-clears SAMPLE tools.</p>
   <div className="row">
    <input ref={stmtRef} type="file" accept=".csv" hidden onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;
      const parsed=parseStatementCsv(await f.text(),home);
      if(!parsed.txns.length){setMsg('No charges found in that statement CSV (need date, description/merchant and amount/debit columns) — nothing changed.');return;}
      const kept=subs.filter(s=>!s.sample); const purged=subs.length-kept.length;
      if(purged) setSubs(kept);
      const found=detectRecurring(parsed.txns,kept); setProposals(found);
      setMsg(`Statement parsed on-device: ${parsed.txns.length} charges, ${parsed.skipped} rows skipped (credits/payments/invalid/duplicates). `
        +(found.length?`${found.length} recurring charge${found.length>1?'s':''} proposed below — confirm to add.`
          :'No recurring monthly charges detected — one-offs are not proposed.')
        +(purged?` Sample portfolio auto-cleared (${purged} SAMPLE tools removed).`:''));}}/>
    <button onClick={()=>stmtRef.current?.click()}>Import statement CSV</button></div>
   {proposals.map((pr,i)=><div key={pr.merchant+pr.currency} className="find">
     <b>{pr.merchant}</b> — {pr.currency} {pr.amount}/mo · {pr.count} charges {fmtDate(pr.firstDate)} → {fmtDate(pr.lastDate)}
     · every ~{pr.medianGapDays}d · next expected {fmtDate(pr.nextRenewal)}
     {pr.changePct!==0&&<span className={pr.changePct>0?'red':''}> · price {pr.changePct>0?'rose':'fell'} {Math.abs(pr.changePct).toFixed(1)}% over statement ({pr.priceHistory.map(h=>h.amount).join(' → ')})</span>}
     {pr.alreadyTracked?<span className="tag">ALREADY TRACKED</span>:null}
     <div className="row">
       {!pr.alreadyTracked&&<button className="primary" onClick={()=>{const r=mergeSubs(subs,[proposalToSub(pr)]);
         setSubs(r.subs); setProposals(proposals.filter((_,j)=>j!==i));
         setMsg(r.duplicates?`${pr.merchant} already tracked with identical terms — not double-counted.`
           :`Added ${pr.merchant} from statement, with price history. Set owner/category/seats via Edit in Portfolio.`);}}>Confirm &amp; add</button>}
       <button onClick={()=>setProposals(proposals.filter((_,j)=>j!==i))}>Dismiss</button>
     </div></div>)}
  </section></>}
  <footer>SpendScope v0.3.0 · local-first, no login · Backend: Python FastAPI + PostgreSQL in server/ · data stays on this device</footer>
 </div>;
}
