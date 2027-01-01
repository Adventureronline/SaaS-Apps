import {useEffect,useMemo,useState} from 'react'
import {PRICES,sample,summarize,parseImport,switchSaving,estimate,money,toCSV,safeUrl,migratePrices,type Price,type Usage} from './lib'
const load=<T,>(k:string,f:()=>T):T=>{try{const v=localStorage.getItem(k);return v?JSON.parse(v):f()}catch{return f()}}
export default function App(){
 const [rows,setRows]=useState<Usage[]>(()=>load('modelmeter.rows',sample))
 const [prices,setPrices]=useState<Price[]>(()=>migratePrices(load('modelmeter.prices',()=>PRICES)))
 const [budget,setBudget]=useState<number>(()=>load('modelmeter.budget',()=>100))
 const [tab,setTab]=useState('Meter');const [paste,setPaste]=useState('');const [msg,setMsg]=useState('')
 const [from,setFrom]=useState('claude-sonnet-5.6');const [to,setTo]=useState('claude-haiku-5.5')
 const [est,setEst]=useState({calls:1000,inPer:2000,outPer:500,model:'gemini-3.5-flash-lite',cachedPct:0})
 useEffect(()=>{localStorage.setItem('modelmeter.rows',JSON.stringify(rows))},[rows])
 useEffect(()=>{localStorage.setItem('modelmeter.prices',JSON.stringify(prices))},[prices])
 useEffect(()=>{localStorage.setItem('modelmeter.budget',JSON.stringify(budget))},[budget])
 const s=useMemo(()=>summarize(rows,prices),[rows,prices]);const sw=switchSaving(rows,prices,from,to);const e=estimate(est.calls,est.inPer,est.outPer,est.model,prices,est.cachedPct)
 const pct=budget>0?Math.min(100,100*s.projected/budget):0;const stale=prices.filter(p=>(Date.now()-Date.parse(p.asOf))/864e5>60)
 const imp=()=>{const r=parseImport(paste);if(r.rows.length){setRows(x=>[...x.filter(y=>!y.sample),...r.rows]);setMsg(`Imported ${r.rows.length} rows. ${r.errors.join(' ')}`)}else setMsg(r.errors.join(' ')||'Nothing imported')}
 const dl=(name:string,text:string,type='text/csv')=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click()}
 const bar=(label:string,v:number,max:number)=> <div className="bar" key={label}><span>{label}</span><i style={{width:`${max?Math.max(2,100*v/max):0}%`}}/><b>{money(v)}</b></div>
 return <main>
  <header><div className="gauge" aria-hidden>◐</div><div><h1>MODELMETER</h1><p>Your AI bill — which model, which feature, is eating it?</p></div>
  <nav>{['Meter','Import','Switch','Estimate','Prices'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  {msg&&<p className="msg" role="status">{msg}</p>}
  {tab==='Meter'&&<><section className="cards">
   <article><strong>{money(s.total)}</strong><span>known cost · {s.days} day span</span></article>
   <article><strong>{money(s.projected)}</strong><span>projected month at {money(s.daily)}/day</span></article>
   <article><strong>{s.calls.toLocaleString()}</strong><span>calls · {(s.tokens/1e6).toFixed(1)}M tokens</span></article>
   <article className={s.unknown.length?'warn':''}><strong>{s.unknown.length}</strong><span>unknown-model rows (never priced by guess)</span></article></section>
   <section className="panel"><h2>Budget burn</h2><label>Monthly budget $ <input type="number" min="0" value={budget} onChange={e=>setBudget(Number(e.target.value))}/></label>
   <div className="burn"><i style={{width:pct+'%'}} className={s.projected>budget?'over':''}/></div>
   <p>{budget>0?`Projected ${money(s.projected)} of ${money(budget)} (${(100*s.projected/budget).toFixed(0)}%)${s.projected>budget?' — over budget at this pace':''}`:'Set a budget above $0.'}</p>
   {stale.length>0&&<p className="warnText">⚠ {stale.length} price(s) older than 60 days — check Prices before trusting totals.</p>}</section>
   <div className="grid"><section className="panel"><h2>By model</h2>{s.byModel.map(x=>bar(x.key,x.cost,s.byModel[0]?.cost||0))||'No priced rows'}</section>
   <section className="panel"><h2>By feature</h2>{s.byFeature.map(x=>bar(x.key,x.cost,s.byFeature[0]?.cost||0))}</section>
   <section className="panel"><h2>By day</h2>{s.byDay.map(x=>bar(x.key,x.cost,Math.max(...s.byDay.map(y=>y.cost),0)))}</section></div>
   {s.unknown.length>0&&<section className="panel"><h2>Unknown models — add a price, cost stays unknown until you do</h2>{[...new Set(s.unknown.map(r=>r.model))].map(m=><p key={m}>{m}</p>)}</section>}
  </>}
  {tab==='Import'&&<section className="panel"><h2>Import usage — CSV or JSON, zero LLM calls</h2>
   <p>Columns: <code>date,model,feature,calls,input_tokens,cached_tokens,output_tokens</code> (aliases prompt_tokens/completion_tokens/requests accepted). Bad rows are skipped and counted, never guessed. Sample rows are replaced on first real import.</p>
   <textarea rows={9} value={paste} onChange={e=>setPaste(e.target.value)} placeholder={'date,model,feature,calls,input_tokens,cached_tokens,output_tokens\n2026-12-31,gemini-3.5-flash-lite,chat,120,240000,0,60000'}/>
   <div className="row"><button className="primary" onClick={imp}>Import</button>
   <input type="file" accept=".csv,.json,.txt" onChange={async e=>{const f=e.target.files?.[0];if(f)setPaste(await f.text())}}/>
   <button onClick={()=>dl('modelmeter-usage.csv',toCSV(rows,prices))}>Export audit CSV</button>
   <button onClick={()=>dl('modelmeter-backup.json',JSON.stringify({rows,prices,budget},null,2),'application/json')}>JSON backup</button>
   <button onClick={()=>{setRows(sample());setMsg('Sample restored (labelled SAMPLE)')}}>Reset sample</button>
   <button onClick={()=>{if(confirm('Delete all usage rows?'))setRows([])}}>Clear rows</button></div>
   <p>{rows.length} rows stored locally. No provider key, no billing API, nothing leaves the device.</p></section>}
  {tab==='Switch'&&<section className="panel"><h2>What if we switched model?</h2><p>Same real token counts from your import, repriced. Quality is not measured — cheaper is not automatically equal.</p>
   <div className="row"><label>From <select value={from} onChange={e=>setFrom(e.target.value)}>{prices.map(p=><option key={p.model}>{p.model}</option>)}</select></label>
   <label>To <select value={to} onChange={e=>setTo(e.target.value)}>{prices.map(p=><option key={p.model}>{p.model}</option>)}</select></label></div>
   {sw?<p className="big">{sw.rows} row(s): {money(sw.current)} → {money(sw.switched)} · {sw.saving>=0?`saves ${money(sw.saving)} (${sw.pct.toFixed(1)}%)`:`costs ${money(-sw.saving)} more`}</p>:<p>Unknown target price.</p>}</section>}
  {tab==='Estimate'&&<section className="panel"><h2>Pre-run estimator — before you spend quota</h2>
   <div className="form">{(['calls','inPer','outPer','cachedPct'] as const).map(k=><label key={k}>{k==='inPer'?'Input tokens / call':k==='outPer'?'Output tokens / call':k==='cachedPct'?'Cached % of input':'Calls'}<input type="number" min="0" value={est[k]} onChange={e=>setEst({...est,[k]:Number(e.target.value)})}/></label>)}
   <label>Model<select value={est.model} onChange={e=>setEst({...est,model:e.target.value})}>{prices.map(p=><option key={p.model}>{p.model}</option>)}</select></label></div>
   {e?<p className="big">{e.calls.toLocaleString()} calls ≈ {(e.inputTokens/1e6).toFixed(2)}M in + {(e.outputTokens/1e6).toFixed(2)}M out ≈ <b>{money(e.cost)}</b></p>:<p>Check numbers/model.</p>}
   <p>Estimate only — actual tokens depend on your prompts. Set a hard cap in your provider console too.</p></section>}
  {tab==='Prices'&&<section className="panel"><h2>Prices — dated, editable, $ per 1M tokens</h2><p>Stale prices are flagged, never shown as current. Edit a rate and its date when your provider changes it.</p>
   <div className="table">{prices.map((p,i)=><div className="prow" key={p.model}><div><b>{p.model}</b><small>{p.provider} · as of {p.asOf}{(Date.now()-Date.parse(p.asOf))/864e5>60?' · ⚠ stale':''} · <a href={safeUrl(p.source)} target="_blank" rel="noreferrer">source</a>{p.note?` · ${p.note}`:''}</small></div>
   {(['input','cached','output'] as const).map(k=><label key={k}>{k}<input type="number" step="0.001" min="0" value={p[k]??''} onChange={e=>setPrices(prices.map((x,j)=>j===i?{...x,[k]:Number(e.target.value),asOf:new Date().toISOString().slice(0,10)}:x))}/></label>)}</div>)}</div>
   <AddPrice onAdd={p=>setPrices([...prices,p])}/><button onClick={()=>setPrices(PRICES)}>Restore shipped prices</button></section>}
  <footer>ModelMeter v0.1.1 · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
 </main>
}
function AddPrice({onAdd}:{onAdd:(p:Price)=>void}){const [m,setM]=useState('');const [i,setI]=useState(0);const [o,setO]=useState(0);return <div className="row"><input placeholder="new-model-id" value={m} onChange={e=>setM(e.target.value)}/><input type="number" placeholder="input $" value={i||''} onChange={e=>setI(Number(e.target.value))}/><input type="number" placeholder="output $" value={o||''} onChange={e=>setO(Number(e.target.value))}/><button disabled={!m.trim()} onClick={()=>{onAdd({model:m.trim(),provider:'Custom',input:i,output:o,asOf:new Date().toISOString().slice(0,10),source:'#'});setM('')}}>Add price</button></div>}
