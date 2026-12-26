import {useEffect,useMemo,useState} from 'react';
import {Dependency,Check,Incident,PRESETS,latest,impactedFeatures,uptimePct,mttrMin,incidentsCsv,sampleData,blankData,isDown,isDegraded,fetchStatus,validateCustomDependency,addIncidentDeduped,dedupeIncidents,severity} from './lib';
const KEY='outagewire-v1';
const OLD_KEY='outageledger-v1'; // pre-rename storage, migrated once
type Tab='front'|'wire'|'impact'|'incidents';
interface State{deps:Dependency[];history:Record<string,Check[]>;incidents:Incident[];onboarded?:boolean}
function load():State{
 try{
   const r=localStorage.getItem(KEY);
   if(r){const s=JSON.parse(r);return{...s,incidents:dedupeIncidents(s.incidents||[])}}
   const old=localStorage.getItem(OLD_KEY);
   if(old){const s=JSON.parse(old);const migrated:State={...s,incidents:dedupeIncidents(s.incidents||[]),onboarded:true};
     localStorage.setItem(KEY,JSON.stringify(migrated));localStorage.removeItem(OLD_KEY);return migrated}
 }catch{}
 return{...sampleData(),onboarded:false};
}
const badge=(ind?:string)=>ind==='none'?'● OPERATIONAL':ind==='major'||ind==='critical'?'● OUTAGE':ind==='minor'||ind==='maintenance'?'● DEGRADED':'● UNKNOWN';
const cls=(ind?:string)=>ind==='none'?'ok':ind==='major'||ind==='critical'?'bad':ind==='minor'||ind==='maintenance'?'warn':'unk';
const ago=(at:number)=>{const m=Math.max(0,Math.round((Date.now()-at)/60000));return m<1?'just now':m<60?m+'m ago':m<1440?Math.round(m/60)+'h ago':Math.round(m/1440)+'d ago'};
export default function App(){
 const init=useMemo(load,[]);
 const [deps,setDeps]=useState<Dependency[]>(init.deps);
 const [history,setHistory]=useState<Record<string,Check[]>>(init.history);
 const [incidents,setIncidents]=useState<Incident[]>(init.incidents);
 const [onboarded,setOnboarded]=useState(!!init.onboarded);
 const [tab,setTab]=useState<Tab>('front');
 const [checking,setChecking]=useState<Set<string>>(new Set());
 const [query,setQuery]=useState('');
 const [msg,setMsg]=useState(init.onboarded?'Wire loaded from this device. Hit Check all live for fresh status-page copy.':'SAMPLE edition loaded — every timestamp is relative to now. Hit Check all live for the real wire, or start blank below.');
 const [form,setForm]=useState({name:'',statusUrl:'',features:'',owner:'Platform',criticality:'high' as Dependency['criticality']});
 const [formErr,setFormErr]=useState('');
 useEffect(()=>{try{localStorage.setItem(KEY,JSON.stringify({deps,history,incidents,onboarded}))}catch{}},[deps,history,incidents,onboarded]);
 const impacted=impactedFeatures(deps,history);
 const down=deps.filter(d=>{const l=latest(history[d.id]||[]);return l&&isDown(l.indicator)});
 const degraded=deps.filter(d=>{const l=latest(history[d.id]||[]);return l&&isDegraded(l.indicator)});
 const unknown=deps.filter(d=>{const l=latest(history[d.id]||[]);return !l||l.indicator==='unknown'});
 const open=incidents.filter(i=>!i.resolvedAt);
 const isSample=deps.some(d=>d.sample);
 async function checkOne(d:Dependency){
   setChecking(s=>new Set(s).add(d.id));
   try{
     const p=await fetchStatus(d.statusUrl,8000);
     const c:Check={at:Date.now(),indicator:p.indicator,description:p.description,latencyMs:p.latencyMs,error:''};
     setHistory(h=>({...h,[d.id]:[...(h[d.id]||[]),c].slice(-200)}));
     if(isDown(p.indicator)){
       const cand:Incident={id:'i'+Date.now()+'-'+d.id,depId:d.id,title:d.name+': '+p.description,startedAt:Date.now(),resolvedAt:null,impact:p.indicator==='critical'?'critical':'major',note:'Auto-logged from live status check'};
       setIncidents(prev=>addIncidentDeduped(prev,cand).incidents);
     }
     return p.indicator;
   }catch(e:any){
     const c:Check={at:Date.now(),indicator:'unknown',description:'Check failed',latencyMs:null,error:String(e?.message||e)};
     setHistory(h=>({...h,[d.id]:[...(h[d.id]||[]),c].slice(-200)}));return 'unknown' as const;
   }finally{setChecking(s=>{const n=new Set(s);n.delete(d.id);return n})}
 }
 async function checkAll(){
   if(!deps.length){setMsg('Nothing on the wire yet — add a preset or a custom dependency first.');setTab('wire');return}
   setMsg('Checking '+deps.length+' live status pages…');
   const res=await Promise.all(deps.map(checkOne));
   setOnboarded(true);
   setMsg('Live wire updated: '+res.filter(r=>r==='none').length+' operational, '+res.filter(r=>r==='minor'||r==='maintenance').length+' degraded, '+res.filter(r=>r==='major'||r==='critical').length+' down, '+res.filter(r=>r==='unknown').length+' unknown (check failed — never guessed).');
 }
 function addPreset(i:number){const p=PRESETS[i];if(deps.some(d=>d.statusUrl===p.statusUrl)){setMsg(p.name+' already on the wire.');return}setDeps([...deps,{...p,id:'d'+Date.now()}]);setMsg(p.name+' added — check it live to get its first reading.')}
 function addCustom(){
   const v=validateCustomDependency(form,deps);
   if(!v.ok){setFormErr(v.error);return}
   setFormErr('');setDeps([...deps,{...v.dep,id:'d'+Date.now()}]);
   setForm({name:'',statusUrl:'',features:'',owner:'Platform',criticality:'high'});
   setMsg(v.dep.name+' added to the wire — check it live to verify the feed parses.');
 }
 function startBlank(){const b=blankData();setDeps(b.deps);setHistory(b.history);setIncidents(b.incidents);setOnboarded(true);setTab('wire');setMsg('Blank wire. Add the SaaS your product actually stands on — presets below, or any Statuspage feed.')}
 function restoreSample(){const s=sampleData();setDeps(s.deps);setHistory(s.history);setIncidents(s.incidents);setMsg('SAMPLE edition restored (relative times, labelled SAMPLE).')}
 function resolve(id:string){setIncidents(incidents.map(i=>i.id===id?{...i,resolvedAt:Date.now()}:i))}
 function download(name:string,text:string,type='text/csv'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
 const visibleDeps=deps.filter(d=>!query||(d.name+' '+d.owner+' '+d.features.join(' ')).toLowerCase().includes(query.toLowerCase()))
   .sort((a,b)=>severity(latest(history[b.id]||[])?.indicator??'unknown')-severity(latest(history[a.id]||[])?.indicator??'unknown')||a.name.localeCompare(b.name));
 return <div className="wrap">
  <header><div className="kicker">THE DEPENDENCY GAZETTE · EST. TODAY · PRICE: ONE OUTAGE</div>
   <h1>OUTAGE<span>WIRE</span></h1>
   <p className="sub">Your product is only as up as the SaaS it stands on. Live status-page wire, incident log, and which of <em>your</em> features each outage takes down.</p>
   <nav>{(['front','wire','impact','incidents'] as Tab[]).map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t==='front'?'Front Page':t==='wire'?'The Wire':t==='impact'?'Impact Map':'Incidents'}{t==='incidents'&&open.length?' ('+open.length+' open)':''}</button>)}</nav>
  </header>
  <div className={'ticker'+(down.length?'':' calm')}>{down.length?`BREAKING: ${down.map(d=>d.name).join(', ')} down — ${impacted.length} of your features affected`:degraded.length?`DEVELOPING: ${degraded.map(d=>d.name).join(', ')} degraded`:deps.length?'ALL QUIET ON THE WIRE — no dependency outage in latest checks':'THE WIRE IS EMPTY — add your first dependency'} · {open.length} open incident(s) · MTTR {mttrMin(incidents)??'—'} min{isSample?' · SAMPLE EDITION':''}</div>
  <p className="msg" role="status">{msg}</p>
  {!onboarded&&<section className="onboard" aria-label="Getting started">
    <h2>Start here — three steps</h2>
    <ol>
      <li><b>Check live.</b> Press <button className="inline" onClick={checkAll} disabled={checking.size>0}>Check all live</button> — OutageWire reads each vendor's real Statuspage feed from this device. A failed check reads <em>unknown</em>, never “probably fine”.</li>
      <li><b>Map your features.</b> Every dependency lists the product features it powers, so an outage instantly becomes your customer-comms list (Impact Map tab).</li>
      <li><b>Make it yours.</b> Keep exploring the SAMPLE edition, or <button className="inline" onClick={startBlank}>start blank</button> and add only the SaaS you actually depend on.</li>
    </ol>
    <button onClick={()=>setOnboarded(true)}>Got it — hide this</button>
  </section>}
  {tab==='front'&&<main>
   <div className="stats">
    <div><b>{deps.length}</b><span>dependencies tracked</span></div>
    <div className={down.length?'red':''}><b>{down.length}</b><span>down now</span></div>
    <div className={degraded.length?'amber':''}><b>{degraded.length}</b><span>degraded</span></div>
    <div className={impacted.length?'red':''}><b>{impacted.length}</b><span>your features hit</span></div>
   </div>
   <button className="cta" onClick={checkAll} disabled={checking.size>0}>{checking.size?'Checking '+checking.size+'…':'Check all live'}</button>
   {unknown.length>0&&deps.length>0&&<p className="note">{unknown.length} dependenc{unknown.length===1?'y has':'ies have'} no confirmed reading yet (unknown ≠ operational).</p>}
   <h2>Impacted features</h2>
   {impacted.length?impacted.map((i,k)=><div className="row" key={k}><b>{i.feature}</b><span>via {i.dep}</span><em className={cls(i.indicator)}>{badge(i.indicator)}</em></div>):<p className="empty">{deps.length?'No feature impact in latest checks. Quiet newsroom, good day.':'No dependencies yet — add some on The Wire tab.'}</p>}
   <h2>Open incidents</h2>
   {open.length?open.map(i=><div className="row" key={i.id}><b>{i.title}</b><span>since {new Date(i.startedAt).toLocaleString()} ({ago(i.startedAt)})</span><button onClick={()=>resolve(i.id)}>Resolve</button></div>):<p className="empty">No open incidents.</p>}
  </main>}
  {tab==='wire'&&<main>
   <div className="toolbar">
     <button className="cta" onClick={checkAll} disabled={checking.size>0}>{checking.size?'Checking…':'Check all live'}</button>
     <input className="search" placeholder="Filter by name, owner, feature…" value={query} onChange={e=>setQuery(e.target.value)} aria-label="Filter dependencies"/>
   </div>
   <div className="presets">{PRESETS.map((p,i)=><button key={p.name} onClick={()=>addPreset(i)} disabled={deps.some(d=>d.statusUrl===p.statusUrl)}>+ {p.name}</button>)}</div>
   {!deps.length&&<p className="empty">Blank wire. Add a preset above, or a custom Statuspage dependency below. Then check live — the first reading proves the feed works.</p>}
   {deps.length>0&&!visibleDeps.length&&<p className="empty">No dependency matches “{query}”.</p>}
   {visibleDeps.map(d=>{const l=latest(history[d.id]||[]);const up=uptimePct(history[d.id]||[]);return <article className={'card '+cls(l?.indicator)} key={d.id}>
     <div className="cardhead"><h3>{d.name}{d.sample&&<> <small>SAMPLE</small></>}</h3><em className={cls(l?.indicator)}>{badge(l?.indicator)}</em></div>
     <p>{l?l.description:'Not checked yet'}{l?.error?' — '+l.error:''}</p>
     <p className="meta">Owner {d.owner} · {d.criticality} · features: {d.features.join(', ')||'—'} · uptime (observed checks) {up??'—'}% · {l?'last check '+ago(l.at)+' · '+(l.latencyMs??'—')+'ms':'no checks yet'}</p>
     <div className="bars" aria-label="Check history, oldest to newest">{(history[d.id]||[]).slice(-48).map((c,k)=><i key={k} className={cls(c.indicator)} title={new Date(c.at).toLocaleString()+' — '+c.indicator}/>)}</div>
     <div className="cardactions">
       <button onClick={()=>checkOne(d).then(r=>setMsg(d.name+': '+r))} disabled={checking.has(d.id)}>{checking.has(d.id)?'Checking…':'Check live'}</button>
       <a href={d.pageUrl} target="_blank" rel="noreferrer">Status page ↗</a>
       <button onClick={()=>{setDeps(deps.filter(x=>x.id!==d.id));setMsg(d.name+' removed from the wire.')}}>Remove</button>
     </div>
   </article>})}
   <h2>Add dependency</h2>
   <p className="note">Any vendor on Atlassian Statuspage works: paste its <code>https://status.example.com/api/v2/status.json</code> feed, not the human page.</p>
   <div className="form">
    <label>Name<input placeholder="e.g. Sentry" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
    <label>Status JSON URL<input placeholder="https://status.example.com/api/v2/status.json" value={form.statusUrl} onChange={e=>setForm({...form,statusUrl:e.target.value})}/></label>
    <label>Your features it powers (comma separated)<input placeholder="Error tracking, Release health" value={form.features} onChange={e=>setForm({...form,features:e.target.value})}/></label>
    <label>Owner<input placeholder="Platform" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/></label>
    <label>Criticality<select value={form.criticality} onChange={e=>setForm({...form,criticality:e.target.value as Dependency['criticality']})}><option value="critical">critical</option><option value="high">high</option><option value="normal">normal</option></select></label>
    {formErr&&<p className="formerr" role="alert">{formErr}</p>}
    <button className="cta" onClick={addCustom}>Add to wire</button>
   </div>
  </main>}
  {tab==='impact'&&<main>
   <h2>Dependency → your features</h2>
   {deps.length?visibleDeps.map(d=>{const l=latest(history[d.id]||[]);return <div className="row" key={d.id}><b>{d.name}</b><span>{d.features.join(' · ')||'no features mapped — add them so impact is never a guess'}</span><em className={cls(l?.indicator)}>{badge(l?.indicator)}</em></div>}):<p className="empty">Nothing mapped yet. Add dependencies on The Wire tab.</p>}
   <p className="note">Map every dependency to the product features it powers. When the wire says major, this page is your customer-comms list — no guessing at 2am.</p>
  </main>}
  {tab==='incidents'&&<main>
   <h2>Incident log</h2>
   {incidents.length?incidents.map(i=><div className="row" key={i.id}><b>{i.title}</b><span>{i.impact} · {new Date(i.startedAt).toLocaleString()} → {i.resolvedAt?new Date(i.resolvedAt).toLocaleString()+' ('+Math.max(1,Math.round((i.resolvedAt-i.startedAt)/60000))+' min)':'open, '+ago(i.startedAt)} · {i.note}</span>{!i.resolvedAt&&<button onClick={()=>resolve(i.id)}>Resolve</button>}</div>):<p className="empty">No incidents logged. A live check that reports major/critical auto-logs one here — once, not on every re-check.</p>}
   <div className="actions">
    <button onClick={()=>download('outagewire-incidents.csv',incidentsCsv(deps,incidents))}>Export incidents CSV</button>
    <button onClick={()=>download('outagewire-backup.json',JSON.stringify({app:'outagewire',version:1,deps,history,incidents},null,2),'application/json')}>JSON backup</button>
    <button onClick={restoreSample}>Restore sample</button>
    <button onClick={startBlank}>Start blank</button>
    <button onClick={()=>window.print()}>Print report</button>
   </div>
   <p className="note">Honest limits: status pages are vendor-reported and can lag reality; checks run while the app is open (no 24/7 background paging in v1); unknown means the check failed, never “probably fine”. Backend: Python FastAPI + PostgreSQL in server/.</p>
  </main>}
  <footer>OutageWire v0.1.0 · local-first, no login · live Statuspage wire · data stays on this device</footer>
 </div>
}
