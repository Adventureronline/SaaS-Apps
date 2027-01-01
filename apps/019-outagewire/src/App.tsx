import {useEffect,useMemo,useRef,useState} from 'react';
import {APP_VERSION,Dependency,Check,Incident,WireState,PRESETS,latest,latestAny,impactedFeatures,uptimeDetail,mttrMin,incidentFlags,incidentsCsv,sampleData,blankData,isDown,isDegraded,fetchLive,validateCustomDependency,addIncidentDeduped,mergeIncidents,purgeSample,hasSample,makeBackup,parseBackup,effectiveIndicator,worstComponent,safeHttpsUrl,severity} from './lib';
const KEY='outagewire-v1';
const OLD_KEY='outageledger-v1'; // pre-rename storage, migrated once
type Tab='front'|'wire'|'impact'|'incidents';
interface Loaded{state:WireState;onboarded:boolean}
function sanitize(s:any):WireState{
 const p=parseBackup({app:'outagewire',deps:s?.deps||[],history:s?.history||{},incidents:s?.incidents||[]});
 return p.ok?p.state:blankData();
}
function load():Loaded{
 try{
   const r=localStorage.getItem(KEY);
   if(r){const s=JSON.parse(r);return{state:sanitize(s),onboarded:!!s.onboarded}}
   const old=localStorage.getItem(OLD_KEY);
   if(old){const s=JSON.parse(old);const state=sanitize(s);
     localStorage.setItem(KEY,JSON.stringify({...state,onboarded:true}));localStorage.removeItem(OLD_KEY);
     return{state,onboarded:true}}
 }catch{}
 // Fresh install starts BLANK — sample only via explicit "Load sample".
 return{state:blankData(),onboarded:false};
}
const badge=(ind?:string)=>ind==='none'?'● OPERATIONAL':ind==='major'||ind==='critical'?'● OUTAGE':ind==='minor'||ind==='maintenance'?'● DEGRADED':'● UNKNOWN';
const cls=(ind?:string)=>ind==='none'?'ok':ind==='major'||ind==='critical'?'bad':ind==='minor'||ind==='maintenance'?'warn':'unk';
const ago=(at:number)=>{const m=Math.max(0,Math.round((Date.now()-at)/60000));return m<1?'just now':m<60?m+'m ago':m<1440?Math.round(m/60)+'h ago':Math.round(m/1440)+'d ago'};
const dur=(ms:number)=>ms<3600000?Math.round(ms/60000)+'m observed':(Math.round(ms/360000)/10)+'h observed';
export default function App(){
 const init=useMemo(load,[]);
 const [state,setState]=useState<WireState>(init.state);
 const {deps,history,incidents}=state;
 const [onboarded,setOnboarded]=useState(init.onboarded);
 const [tab,setTab]=useState<Tab>('front');
 const [checking,setChecking]=useState<Set<string>>(new Set());
 const [query,setQuery]=useState('');
 const [poll,setPoll]=useState(false);
 const [msg,setMsg]=useState(init.state.deps.length?'Wire loaded from this device. Hit Check all live for fresh status-page copy.':'Blank wire — add the SaaS your product stands on, check it live, or load the labelled SAMPLE edition to look around.');
 const [form,setForm]=useState({name:'',statusUrl:'',features:'',owner:'Platform',criticality:'high' as Dependency['criticality'],componentName:''});
 const [formErr,setFormErr]=useState('');
 const [editingId,setEditingId]=useState<string|null>(null);
 const [editForm,setEditForm]=useState({name:'',statusUrl:'',features:'',owner:'',criticality:'high' as Dependency['criticality'],componentName:''});
 const [editErr,setEditErr]=useState('');
 const [editingIncident,setEditingIncident]=useState<string|null>(null);
 const [incForm,setIncForm]=useState({title:'',note:'',impact:'major' as Incident['impact'],resolved:false});
 useEffect(()=>{try{localStorage.setItem(KEY,JSON.stringify({...state,onboarded}))}catch{}},[state,onboarded]);
 const samplePresent=hasSample(state);
 const impacted=impactedFeatures(deps,history);
 const eff=(d:Dependency)=>effectiveIndicator(d,latest(history[d.id]||[]));
 const realDeps=deps.filter(d=>!d.sample);
 const down=realDeps.filter(d=>isDown(eff(d)));
 const degraded=realDeps.filter(d=>isDegraded(eff(d)));
 const unknown=realDeps.filter(d=>eff(d)==='unknown');
 const open=incidents.filter(i=>!i.sample&&!i.resolvedAt);
 const sampleOpen=incidents.filter(i=>i.sample&&!i.resolvedAt).length;
 const mttr=mttrMin(incidents);

 // One live-check pass over `targets`. Sample data is purged FIRST (checked
 // sample presets survive as real deps, sample history/incidents dropped),
 // then real checks + real Statuspage incidents are merged deduped by id.
 async function runChecks(targets:Dependency[]){
   if(!targets.length)return[];
   const base=purgeSample(state,targets.map(d=>d.id));
   const liveDeps=base.deps.filter(d=>targets.some(t=>t.id===d.id));
   setChecking(new Set(liveDeps.map(d=>d.id)));
   const results=await Promise.all(liveDeps.map(async d=>{
     try{
       const r=await fetchLive(d,8000);
       const check:Check={at:r.checkedAt,indicator:r.indicator,description:r.description,latencyMs:r.latencyMs,error:r.incidentsError,sourceUrl:r.sourceUrl,components:r.components};
       return{dep:d,check,feedIncidents:r.incidents,indicator:effectiveIndicator(d,check)};
     }catch(e:any){
       // Failed fetch = unknown. Never operational, never an outage.
       const check:Check={at:Date.now(),indicator:'unknown' as const,description:'Check failed',latencyMs:null,error:String(e?.message||e),sourceUrl:d.statusUrl,components:[]};
       return{dep:d,check,feedIncidents:[] as Incident[],indicator:'unknown' as const};
     }
   }));
   setState(prev=>{
     // Re-purge from the freshest state in case of concurrent edits.
     let next=purgeSample(prev,targets.map(d=>d.id));
     const hist={...next.history};
     for(const r of results)hist[r.dep.id]=[...(hist[r.dep.id]||[]),r.check].slice(-500);
     let incs=next.incidents;
     for(const r of results){
       if(r.feedIncidents.length)incs=mergeIncidents(incs,r.feedIncidents).incidents;
       if(isDown(r.indicator)&&!incs.some(i=>!i.sample&&i.depId===r.dep.id&&!i.resolvedAt)){
         const cand:Incident={id:'i'+r.check.at+'-'+r.dep.id,depId:r.dep.id,title:r.dep.name+': '+(r.dep.componentName?r.dep.componentName+' component '+r.indicator:r.check.description),startedAt:r.check.at,resolvedAt:null,impact:r.indicator==='critical'?'critical':'major',note:'Auto-logged from live status check (vendor listed no incident)',sourceUrl:r.check.sourceUrl,checkedAt:r.check.at};
         incs=addIncidentDeduped(incs,cand).incidents;
       }
     }
     next={...next,history:hist,incidents:incs};
     return next;
   });
   setChecking(new Set());
   setOnboarded(true);
   return results;
 }
 async function checkOne(d:Dependency){
   const wasSample=samplePresent;
   const [r]=await runChecks([d]);
   if(r)setMsg(d.name+': '+r.indicator+(r.check.error?' — '+r.check.error:'')+(wasSample?' · SAMPLE data purged, this reading is real.':''));
 }
 async function checkAll(){
   if(!deps.length){setMsg('Nothing on the wire yet — add a preset or a custom dependency first.');setTab('wire');return}
   const wasSample=samplePresent;
   setMsg('Checking '+deps.length+' live status pages (summary + incident history)…');
   const res=await runChecks(deps);
   setMsg('Live wire updated: '+res.filter(r=>r.indicator==='none').length+' operational, '+res.filter(r=>isDegraded(r.indicator)).length+' degraded, '+res.filter(r=>isDown(r.indicator)).length+' down, '+res.filter(r=>r.indicator==='unknown').length+' unknown (check failed — never guessed).'+(wasSample?' SAMPLE edition purged — every number now comes from real checks.':''));
 }
 const checkAllRef=useRef(checkAll);checkAllRef.current=checkAll;
 useEffect(()=>{
   if(!poll)return;
   const t=setInterval(()=>{if(!checking.size)checkAllRef.current()},5*60000);
   return()=>clearInterval(t);
 },[poll,checking.size]);
 // Real add purges sample first.
 function addReal(dep:Dependency,note:string){
   setState(prev=>{const base=purgeSample(prev);return{...base,deps:[...base.deps,dep],history:{...base.history,[dep.id]:[]}}});
   setOnboarded(true);setMsg(note+(samplePresent?' SAMPLE data purged.':''));
 }
 function addPreset(i:number){const p=PRESETS[i];
   if(realDeps.some(d=>d.statusUrl===p.statusUrl)){setMsg(p.name+' already on the wire.');return}
   addReal({...p,id:'d'+Date.now()},p.name+' added — check it live to get its first real reading.')}
 function addCustom(){
   const v=validateCustomDependency(form,realDeps);
   if(!v.ok){setFormErr(v.error);return}
   setFormErr('');
   addReal({...v.dep,id:'d'+Date.now()},v.dep.name+' added to the wire — check it live to verify the feed parses.');
   setForm({name:'',statusUrl:'',features:'',owner:'Platform',criticality:'high',componentName:''});
 }
 function startEdit(d:Dependency){setEditingId(d.id);setEditErr('');
   setEditForm({name:d.name,statusUrl:d.statusUrl,features:d.features.join(', '),owner:d.owner,criticality:d.criticality,componentName:d.componentName||''})}
 function saveEdit(d:Dependency){
   const v=validateCustomDependency(editForm,deps,d.id);
   if(!v.ok){setEditErr(v.error);return}
   setState(prev=>({...prev,deps:prev.deps.map(x=>x.id===d.id?{...x,...v.dep,sample:undefined}:x)}));
   setEditingId(null);setMsg(v.dep.name+' updated in place — history and incidents kept.');
 }
 function startBlank(){setState(blankData());setOnboarded(true);setTab('wire');setPoll(false);
   setMsg('Blank wire. Add the SaaS your product actually stands on — presets below, or any Statuspage base URL.')}
 function loadSample(){setState(sampleData());setMsg('SAMPLE edition loaded on purpose — bannered, and excluded from every metric, count and export. First live check, real add or import purges it.')}
 function resolve(id:string){setState(prev=>({...prev,incidents:prev.incidents.map(i=>i.id===id?{...i,resolvedAt:Date.now()}:i)}))}
 function startEditIncident(i:Incident){setEditingIncident(i.id);
   setIncForm({title:i.title,note:i.note,impact:i.impact,resolved:!!i.resolvedAt})}
 function saveIncident(i:Incident){
   if(incForm.title.trim().length<3){setMsg('Incident title is too short.');return}
   setState(prev=>({...prev,incidents:prev.incidents.map(x=>x.id===i.id?{...x,
     title:incForm.title.trim().slice(0,300),note:incForm.note.slice(0,1000),impact:incForm.impact,
     resolvedAt:incForm.resolved?(x.resolvedAt??Date.now()):null}:x)}));
   setEditingIncident(null);setMsg('Incident updated in place.');
 }
 function download(name:string,text:string,type='text/csv'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
 async function importBackup(file:File){
   const p=parseBackup(await file.text());
   if(!p.ok){setMsg('Import refused: '+p.error);return}
   setState(p.state);setOnboarded(true);
   setMsg('Backup imported ('+p.state.deps.length+' dependencies, '+p.state.incidents.length+' incidents, deduped).'+
     (p.containsSample?' It contains labelled SAMPLE data — excluded from metrics and purged on first live check.':' Previous SAMPLE data purged.'));
 }
 const visibleDeps=deps.filter(d=>!query||(d.name+' '+d.owner+' '+d.features.join(' ')).toLowerCase().includes(query.toLowerCase()))
   .sort((a,b)=>severity(eff(b))-severity(eff(a))||a.name.localeCompare(b.name));
 const pollBtn=<button onClick={()=>{setPoll(!poll);setMsg(!poll?'Auto-poll ON: re-checks every 5 minutes while the app stays open. No background paging, no notifications promised.':'Auto-poll OFF.')}} aria-pressed={poll}>{poll?'Stop auto-poll (5m)':'Auto-poll while open (5m)'}</button>;
 return <div className="wrap">
  <header><div className="kicker">THE DEPENDENCY GAZETTE · EST. TODAY · PRICE: ONE OUTAGE</div>
   <h1>OUTAGE<span>WIRE</span></h1>
   <p className="sub">Your product is only as up as the SaaS it stands on. Live status-page wire, real incident history, and which of <em>your</em> features each outage takes down.</p>
   <nav>{(['front','wire','impact','incidents'] as Tab[]).map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t==='front'?'Front Page':t==='wire'?'The Wire':t==='impact'?'Impact Map':'Incidents'}{t==='incidents'&&open.length?' ('+open.length+' open)':''}</button>)}</nav>
  </header>
  {samplePresent&&<div className="samplebanner" role="alert">SAMPLE EDITION — fake demo data, excluded from every metric, count and export below. Your first live check, real add or import purges it automatically.</div>}
  <div className={'ticker'+(down.length?'':' calm')}>{down.length?`BREAKING: ${down.map(d=>d.name).join(', ')} down — ${impacted.length} of your features affected`:degraded.length?`DEVELOPING: ${degraded.map(d=>d.name).join(', ')} degraded`:realDeps.length?'ALL QUIET ON THE WIRE — no dependency outage in latest real checks':'THE WIRE IS EMPTY — add your first dependency'} · {open.length} open real incident(s) · MTTR {mttr??'unknown'} min{samplePresent?' · SAMPLE present (excluded)':''}</div>
  <p className="msg" role="status">{msg}</p>
  {!onboarded&&<section className="onboard" aria-label="Getting started">
    <h2>Start here — three steps</h2>
    <ol>
      <li><b>Add your dependencies.</b> Pick presets or paste any Statuspage base URL on The Wire tab — only the SaaS you actually stand on.</li>
      <li><b>Check live.</b> OutageWire reads each vendor's real <code>/api/v2/summary.json</code> + <code>incidents.json</code> from this device: overall status, per-component status, real incident history. A failed check reads <em>unknown</em>, never “probably fine”.</li>
      <li><b>Map your features.</b> Every dependency lists the product features it powers (optionally pinned to one component), so an outage instantly becomes your customer-comms list. Just looking? <button className="inline" onClick={loadSample}>Load sample</button> — labelled, excluded from metrics, auto-purged on first real use.</li>
    </ol>
    <button onClick={()=>setOnboarded(true)}>Got it — hide this</button>
  </section>}
  {tab==='front'&&<main>
   <div className="stats">
    <div><b>{realDeps.length}</b><span>real dependencies tracked</span></div>
    <div className={down.length?'red':''}><b>{down.length}</b><span>down now</span></div>
    <div className={degraded.length?'amber':''}><b>{degraded.length}</b><span>degraded</span></div>
    <div className={impacted.length?'red':''}><b>{impacted.length}</b><span>your features hit</span></div>
   </div>
   <div className="actions">
    <button className="cta" onClick={checkAll} disabled={checking.size>0}>{checking.size?'Checking '+checking.size+'…':'Check all live'}</button>
    {pollBtn}
    {!deps.length&&<button onClick={loadSample}>Load sample</button>}
   </div>
   {unknown.length>0&&<p className="note">{unknown.length} dependenc{unknown.length===1?'y has':'ies have'} no confirmed reading yet (unknown ≠ operational).</p>}
   <h2>Impacted features</h2>
   {impacted.length?impacted.map((i,k)=><div className="row" key={k}><b>{i.feature}</b><span>via {i.dep}</span><em className={cls(i.indicator)}>{badge(i.indicator)}</em></div>):<p className="empty">{realDeps.length?'No feature impact in latest real checks. Quiet newsroom, good day.':'No real dependencies yet — add some on The Wire tab. Sample data never counts here.'}</p>}
   <h2>Open incidents (real)</h2>
   {open.length?open.map(i=><div className="row" key={i.id}><b>{i.title}</b><span>since {new Date(i.startedAt).toLocaleString()} ({ago(i.startedAt)}){i.sourceUrl?' · source '+i.sourceUrl:''}</span><button onClick={()=>resolve(i.id)}>Resolve</button></div>):<p className="empty">No open real incidents.{sampleOpen?' ('+sampleOpen+' sample open incident(s) excluded.)':''}</p>}
  </main>}
  {tab==='wire'&&<main>
   <div className="toolbar">
     <button className="cta" onClick={checkAll} disabled={checking.size>0}>{checking.size?'Checking…':'Check all live'}</button>
     {pollBtn}
     <input className="search" placeholder="Filter by name, owner, feature…" value={query} onChange={e=>setQuery(e.target.value)} aria-label="Filter dependencies"/>
   </div>
   <div className="presets">{PRESETS.map((p,i)=><button key={p.name} onClick={()=>addPreset(i)} disabled={realDeps.some(d=>d.statusUrl===p.statusUrl)}>+ {p.name}</button>)}</div>
   {!deps.length&&<p className="empty">Blank wire. Add a preset above, or a custom Statuspage dependency below. Then check live — the first reading proves the feed works.</p>}
   {deps.length>0&&!visibleDeps.length&&<p className="empty">No dependency matches “{query}”.</p>}
   {visibleDeps.map(d=>{
     const l=latest(history[d.id]||[]);const anyL=latestAny(history[d.id]||[]);
     const shown=d.sample?anyL:l;
     const up=uptimeDetail(history[d.id]||[]);
     const worst=worstComponent(l?.components||[]);
     const components=[...(l?.components||[])].sort((a,b)=>severity(b.status)-severity(a.status)||a.name.localeCompare(b.name));
     return <article className={'card '+cls(d.sample?shown?.indicator:eff(d))} key={d.id}>
     <div className="cardhead"><h3>{d.name}{d.sample&&<> <small>SAMPLE</small></>}</h3><em className={cls(d.sample?shown?.indicator:eff(d))}>{badge(d.sample?shown?.indicator:eff(d))}{d.componentName?' (component)':''}</em></div>
     <p>{shown?shown.description:'Not checked yet'}{shown?.error?' — '+shown.error:''}</p>
     <p className="meta">Owner {d.owner} · {d.criticality} · features: {d.features.join(', ')||'—'}
       {d.componentName?' · mapped component: '+d.componentName:''}
       <br/>Uptime (time-weighted, real checks): {d.sample?'excluded (sample)':up.pct==null?'unknown — insufficient observed history':up.pct+'% over '+dur(up.knownMs)}
       {' · '}{shown?'last check '+ago(shown.at)+' ('+new Date(shown.at).toLocaleString()+') · '+(shown.latencyMs??'—')+'ms':'no checks yet'}
       {l?.sourceUrl?<><br/>Source: {l.sourceUrl} · checked {new Date(l.at).toLocaleString()}</>:null}
       {l&&components.length?<><br/>Overall {badge(l.indicator)} vs worst component {worst.worst?worst.worst.name+' ':''}{badge(worst.status)}{worst.hasUnknown?' · some components unknown':''}</>:null}
     </p>
     {components.length>0&&<details className="components"><summary>{components.length} components</summary>
       <ul>{components.map(c=><li key={c.id}><span>{c.name}{d.componentName&&c.name.toLowerCase()===d.componentName.toLowerCase()?' ← mapped':''}</span><em className={cls(c.status)}>{badge(c.status)}</em></li>)}</ul>
     </details>}
     <div className="bars" aria-label="Check history, oldest to newest">{(history[d.id]||[]).slice(-48).map((c,k)=><i key={k} className={cls(c.indicator)+(c.sample?' samplebar':'')} title={new Date(c.at).toLocaleString()+' — '+c.indicator+(c.sample?' (SAMPLE)':'')}/>)}</div>
     {editingId===d.id?<div className="form">
       <label>Name<input value={editForm.name} onChange={e=>setEditForm({...editForm,name:e.target.value})}/></label>
       <label>Statuspage base or feed URL<input value={editForm.statusUrl} onChange={e=>setEditForm({...editForm,statusUrl:e.target.value})}/></label>
       <label>Your features (comma separated)<input value={editForm.features} onChange={e=>setEditForm({...editForm,features:e.target.value})}/></label>
       <label>Owner<input value={editForm.owner} onChange={e=>setEditForm({...editForm,owner:e.target.value})}/></label>
       <label>Mapped component (optional, exact name)<input value={editForm.componentName} list={'components-'+d.id} onChange={e=>setEditForm({...editForm,componentName:e.target.value})} placeholder="Leave blank to use overall status"/>
         <datalist id={'components-'+d.id}>{components.map(c=><option key={c.id} value={c.name}/>)}</datalist></label>
       <label>Criticality<select value={editForm.criticality} onChange={e=>setEditForm({...editForm,criticality:e.target.value as Dependency['criticality']})}><option value="critical">critical</option><option value="high">high</option><option value="normal">normal</option></select></label>
       {editErr&&<p className="formerr" role="alert">{editErr}</p>}
       <div className="cardactions"><button className="cta" onClick={()=>saveEdit(d)}>Save</button><button onClick={()=>setEditingId(null)}>Cancel</button></div>
     </div>:<div className="cardactions">
       <button onClick={()=>checkOne(d)} disabled={checking.has(d.id)}>{checking.has(d.id)?'Checking…':'Check live'}</button>
       {safeHttpsUrl(d.pageUrl)&&<a href={safeHttpsUrl(d.pageUrl)} target="_blank" rel="noreferrer">Status page ↗</a>}
       <button onClick={()=>startEdit(d)}>Edit</button>
       <button onClick={()=>{setState(prev=>({deps:prev.deps.filter(x=>x.id!==d.id),history:Object.fromEntries(Object.entries(prev.history).filter(([k])=>k!==d.id)),incidents:prev.incidents.filter(i=>i.depId!==d.id)}));setMsg(d.name+' removed from the wire.')}}>Remove</button>
     </div>}
   </article>})}
   <h2>Add dependency</h2>
   <p className="note">Any vendor on Atlassian Statuspage works: paste its base <code>https://status.example.com</code> or <code>…/api/v2/status.json</code> feed. Public https only — localhost/private/metadata hosts are refused.</p>
   <div className="form">
    <label>Name<input placeholder="e.g. Sentry" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
    <label>Statuspage base / feed URL<input placeholder="https://status.example.com" value={form.statusUrl} onChange={e=>setForm({...form,statusUrl:e.target.value})}/></label>
    <label>Your features it powers (comma separated)<input placeholder="Error tracking, Release health" value={form.features} onChange={e=>setForm({...form,features:e.target.value})}/></label>
    <label>Mapped component (optional)<input placeholder="Exact component name, blank = overall" value={form.componentName} onChange={e=>setForm({...form,componentName:e.target.value})}/></label>
    <label>Owner<input placeholder="Platform" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/></label>
    <label>Criticality<select value={form.criticality} onChange={e=>setForm({...form,criticality:e.target.value as Dependency['criticality']})}><option value="critical">critical</option><option value="high">high</option><option value="normal">normal</option></select></label>
    {formErr&&<p className="formerr" role="alert">{formErr}</p>}
    <button className="cta" onClick={addCustom}>Add to wire</button>
   </div>
  </main>}
  {tab==='impact'&&<main>
   <h2>Dependency → your features</h2>
   {realDeps.length?visibleDeps.filter(d=>!d.sample).map(d=><div className="row" key={d.id}><b>{d.name}{d.componentName?' · '+d.componentName:''}</b><span>{d.features.join(' · ')||'no features mapped — edit the dependency so impact is never a guess'}</span><em className={cls(eff(d))}>{badge(eff(d))}</em></div>):<p className="empty">Nothing real mapped yet. Add dependencies on The Wire tab (sample mappings never count).</p>}
   <p className="note">Map every dependency to the product features it powers — edit in place on The Wire tab, optionally pinned to one component. When the wire says major, this page is your customer-comms list.</p>
  </main>}
  {tab==='incidents'&&<main>
   <h2>Incident log</h2>
   <p className="note">Real incidents merge from each vendor's <code>incidents.json</code>, deduped by vendor id — re-checking updates resolution in place. MTTR {mttr??'unknown'} min counts only real, validly-dated resolved incidents.</p>
   {incidents.length?incidents.map(i=>{
     const flags=incidentFlags(i);const link=safeHttpsUrl(i.link||'');
     return <div className="row" key={i.id}><b>{i.title}{i.sample?' (SAMPLE)':''}</b>
     <span>{i.impact} · {new Date(i.startedAt).toLocaleString()} → {i.resolvedAt?new Date(i.resolvedAt).toLocaleString()+' ('+Math.max(1,Math.round((i.resolvedAt-i.startedAt)/60000))+' min)':'open, '+ago(i.startedAt)}
       {i.note?' · '+i.note:''}{flags.length?' · ⚠ '+flags.join('; '):''}
       {i.sourceUrl?' · source '+i.sourceUrl:''}{i.checkedAt?' · checked '+new Date(i.checkedAt).toLocaleString():''}
       {link?<> · <a href={link} target="_blank" rel="noreferrer">vendor incident ↗</a></>:null}</span>
     {editingIncident===i.id?<span className="form inlineform">
       <label>Title<input value={incForm.title} onChange={e=>setIncForm({...incForm,title:e.target.value})}/></label>
       <label>Note<input value={incForm.note} onChange={e=>setIncForm({...incForm,note:e.target.value})}/></label>
       <label>Impact<select value={incForm.impact} onChange={e=>setIncForm({...incForm,impact:e.target.value as Incident['impact']})}><option value="minor">minor</option><option value="major">major</option><option value="critical">critical</option></select></label>
       <label className="checklabel"><input type="checkbox" checked={incForm.resolved} onChange={e=>setIncForm({...incForm,resolved:e.target.checked})}/> Resolved</label>
       <span className="cardactions"><button className="cta" onClick={()=>saveIncident(i)}>Save</button><button onClick={()=>setEditingIncident(null)}>Cancel</button></span>
     </span>:<span className="cardactions">
       {!i.resolvedAt&&<button onClick={()=>resolve(i.id)}>Resolve</button>}
       <button onClick={()=>startEditIncident(i)}>Edit</button>
     </span>}
   </div>}):<p className="empty">No incidents logged. A live check merges the vendor's real incident history here, deduped by id.</p>}
   <div className="actions">
    <button onClick={()=>download('outagewire-incidents.csv',incidentsCsv(deps,incidents))}>Export incidents CSV (real only)</button>
    <button onClick={()=>download('outagewire-backup.json',JSON.stringify(makeBackup(state),null,2),'application/json')}>JSON backup{samplePresent?' (contains labelled SAMPLE)':''}</button>
    <label className="filebtn">Import backup<input type="file" accept="application/json,.json" hidden onChange={e=>{const f=e.target.files?.[0];if(f)importBackup(f);e.target.value=''}}/></label>
    <button onClick={loadSample}>Load sample</button>
    <button onClick={startBlank}>Start blank</button>
    <button onClick={()=>window.print()}>Print report</button>
   </div>
   <p className="note">Honest limits: status pages are vendor-reported and can lag reality; checks and auto-poll run only while the app is open (no 24/7 background paging, no notifications); unknown means the check failed or history is insufficient, never “probably fine”. Backend: Python FastAPI + PostgreSQL in server/.</p>
  </main>}
  <footer>OutageWire v{APP_VERSION} · local-first, no login · live Statuspage wire · data stays on this device</footer>
 </div>
}
