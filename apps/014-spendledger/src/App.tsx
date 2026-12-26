import {useEffect,useMemo,useRef,useState} from 'react';
import {Sub,intelligence,parseCsv,exportCsv,makeSampleSubs,categories,uid,monthly,fxStatus,relativeDays} from './lib';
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
   return stored;});
 const [tab,setTab]=useState('Terminal'); const [home,setHome]=useState(()=>load('ss-home','USD'));
 const [rates,setRates]=useState<Record<string,number>>(()=>load('ss-rates',{USD:1,EUR:0.92,GBP:0.79,INR:92.89}));
 const [fxDate,setFxDate]=useState(()=>load('ss-fxdate','')); const [fxFailed,setFxFailed]=useState(false);
 const [msg,setMsg]=useState('');
 const [form,setForm]=useState({tool:'',vendor:'',category:'Chat',owner:'',amount:'',currency:'USD',cycle:'monthly',seats:'',renewal:'',noticeDays:'30'});
 const fileRef=useRef<HTMLInputElement>(null);
 useEffect(()=>{localStorage.setItem('ss-subs',JSON.stringify(subs))},[subs]);
 useEffect(()=>{localStorage.setItem('ss-home',JSON.stringify(home))},[home]);
 const intel=useMemo(()=>intelligence(subs,home,rates),[subs,home,rates]);
 const fx=fxStatus(fxDate,new Date(),fxFailed);
 const maxF=Math.max(...intel.forecast.map(f=>f.total),1);
 const forecastTotal=intel.forecast.reduce((a,f)=>a+f.total,0);
 const peak=intel.forecast.reduce((a,f)=>f.total>a.total?f:a,intel.forecast[0]);
 const empty=subs.length===0;
 async function fetchFx(){ setMsg('Fetching live FX (Frankfurter / ECB)…');
   try{ const r=await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,INR,JPY,AUD,CAD');
     if(!r.ok) throw new Error(String(r.status));
     const j=await r.json(); const nr={USD:1,...j.rates}; setRates(nr); setFxDate(j.date); setFxFailed(false);
     localStorage.setItem('ss-rates',JSON.stringify(nr)); localStorage.setItem('ss-fxdate',JSON.stringify(j.date));
     setMsg(`Live FX updated — ECB reference date ${j.date}. 1 USD = ${nr.INR} INR.`); }
   catch{ setFxFailed(true);
     setMsg('FX fetch failed (offline?) — rates below are labelled '+(fxDate?`STALE (cached ECB ${fxDate})`:'SAMPLE (built-in approximations)')+'.'); } }
 function add(){ const amount=+form.amount;
   if(!form.tool.trim()){setMsg('Add a tool name first.');return;}
   if(!amount||amount<=0){setMsg('Amount must be a positive number — the contract amount per cycle, not per seat.');return;}
   setSubs([{id:uid(),tool:form.tool.trim(),vendor:form.vendor.trim()||form.tool.trim(),category:form.category,owner:form.owner.trim(),department:'',
     amount,currency:form.currency,cycle:form.cycle as Sub['cycle'],seats:Math.max(0,Math.round(+form.seats||0)),
     renewal:form.renewal||new Date().toISOString().slice(0,10),noticeDays:Math.max(0,Math.round(+form.noticeDays||30)),contractEnd:'',
     autoRenew:true,criticality:'important'},...subs]);
   setForm({...form,tool:'',vendor:'',amount:'',owner:''});
   setMsg(intel.sampleCount?`Added ${form.tool.trim()}. Sample tools are still in the totals — remove them in Data when ready.`:`Added ${form.tool.trim()}.`); }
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
   totals are a demo until you replace them. <button onClick={()=>setSubs(subs.filter(s=>!s.sample))}>Remove samples</button></div>}
  {msg&&<div className="msg">{msg}</div>}
  {tab==='Terminal'&&(empty?emptyState:<>
   <section className="grid4">
    <div className="card big"><b>{money(intel.monthlyHome,home)}</b><span>monthly run-rate ({home}){intel.sampleCount?' · incl. samples':''}</span></div>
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
   <section className="card"><h2>Register a SaaS tool</h2><div className="form">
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
    <button className="primary" onClick={add}>Add tool</button></div>
    <p className="dim">Amount is the full contract amount per cycle (not per seat). Seats power the per-seat overlap math.</p></section>
   {empty?emptyState:<section className="grid3">{subs.map(s=>{const r=intel.renewals.find(x=>x.sub.id===s.id);
     return <div key={s.id} className="card tool"><div className="row spread"><b>{s.tool}</b>
       {s.sample&&<span className="tag">SAMPLE</span>}{r?.noticePassed&&<span className="tag red">NOTICE PASSED</span>}</div>
      <p>{s.vendor} · {s.category} · {s.department||'—'}</p>
      <p className="amt">{money(monthly(s),s.currency)}/mo <small>({s.amount} {s.currency} {s.cycle}{s.seats?`, ${s.seats} seats · ${money(monthly(s)/s.seats,s.currency)}/seat/mo`:''})</small></p>
      <p>Owner {s.owner||<b className="red">none</b>} · renews {fmtDate(s.renewal)} ({relativeDays(r?r.days:null)}) · notice {s.noticeDays}d{s.autoRenew?' · auto-renew':' · no auto-renew'}</p>
      <button onClick={()=>setSubs(subs.filter(x=>x.id!==s.id))}>Remove</button></div>;})}</section>}</>}
  {tab==='Forecast'&&(empty?emptyState:<section className="card"><h2>12-month cash forecast ({home})</h2>
   <p className="dim">Monthly tools every month; annual/quarterly contracts land as lumps on their actual renewal dates
   (a renewal that already passed this month is not counted again). Non-auto-renew contracts stop at their term end.
   This is contract math on your data{intel.sampleCount?', samples included':''}, not a prediction of price rises.</p>
   <div className="row"><span className="fxpill live">12-month cash out: {money(forecastTotal,home)}</span>
    <span className="fxpill stale">Peak month: {peak.month} · {money(peak.total,home)}</span>
    <span className={`fxpill ${fx.kind}`}>{fx.kind==='live'?`FX ECB ${fxDate}`:fx.kind==='stale'?'FX STALE — fetch live FX':'FX SAMPLE RATES — fetch live FX'}</span></div>
   <div className="chart">{intel.forecast.map(f=><div key={f.month} className="col">
     <b>{money(f.total,home)}</b><i style={{height:`${Math.max(4,f.total/maxF*180)}px`}}/><span>{f.month}</span></div>)}</div>
   <h2>Renewal radar</h2>{intel.renewals.map(r=><p key={r.sub.id} className="find">
     {r.sub.tool}{r.sub.sample?' (SAMPLE)':''} — {relativeDays(r.days)} · {fmtDate(r.sub.renewal)} · {money(r.sub.amount,r.sub.currency)} {r.sub.cycle}
     {r.noticePassed?' · ⚠ notice window passed, auto-renew locked':''}</p>)}</section>)}
  {tab==='Data'&&<section className="card"><h2>Import / export</h2>
   <p className="dim">CSV columns: tool,vendor,category,owner,department,amount,currency,cycle,seats,renewal,notice_days,auto_renew,criticality.
   Quoted fields with commas are supported. Distinct from SeatWarden: this is portfolio intelligence (overlap, concentration, forecast), not seat-level waste.</p>
   <div className="row">
    <input ref={fileRef} type="file" accept=".csv" hidden onChange={async e=>{const f=e.target.files?.[0];if(!f)return;
      const rows=parseCsv(await f.text()); setSubs([...rows,...subs]);
      setMsg(`Imported ${rows.length} tools from CSV.`+(intel.sampleCount?' Samples are still in the totals — remove them below when ready.':''));}}/>
    <button onClick={()=>fileRef.current?.click()}>Import CSV</button>
    <button onClick={()=>download('spendscope-portfolio.csv',exportCsv(subs,home,rates))}>Export CSV (formula-safe)</button>
    <button onClick={()=>download('spendscope-backup.json',JSON.stringify({subs,home,rates,fxDate},null,2))}>JSON backup</button>
    <button onClick={()=>window.print()}>Print report</button>
    <button onClick={()=>{setSubs(makeSampleSubs());setMsg('Sample portfolio restored (labelled SAMPLE, dates relative to today).');}}>Restore samples</button>
    {intel.sampleCount>0&&<button onClick={()=>setSubs(subs.filter(s=>!s.sample))}>Remove samples only</button>}
    <button onClick={()=>setSubs([])}>Clear all</button></div>
   {empty&&<p className="dim">Portfolio is empty — import a CSV or restore samples to get started.</p>}
   <p className="dim">Honest limits: no vendor/bank connection in v1 — intelligence runs on data you enter/import. Overlap saving is a ceiling, not a guarantee. FX is ECB daily reference, not your card rate; sample/stale rates are labelled as such.</p>
  </section>}
  <footer>SpendScope v0.2.0 · local-first, no login · Backend: Python FastAPI + PostgreSQL in server/ · data stays on this device</footer>
 </div>;
}
