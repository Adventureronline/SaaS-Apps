import {useEffect,useMemo,useState} from 'react';
import {Dependency,Check,Incident,PRESETS,parseStatus,latest,impactedFeatures,uptimePct,mttrMin,incidentsCsv,sampleData,isDown,isDegraded} from './lib';
const KEY='outageledger-v1';
type Tab='front'|'wire'|'impact'|'ledger';
function load(){try{const r=localStorage.getItem(KEY);if(r)return JSON.parse(r)}catch{} return sampleData()}
export default function App(){
 const init=useMemo(load,[]);
 const [deps,setDeps]=useState<Dependency[]>(init.deps);
 const [history,setHistory]=useState<Record<string,Check[]>>(init.history);
 const [incidents,setIncidents]=useState<Incident[]>(init.incidents);
 const [tab,setTab]=useState<Tab>('front'); const [msg,setMsg]=useState('SAMPLE edition loaded — hit Check all live for real status-page wire copy.');
 const [form,setForm]=useState({name:'',statusUrl:'',features:'',owner:'Platform'});
 useEffect(()=>{localStorage.setItem(KEY,JSON.stringify({deps,history,incidents}))},[deps,history,incidents]);
 const impacted=impactedFeatures(deps,history);
 const down=deps.filter(d=>{const l=latest(history[d.id]||[]);return l&&isDown(l.indicator)});
 const degraded=deps.filter(d=>{const l=latest(history[d.id]||[]);return l&&isDegraded(l.indicator)});
 const open=incidents.filter(i=>!i.resolvedAt);
 async function checkOne(d:Dependency){
   const t0=performance.now();
   try{
     const ctl=new AbortController();const to=setTimeout(()=>ctl.abort(),8000);
     const r=await fetch(d.statusUrl,{signal:ctl.signal});clearTimeout(to);
     if(!r.ok)throw new Error('HTTP '+r.status);
     const j=await r.json();const p=parseStatus(j);
     const c:Check={at:Date.now(),indicator:p.indicator,description:p.description,latencyMs:Math.round(performance.now()-t0),error:''};
     setHistory(h=>({...h,[d.id]:[...(h[d.id]||[]),c].slice(-200)}));
     if(isDown(p.indicator))setIncidents(prev=>prev.some(i=>i.depId===d.id&&!i.resolvedAt)?prev:[{id:'i'+Date.now(),depId:d.id,title:d.name+': '+p.description,startedAt:Date.now(),resolvedAt:null,impact:p.indicator==='critical'?'critical':'major',note:'Auto-logged from live status check'},...prev]);
     return p.indicator;
   }catch(e:any){
     const c:Check={at:Date.now(),indicator:'unknown',description:'Check failed',latencyMs:null,error:String(e?.message||e)};
     setHistory(h=>({...h,[d.id]:[...(h[d.id]||[]),c].slice(-200)}));return 'unknown';
   }
 }
 async function checkAll(){setMsg('Checking live status pages…');const res=await Promise.all(deps.map(checkOne));setMsg('Live wire updated: '+res.filter(r=>r==='none').length+' operational, '+res.filter(r=>r==='major'||r==='critical').length+' down, '+res.filter(r=>r==='unknown').length+' unknown (check failed — never guessed).')}
 function addPreset(i:number){const p=PRESETS[i];if(deps.some(d=>d.statusUrl===p.statusUrl)){setMsg(p.name+' already on the wire.');return}setDeps([...deps,{...p,id:'d'+Date.now()}]);setMsg(p.name+' added.')}
 function addCustom(){if(!form.name||!/^https:\/\//.test(form.statusUrl)){setMsg('Name + https status.json URL required (Statuspage /api/v2/status.json).');return}
   setDeps([...deps,{id:'d'+Date.now(),name:form.name,provider:form.name,statusUrl:form.statusUrl,pageUrl:form.statusUrl.replace(/\/api\/v2\/status\.json$/,''),features:form.features.split(',').map(s=>s.trim()).filter(Boolean),owner:form.owner,criticality:'high'}]);setForm({name:'',statusUrl:'',features:'',owner:'Platform'});setMsg('Dependency added.')}
 function resolve(id:string){setIncidents(incidents.map(i=>i.id===id?{...i,resolvedAt:Date.now()}:i))}
 function download(name:string,text:string,type='text/csv'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click()}
 const badge=(ind?:string)=>ind==='none'?'● OPERATIONAL':ind==='major'||ind==='critical'?'● OUTAGE':ind==='minor'||ind==='maintenance'?'● DEGRADED':'● UNKNOWN';
 const cls=(ind?:string)=>ind==='none'?'ok':ind==='major'||ind==='critical'?'bad':ind==='minor'||ind==='maintenance'?'warn':'unk';
 return <div className="wrap">
  <header><div className="kicker">THE DEPENDENCY GAZETTE · EST. TODAY · PRICE: ONE OUTAGE</div>
   <h1>OUTAGE<span>LEDGER</span></h1>
   <p className="sub">Your product is only as up as the SaaS it stands on. Live status-page wire, incident log, and which of <em>your</em> features each outage takes down.</p>
   <nav>{(['front','wire','impact','ledger'] as Tab[]).map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t==='front'?'Front Page':t==='wire'?'The Wire':t==='impact'?'Impact Map':'Ledger'}</button>)}</nav>
  </header>
  <div className="ticker">{down.length?`BREAKING: ${down.map(d=>d.name).join(', ')} down — ${impacted.length} of your features affected`:degraded.length?`DEVELOPING: ${degraded.map(d=>d.name).join(', ')} degraded`:'ALL QUIET ON THE WIRE — no dependency outage in latest checks'} · {open.length} open incident(s) · MTTR {mttrMin(incidents)??'—'} min</div>
  <p className="msg">{msg}</p>
  {tab==='front'&&<main>
   <div className="stats">
    <div><b>{deps.length}</b><span>dependencies tracked</span></div>
    <div className={down.length?'red':''}><b>{down.length}</b><span>down now</span></div>
    <div><b>{degraded.length}</b><span>degraded</span></div>
    <div className={impacted.length?'red':''}><b>{impacted.length}</b><span>your features hit</span></div>
   </div>
   <button className="cta" onClick={checkAll}>Check all live</button>
   <h2>Impacted features</h2>
   {impacted.length?impacted.map((i,k)=><div className="row" key={k}><b>{i.feature}</b><span>via {i.dep}</span><em className={cls(i.indicator)}>{badge(i.indicator)}</em></div>):<p className="empty">No feature impact in latest checks. Quiet newsroom, good day.</p>}
   <h2>Open incidents</h2>
   {open.length?open.map(i=><div className="row" key={i.id}><b>{i.title}</b><span>since {new Date(i.startedAt).toLocaleString()}</span><button onClick={()=>resolve(i.id)}>Resolve</button></div>):<p className="empty">No open incidents.</p>}
  </main>}
  {tab==='wire'&&<main>
   <button className="cta" onClick={checkAll}>Check all live</button>
   <div className="presets">{PRESETS.map((p,i)=><button key={p.name} onClick={()=>addPreset(i)}>+ {p.name}</button>)}</div>
   {deps.map(d=>{const l=latest(history[d.id]||[]);const up=uptimePct(history[d.id]||[]);return <article className="card" key={d.id}>
     <div className="cardhead"><h3>{d.name}{d.sample?' ':''}{d.sample&&<small>SAMPLE</small>}</h3><em className={cls(l?.indicator)}>{badge(l?.indicator)}</em></div>
     <p>{l?l.description:'Not checked yet'}{l?.error?' — '+l.error:''}</p>
     <p className="meta">Owner {d.owner} · {d.criticality} · features: {d.features.join(', ')||'—'} · uptime (checks) {up??'—'}% · {l?new Date(l.at).toLocaleTimeString()+' · '+(l.latencyMs??'—')+'ms':''}</p>
     <div className="bars">{(history[d.id]||[]).slice(-24).map((c,k)=><i key={k} className={cls(c.indicator)} title={c.indicator}/>)}</div>
     <button onClick={()=>checkOne(d).then(r=>setMsg(d.name+': '+r))}>Check live</button>{' '}
     <a href={d.pageUrl} target="_blank" rel="noreferrer">Status page ↗</a>{' '}
     <button onClick={()=>setDeps(deps.filter(x=>x.id!==d.id))}>Remove</button>
   </article>})}
   <h2>Add dependency</h2>
   <div className="form">
    <input placeholder="Name" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/>
    <input placeholder="https://status.example.com/api/v2/status.json" value={form.statusUrl} onChange={e=>setForm({...form,statusUrl:e.target.value})}/>
    <input placeholder="Your features, comma separated" value={form.features} onChange={e=>setForm({...form,features:e.target.value})}/>
    <input placeholder="Owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/>
    <button className="cta" onClick={addCustom}>Add to wire</button>
   </div>
  </main>}
  {tab==='impact'&&<main>
   <h2>Dependency → your features</h2>
   {deps.map(d=>{const l=latest(history[d.id]||[]);return <div className="row" key={d.id}><b>{d.name}</b><span>{d.features.join(' · ')||'no features mapped'}</span><em className={cls(l?.indicator)}>{badge(l?.indicator)}</em></div>})}
   <p className="note">Map every dependency to the product features it powers. When the wire says major, this page is your customer-comms list — no guessing at 2am.</p>
  </main>}
  {tab==='ledger'&&<main>
   <h2>Incident log</h2>
   {incidents.map(i=><div className="row" key={i.id}><b>{i.title}</b><span>{i.impact} · {new Date(i.startedAt).toLocaleString()} → {i.resolvedAt?new Date(i.resolvedAt).toLocaleString():'open'} · {i.note}</span>{!i.resolvedAt&&<button onClick={()=>resolve(i.id)}>Resolve</button>}</div>)}
   <div className="actions">
    <button onClick={()=>download('outageledger-incidents.csv',incidentsCsv(deps,incidents))}>Export incidents CSV</button>
    <button onClick={()=>download('outageledger-backup.json',JSON.stringify({deps,history,incidents},null,2),'application/json')}>JSON backup</button>
    <button onClick={()=>{const s=sampleData();setDeps(s.deps);setHistory(s.history);setIncidents(s.incidents);setMsg('SAMPLE edition restored.')}}>Restore sample</button>
    <button onClick={()=>window.print()}>Print report</button>
   </div>
   <p className="note">Honest limits: status pages are vendor-reported and can lag reality; checks run while the app is open (no 24/7 background paging in v1); unknown means the check failed, never “probably fine”. Backend: Python FastAPI + PostgreSQL in server/.</p>
  </main>}
  <footer>OutageLedger v0.1.0 · local-first, no login · live Statuspage wire · data stays on this device</footer>
 </div>
}
