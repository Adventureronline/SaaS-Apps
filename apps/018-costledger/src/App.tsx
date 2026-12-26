
import {useMemo,useRef,useState} from 'react';
import {Row,sample,analyze,parseCSV,toCSV,uid} from './lib';
const load=(k:string,f:any)=>{try{return JSON.parse(localStorage.getItem(k)||'')||f}catch{return f}};
const money=(n:number,c:string)=>new Intl.NumberFormat(undefined,{style:'currency',currency:c,maximumFractionDigits:0}).format(n);
export default function App(){
 const [rows,setRows]=useState<Row[]>(()=>load('cl-rows',sample));
 const [home,setHome]=useState(()=>load('cl-home','USD'));
 const [rates,setRates]=useState<any>(()=>load('cl-rates',{USD:1,EUR:0.935,GBP:0.783,INR:92.89}));
 const [fxDate,setFxDate]=useState(()=>load('cl-fxdate','sample rates'));
 const [tab,setTab]=useState('Sky');const [msg,setMsg]=useState('');const file=useRef<HTMLInputElement>(null);
 const save=(r:Row[])=>{setRows(r);localStorage.setItem('cl-rows',JSON.stringify(r))};
 const a=useMemo(()=>analyze(rows,home,rates),[rows,home,rates]);
 const fx=async()=>{try{const r=await fetch('https://api.frankfurter.dev/v1/latest?base=USD');const d=await r.json();const nr={USD:1,...d.rates};setRates(nr);setFxDate(d.date);localStorage.setItem('cl-rates',JSON.stringify(nr));localStorage.setItem('cl-fxdate',JSON.stringify(d.date));setMsg('Live FX updated, ECB date '+d.date)}catch{setMsg('FX fetch failed — cached rates kept, labelled '+fxDate)}};
 const imp=(f:File)=>f.text().then(t=>{const r=parseCSV(t);if(!r.length){setMsg('No bill rows parsed — need header date,provider,service,resource,cost,currency,team,product,env');return}save([...rows.filter(x=>!x.sample),...r]);setMsg(`Imported ${r.length} bill rows`)});
 const dl=(name:string,text:string)=>{const u=URL.createObjectURL(new Blob([text]));const l=document.createElement('a');l.href=u;l.download=name;l.click()};
 const Bars=({title,data}:{title:string,data:any[]})=><section className="card"><h2>{title}</h2>{data.map(d=><div key={d.name} className="bar"><span>{d.name}</span><div><i style={{width:d.pct+'%'}}/></div><b>{money(d.amount,home)} · {d.pct.toFixed(0)}%</b></div>)}</section>;
 return <div className="wrap"><header><div className="logo">☁</div><div><h1>COSTLEDGER</h1><p>Cloud bill → who owns every rupee/dollar. Untagged and idle waste, priced.</p></div>
 <nav>{['Sky','Allocation','Forecast','Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
 <div className="ticker">☁ {a.latest||'no month'} · {rows.length} bill rows · FX {fxDate}{a.excluded?` · ${a.excluded} rows excluded (unknown currency)`:''}</div>
 {msg&&<div className="msg">{msg}</div>}
 {tab==='Sky'&&<><div className="grid4">
  <div className="stat"><b>{money(a.total,home)}</b><span>latest month cloud bill</span></div>
  <div className="stat warn"><b>{money(a.untagged,home)}</b><span>untagged — no owner</span></div>
  <div className="stat warn"><b>{money(a.idleCost,home)}</b><span>idle &lt;10% utilisation</span></div>
  <div className="stat"><b>{a.growth>=0?'+':''}{a.growth.toFixed(1)}%</b><span>month growth</span></div></div>
  <section className="card"><h2>Findings — fix in this order</h2>{a.findings.length?a.findings.map((f,i)=><p key={i} className={'find '+f.sev}><b>{f.sev}</b> {f.text}</p>):<p>No waste findings. Every row tagged and used.</p>}</section>
  <div className="grid2"><Bars title="By provider" data={a.byProvider}/><Bars title="By environment" data={a.byEnv}/></div></>}
 {tab==='Allocation'&&<div className="grid2"><Bars title="By team" data={a.byTeam}/><Bars title="By product" data={a.byProduct}/></div>}
 {tab==='Forecast'&&<section className="card"><h2>History & 6-month forecast</h2><p className="dim">Forecast = latest month × capped growth ({a.growth.toFixed(1)}%/mo, capped ±). Contract math, not a promise.</p>
  {[...a.monthly,...a.forecast].map(m=><div key={m.month} className="bar"><span>{m.month}</span><div><i style={{width:Math.min(100,m.total/(a.total*1.6||1)*100)+'%'}}/></div><b>{money(m.total,home)}</b></div>)}</section>}
 {tab==='Data'&&<section className="card"><h2>Import cloud bill CSV</h2><p className="dim">Columns: date,provider,service,resource,cost,currency,team,product,env,utilization,tags. Tags like team=core;env=prod also parsed. SAMPLE rows labelled, replaced on first import.</p>
  <input ref={file} type="file" accept=".csv" hidden onChange={e=>e.target.files&&imp(e.target.files[0])}/>
  <button className="primary" onClick={()=>file.current?.click()}>Import bill CSV</button>{' '}
  <button onClick={()=>dl('costledger.csv',toCSV(rows))}>Export CSV</button>{' '}
  <button onClick={()=>dl('costledger-backup.json',JSON.stringify(rows))}>JSON backup</button>{' '}
  <button onClick={()=>window.print()}>Print report</button>
  <h3>Home currency & live FX</h3>{['USD','INR','EUR','GBP'].map(c=><button key={c} className={home===c?'on':''} onClick={()=>{setHome(c);localStorage.setItem('cl-home',JSON.stringify(c))}}>{c}</button>)}
  {' '}<button onClick={fx}>Fetch live FX</button><p className="dim">Frankfurter/ECB reference, date {fxDate}. Unknown currencies excluded, never guessed.</p>
  <h3>Rows</h3>{rows.map(r=><p key={r.id} className="row">{r.date} · {r.provider} {r.service} {r.resource} · {r.amount} {r.currency} · {r.team||'untagged'}/{r.product||'-'}/{r.env||'-'}{r.sample?' · SAMPLE':''} <button onClick={()=>save(rows.filter(x=>x.id!==r.id))}>Remove</button></p>)}
 </section>}
 <footer>CostLedger v0.1.0 · local-first, no cloud account connection v1 — bill import only · Backend: Python FastAPI + PostgreSQL in server/</footer></div>}
