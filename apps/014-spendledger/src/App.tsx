import {useEffect,useMemo,useRef,useState} from 'react';
import {Sub,intelligence,parseCsv,exportCsv,sampleSubs,categories,uid,monthly} from './lib';
const load=(k:string,f:any)=>{try{return JSON.parse(localStorage.getItem(k)||'')||f}catch{return f}};
const money=(n:number,cur:string)=>new Intl.NumberFormat(undefined,{style:'currency',currency:cur,maximumFractionDigits:0}).format(n);
export default function App(){
 const [subs,setSubs]=useState<Sub[]>(()=>load('sl-subs',sampleSubs));
 const [tab,setTab]=useState('Terminal'); const [home,setHome]=useState(()=>load('sl-home','USD'));
 const [rates,setRates]=useState<Record<string,number>>(()=>load('sl-rates',{USD:1,EUR:0.92,GBP:0.79,INR:92.89}));
 const [fxDate,setFxDate]=useState(()=>load('sl-fxdate','')); const [msg,setMsg]=useState('');
 const [form,setForm]=useState({tool:'',vendor:'',category:'Chat',owner:'',amount:'',currency:'USD',cycle:'monthly',seats:'',renewal:'',noticeDays:'30'});
 const fileRef=useRef<HTMLInputElement>(null);
 useEffect(()=>{localStorage.setItem('sl-subs',JSON.stringify(subs))},[subs]);
 useEffect(()=>{localStorage.setItem('sl-home',JSON.stringify(home))},[home]);
 const intel=useMemo(()=>intelligence(subs,home,rates),[subs,home,rates]);
 const maxF=Math.max(...intel.forecast.map(f=>f.total),1);
 async function fetchFx(){ setMsg('Fetching live FX (Frankfurter / ECB)…');
   try{ const r=await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,INR,JPY,AUD,CAD');
     const j=await r.json(); const nr={USD:1,...j.rates}; setRates(nr); setFxDate(j.date);
     localStorage.setItem('sl-rates',JSON.stringify(nr)); localStorage.setItem('sl-fxdate',JSON.stringify(j.date));
     setMsg(`Live FX updated — ECB reference date ${j.date}. 1 USD = ${nr.INR} INR.`); }
   catch{ setMsg('FX fetch failed (offline?) — using cached rates'+(fxDate?` from ${fxDate}`:'')+', labelled stale.'); } }
 function add(){ if(!form.tool||!form.amount)return;
   setSubs([{id:uid(),tool:form.tool,vendor:form.vendor||form.tool,category:form.category,owner:form.owner,department:'',
     amount:+form.amount,currency:form.currency,cycle:form.cycle as Sub['cycle'],seats:+form.seats||0,
     renewal:form.renewal||new Date().toISOString().slice(0,10),noticeDays:+form.noticeDays||30,contractEnd:'',
     autoRenew:true,criticality:'important'},...subs]); setForm({...form,tool:'',vendor:'',amount:''}); }
 function download(name:string,text:string){const a=document.createElement('a');
   a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download=name;a.click();}
 return <div className="wrap">
  <header><div className="logo">▦</div><div><h1>SPENDLEDGER</h1>
   <p>Every SaaS tool you pay for — overlap, renewals, who owns it, where spend goes.</p></div>
   <nav>{['Terminal','Portfolio','Forecast','Data'].map(t=>
     <button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  <div className="ticker"><span>● LIVE TERMINAL</span><span>{subs.length} tools tracked</span>
   <span>{intel.overlaps.length} overlap categories</span><span>top vendor {intel.concentration.topVendor} {Math.round(intel.concentration.topShare*100)}%</span>
   <span>HHI {intel.concentration.hhi}</span><span>FX {fxDate?`ECB ${fxDate}`:'cached/sample rates'}</span></div>
  {msg&&<div className="msg">{msg}</div>}
  {tab==='Terminal'&&<>
   <section className="grid4">
    <div className="card big"><b>{money(intel.monthlyHome,home)}</b><span>monthly run-rate ({home})</span></div>
    <div className="card big"><b>{money(intel.annualHome,home)}</b><span>annualized spend</span></div>
    <div className="card big warn"><b>{money(intel.overlaps.reduce((a,o)=>a+o.saveIfOne,0),home)}/mo</b><span>overlap consolidation ceiling</span></div>
    <div className="card big"><b>{intel.renewals.filter(r=>r.days>=0&&r.days<=30).length}</b><span>renewals in next 30 days</span></div>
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
   <section className="card"><h2>Home currency & live FX</h2>
    <div className="row">{['USD','INR','EUR','GBP'].map(c=>
      <button key={c} className={home===c?'on':''} onClick={()=>setHome(c)}>{c}</button>)}
     <button onClick={fetchFx}>Fetch live FX</button>
     <span className="dim">Frankfurter (ECB daily reference). Unknown currencies are excluded from totals, never guessed.</span></div>
   </section></>}
  {tab==='Portfolio'&&<>
   <section className="card"><h2>Register a SaaS tool</h2><div className="form">
    <input placeholder="tool e.g. Slack" value={form.tool} onChange={e=>setForm({...form,tool:e.target.value})}/>
    <input placeholder="vendor" value={form.vendor} onChange={e=>setForm({...form,vendor:e.target.value})}/>
    <select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{categories.map(c=><option key={c}>{c}</option>)}</select>
    <input placeholder="owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/>
    <input placeholder="amount" type="number" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/>
    <select value={form.currency} onChange={e=>setForm({...form,currency:e.target.value})}>{['USD','INR','EUR','GBP'].map(c=><option key={c}>{c}</option>)}</select>
    <select value={form.cycle} onChange={e=>setForm({...form,cycle:e.target.value})}>{['monthly','quarterly','annual'].map(c=><option key={c}>{c}</option>)}</select>
    <input placeholder="seats" type="number" value={form.seats} onChange={e=>setForm({...form,seats:e.target.value})}/>
    <label>Renewal <input type="date" value={form.renewal} onChange={e=>setForm({...form,renewal:e.target.value})}/></label>
    <label>Notice days <input type="number" value={form.noticeDays} onChange={e=>setForm({...form,noticeDays:e.target.value})}/></label>
    <button className="primary" onClick={add}>Add tool</button></div></section>
   <section className="grid3">{subs.map(s=>{const r=intel.renewals.find(x=>x.sub.id===s.id);
     return <div key={s.id} className="card tool"><div className="row spread"><b>{s.tool}</b>
       {s.sample&&<span className="tag">SAMPLE</span>}{r?.noticePassed&&<span className="tag red">NOTICE PASSED</span>}</div>
      <p>{s.vendor} · {s.category} · {s.department||'—'}</p>
      <p className="amt">{money(monthly(s),s.currency)}/mo <small>({s.amount} {s.currency} {s.cycle}{s.seats?`, ${s.seats} seats`:''})</small></p>
      <p>Owner {s.owner||<b className="red">none</b>} · renews {s.renewal} ({r?`${r.days}d`:'?'}) · notice {s.noticeDays}d{s.autoRenew?' · auto-renew':''}</p>
      <button onClick={()=>setSubs(subs.filter(x=>x.id!==s.id))}>Remove</button></div>;})}</section></>}
  {tab==='Forecast'&&<section className="card"><h2>12-month cash forecast ({home})</h2>
   <p className="dim">Monthly tools every month; annual/quarterly contracts land as lumps in their renewal month. This is contract math on your data, not a prediction of price rises.</p>
   <div className="chart">{intel.forecast.map(f=><div key={f.month} className="col">
     <b>{money(f.total,home)}</b><i style={{height:`${Math.max(4,f.total/maxF*180)}px`}}/><span>{f.month}</span></div>)}</div>
   <h2>Renewal radar</h2>{intel.renewals.map(r=><p key={r.sub.id} className="find">
     {r.sub.tool} — {r.days<0?`${-r.days}d ago`:r.days===0?'today':`in ${r.days}d`} · {money(r.sub.amount,r.sub.currency)} {r.sub.cycle}
     {r.noticePassed?' · ⚠ notice window passed, auto-renew locked':''}</p>)}</section>}
  {tab==='Data'&&<section className="card"><h2>Import / export</h2>
   <p className="dim">CSV columns: tool,vendor,category,owner,department,amount,currency,cycle,seats,renewal,notice_days,auto_renew,criticality.
   Distinct from SeatWarden: this is portfolio intelligence (overlap, concentration, forecast), not seat-level waste.</p>
   <div className="row">
    <input ref={fileRef} type="file" accept=".csv" hidden onChange={async e=>{const f=e.target.files?.[0];if(!f)return;
      const rows=parseCsv(await f.text()); setSubs([...rows,...subs]); setMsg(`Imported ${rows.length} tools from CSV.`);}}/>
    <button onClick={()=>fileRef.current?.click()}>Import CSV</button>
    <button onClick={()=>download('spendledger-portfolio.csv',exportCsv(subs,home,rates))}>Export CSV (formula-safe)</button>
    <button onClick={()=>download('spendledger-backup.json',JSON.stringify({subs,home,rates},null,2))}>JSON backup</button>
    <button onClick={()=>window.print()}>Print report</button>
    <button onClick={()=>{setSubs(sampleSubs);setMsg('Sample portfolio restored (labelled SAMPLE).');}}>Restore samples</button>
    <button onClick={()=>setSubs([])}>Clear all</button></div>
   <p className="dim">Honest limits: no vendor/bank connection in v1 — intelligence runs on data you enter/import. Overlap saving is a ceiling if you consolidate to the priciest tool, not a guarantee. FX is ECB daily reference, not your card rate.</p>
  </section>}
  <footer>SpendLedger v0.1.0 · local-first, no login · Backend: Python FastAPI + PostgreSQL in server/ · data stays on this device</footer>
 </div>;
}
