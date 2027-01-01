import{useEffect,useMemo,useRef,useState}from'react';
import{LocalNotifications}from'@capacitor/local-notifications';
import* as L from'./lib';
type Tab='board'|'presets'|'incidents'|'vault';
type Filter='all'|'attention'|'up';
const KEY='integrationpulse-v1';
interface Store{items:L.Integration[];history:Record<string,L.Check[]>;incidents:L.Incident[];auto:boolean;webhookUrl?:string}
const blank:Store={items:[],history:{},incidents:[],auto:false,webhookUrl:''};
// Restored/imported data is untrusted: keep only well-shaped rows, and drop
// any monitor the SSRF guard would reject (a backup file must not smuggle in
// a metadata/LAN target the form would have refused).
function sanitize(raw:unknown):Store{
 if(!raw||typeof raw!=='object')return blank;
 const r=raw as Partial<Store>;
 const items=(Array.isArray(r.items)?r.items:[]).filter(i=>i&&typeof i.url==='string'&&L.validateUrl(i.url,!!i.allowLocal)==='').slice(0,20);
 const ids=new Set(items.map(i=>i.id));
 const history:Record<string,L.Check[]>={};
 if(r.history&&typeof r.history==='object')for(const id of ids){
  const h=(r.history as Record<string,unknown>)[id];
  if(Array.isArray(h))history[id]=h.filter(c=>c&&typeof c.at==='number').slice(-200);
 }
 const incidents=(Array.isArray(r.incidents)?r.incidents:[]).filter(i=>i&&ids.has(i.integrationId));
 return{items,history,incidents,auto:!!r.auto,webhookUrl:typeof r.webhookUrl==='string'&&L.validateWebhookUrl(r.webhookUrl)===''?r.webhookUrl:''};
}
function load():Store{try{return sanitize(JSON.parse(localStorage.getItem(KEY)||'{}'))}catch{return blank}}
const fmt=(t?:number|null)=>t?new Date(t).toLocaleString():'—';
const dur=(a:number,b:number)=>{const m=Math.round((b-a)/60000);return m<60?`${m} min`:`${Math.floor(m/60)}h ${m%60}m`};
async function notify(title:string,body:string){try{const p=await LocalNotifications.requestPermissions();if(p.display==='granted')await LocalNotifications.schedule({notifications:[{id:Date.now()%100000,title,body}]});return}catch{} if('Notification'in window&&Notification.permission==='granted')new Notification(title,{body})}
async function sendWebhook(url:string,it:L.Integration,state:string,check:L.Check){
 if(!url||L.validateWebhookUrl(url))return;
 try{await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(L.buildAlertPayload(it,state,check))})}catch{}
}
// Read at most 64 KB for the keyword check — never buffer a whole body.
async function readCapped(r:Response,cap=65536):Promise<string>{
 if(!r.body)return(await r.text()).slice(0,cap);
 const reader=r.body.getReader();const dec=new TextDecoder();let out='';
 while(out.length<cap){const{done,value}=await reader.read();if(done)break;out+=dec.decode(value,{stream:true})}
 try{await reader.cancel()}catch{}
 return out.slice(0,cap);
}
export default function App(){
 const[store,setStore]=useState<Store>(load);const[tab,setTab]=useState<Tab>('board');const[busy,setBusy]=useState<Set<string>>(new Set());const[msg,setMsg]=useState('');const[filter,setFilter]=useState<Filter>('all');
 const[editId,setEditId]=useState<string|null>(null);const[form,setForm]=useState({name:'',provider:'',url:'https://',owner:'',keyword:'',method:'GET',expected:200,intervalMin:5,slowMs:2000,criticality:'high',allowLocal:false});
 const running=useRef<Set<string>>(new Set());const checkingAll=useRef(false);const storeRef=useRef(store);
 useEffect(()=>{storeRef.current=store;localStorage.setItem(KEY,JSON.stringify(store))},[store]);
 useEffect(()=>{if(new URLSearchParams(location.search).has('samples')&&!storeRef.current.items.length){const s=L.samples();setStore({items:s.items,history:s.history,incidents:s.incidents,auto:false})}},[]);
 const latest=(id:string)=>store.history[id]?.[store.history[id].length-1];
 const counts=useMemo(()=>{const d=store.items.map(i=>L.displayState(store.history[i.id]||[]));return{up:d.filter(x=>x==='UP').length,down:d.filter(x=>x==='DOWN').length,suspect:d.filter(x=>['SUSPECT','RECOVERING','DEGRADED'].includes(x)).length,unknown:d.filter(x=>x==='UNKNOWN').length}},[store]);
 async function checkOne(it:L.Integration){
  if(L.hasSample(storeRef.current)){const purged=L.purgeSamples(storeRef.current,it.id);storeRef.current=purged;setStore(purged);it=purged.items.find(i=>i.id===it.id)||it}
  if(running.current.has(it.id))return; running.current.add(it.id); setBusy(new Set(running.current));
  const guard=L.validateUrl(it.url,it.allowLocal);
  const t0=performance.now();let check:L.Check;
  const ctl=new AbortController();const timer=setTimeout(()=>ctl.abort(),Math.min(20000,Math.max(1000,it.timeoutMs||10000)));
  try{
   if(guard)throw new Error('blocked: '+guard);
   const r=await fetch(it.url,{method:it.method,signal:ctl.signal,cache:'no-store'});
   let body=''; if(it.method==='GET'&&it.keyword)body=await readCapped(r);
   const lat=Math.round(performance.now()-t0);
   const c=L.classify(r.status,it.expected,lat,it.slowMs,!it.keyword||body.includes(it.keyword));
   check={at:Date.now(),state:c.state,latencyMs:lat,status:r.status,error:c.error,mode:'full'};
   if(r.status===429&&it.expected!==429){const ra=r.headers.get('retry-after');if(ra)check.error+=` · retry after ${ra}s`}
   if(it.method==='HEAD'&&(r.status===405||r.status===501)&&it.expected!==r.status)check={...check,state:'degraded',error:`HEAD not allowed (${r.status}) — switch to GET`};
  }catch(e){
   if(guard||ctl.signal.aborted){
    // A timeout is a real failure; an opaque retry would only mask it.
    check={at:Date.now(),state:guard?'unknown':'down',latencyMs:null,status:null,error:guard?'blocked: '+guard:L.errorClass(e,true),mode:'full'};
   }else{
    // Opaque fallback: reachable-only, excluded from uptime, own timeout so
    // a hung endpoint can never wedge the board.
    const ctl2=new AbortController();const timer2=setTimeout(()=>ctl2.abort(),5000);
    try{await fetch(it.url,{method:it.method,mode:'no-cors',cache:'no-store',signal:ctl2.signal});check={at:Date.now(),state:'unknown',latencyMs:Math.round(performance.now()-t0),status:null,error:'reachable-unverified (CORS opaque) — excluded from uptime',mode:'reachable-only'}}
    catch{check={at:Date.now(),state:'down',latencyMs:null,status:null,error:L.errorClass(e,false),mode:'full'}}
    finally{clearTimeout(timer2)}
   }
  }finally{clearTimeout(timer);running.current.delete(it.id);setBusy(new Set(running.current))}
  setStore(s=>{const hist=[...(s.history[it.id]||[]),check].slice(-200);const before=L.displayState(s.history[it.id]||[]);const after=L.displayState(hist);
   let incidents=s.incidents;
   if(after==='DOWN'&&before!=='DOWN'){incidents=L.applyCheck(undefined,{...check,state:'down'},incidents,it.id,L.streakStart(hist)??check.at);notify('Integration DOWN',`${it.name}: ${check.error}`);sendWebhook(s.webhookUrl||'',it,'DOWN',check)}
   if(after==='UP'&&['DOWN','RECOVERING'].includes(before)){incidents=L.applyCheck('down',{...check,state:'up'},incidents,it.id);notify('Integration recovered',it.name);sendWebhook(s.webhookUrl||'',it,'UP',check)}
   return{...s,history:{...s.history,[it.id]:hist},incidents}});
 }
 async function checkAll(dueOnly=false){
  if(checkingAll.current)return; checkingAll.current=true;
  try{
   const now=Date.now();
   const lastOf=(id:string)=>{const h=storeRef.current.history[id];return h?.[h.length-1]};
   const q=storeRef.current.items.filter(it=>!dueOnly||!lastOf(it.id)||now-lastOf(it.id)!.at>=it.intervalMin*60000);
   const queued=q.length;
   const workers=Array.from({length:4},async()=>{while(q.length){const it=q.shift()!;await new Promise(r=>setTimeout(r,Math.random()*400));await checkOne(it)}});
   await Promise.all(workers);
   if(!dueOnly)setMsg(queued?'Check complete — results are device-observed just now.':'Nothing to check yet.');
  }finally{checkingAll.current=false}
 }
 // Auto-check respects each monitor's own interval (ticking every 30s and
 // checking only what's due) instead of hammering every endpoint each minute.
 useEffect(()=>{if(!store.auto)return;checkAll(true);const t=setInterval(()=>checkAll(true),30000);
  const vis=()=>{if(document.visibilityState==='visible')checkAll(true)}; // catch up due checks on return; no OS background promise
  document.addEventListener('visibilitychange',vis);return()=>{clearInterval(t);document.removeEventListener('visibilitychange',vis)}},[store.auto]);
 function addPreset(p:Omit<L.Integration,'id'>){if(L.hasSample(store))setStore(s=>L.purgeSamples(s));if(store.items.filter(i=>!i.sample).length>=20)return setMsg('Max 20 monitors v1.');if(store.items.some(i=>i.url===p.url))return setMsg('Already added.');setStore(s=>{const b=L.purgeSamples(s);return{...b,items:[...b.items,{...p,id:Math.random().toString(36).slice(2)}]}});setMsg(p.name+' added — press Check now.')}
 function addStarters(){const fresh=L.PRESETS.slice(0,4).filter(p=>!store.items.some(i=>i.url===p.url)).slice(0,20-store.items.length);
  if(!fresh.length)return setMsg('Starter presets already added.');setStore(s=>{const b=L.purgeSamples(s);return{...b,items:[...b.items,...fresh.map(p=>({...p,id:Math.random().toString(36).slice(2)}))]}});setMsg(fresh.length+' starter monitors added — press Check all live.')}
 function loadSamples(){const s=L.samples();setStore({items:s.items,history:s.history,incidents:s.incidents,auto:false});setTab('board');setMsg('Sample data loaded — labelled SAMPLE, generated relative to now, not real checks. Check now replaces a sample reading with a live one.')}
 function startEdit(it:L.Integration){setEditId(it.id);setForm({name:it.name,provider:it.provider,url:it.url,owner:it.owner,keyword:it.keyword,method:it.method,expected:it.expected,intervalMin:it.intervalMin,slowMs:it.slowMs,criticality:it.criticality,allowLocal:!!it.allowLocal});setTab('presets');setMsg('Editing '+it.name+' — history is kept.')}
 function addCustom(){const err=L.validateUrl(form.url,form.allowLocal);if(err)return setMsg(err);
  if(editId){if(store.items.some(i=>i.url===form.url&&i.id!==editId))return setMsg('That URL is already monitored.');
   setStore(s=>({...L.purgeSamples(s,editId),items:L.editIntegration(L.purgeSamples(s,editId).items,editId,{name:form.name||form.provider||'Integration',provider:form.provider,url:form.url,method:form.method as 'GET'|'HEAD',expected:Math.min(599,Math.max(100,+form.expected||200)),keyword:form.method==='GET'?form.keyword:'',intervalMin:Math.min(1440,Math.max(1,+form.intervalMin||5)),owner:form.owner,criticality:form.criticality as L.Integration['criticality'],slowMs:Math.max(0,+form.slowMs||2000),allowLocal:form.allowLocal})}));
   setEditId(null);setMsg('Monitor updated — history kept.');setTab('board');return}
  if(store.items.filter(i=>!i.sample).length>=20)return setMsg('Max 20 monitors.');
  if(store.items.some(i=>i.url===form.url&&!i.sample))return setMsg('That URL is already monitored.');
  setStore(s=>{const b=L.purgeSamples(s);return{...b,items:[...b.items,{id:Math.random().toString(36).slice(2),name:form.name||form.provider||'Integration',provider:form.provider,url:form.url,method:form.method as 'GET'|'HEAD',expected:Math.min(599,Math.max(100,+form.expected||200)),keyword:form.method==='GET'?form.keyword:'',timeoutMs:10000,intervalMin:Math.min(1440,Math.max(1,+form.intervalMin||5)),owner:form.owner,criticality:form.criticality as L.Integration['criticality'],slowMs:Math.max(0,+form.slowMs||2000),allowLocal:form.allowLocal}]}});setMsg('Added. No secrets stored — public health endpoints only.');setTab('board')}
 function remove(it:L.Integration){setStore(s=>{const history={...s.history};delete history[it.id];return{...s,items:s.items.filter(x=>x.id!==it.id),history,incidents:s.incidents.filter(i=>i.integrationId!==it.id)}})}
 const dl=(name:string,text:string,type='text/plain')=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),4000)};
 const rank=(d:L.Display)=>({DOWN:0,SUSPECT:1,DEGRADED:2,RECOVERING:3,UNKNOWN:4,UP:5}[d]);
 const visible=store.items
  .filter(it=>{const d=L.displayState(store.history[it.id]||[]);return filter==='all'||(filter==='up'?d==='UP':d!=='UP')})
  .slice().sort((a,b)=>rank(L.displayState(store.history[a.id]||[]))-rank(L.displayState(store.history[b.id]||[])));
 return <div className="app">
  <header><div className="logo" aria-hidden="true">∿</div><div><h1>INTEGRATIONPULSE</h1><p>Which integration is down, slow, or erroring — right now, from this device?</p></div>
  <nav aria-label="Sections">{(['board','presets','incidents','vault'] as Tab[]).map(t=><button key={t} className={tab===t?'on':''} aria-current={tab===t?'page':undefined} onClick={()=>setTab(t)}>{t}{t==='incidents'&&store.incidents.some(i=>!i.closedAt)?` (${store.incidents.filter(i=>!i.closedAt).length} open)`:''}</button>)}</nav></header>
  {msg&&<div className="msg" role="status">{msg}</div>}
  {tab==='board'&&<main>
   <section className="hero"><div className="pulse" aria-hidden="true"><svg viewBox="0 0 600 80" preserveAspectRatio="none"><polyline points="0,40 120,40 150,10 180,70 210,40 330,40 360,5 390,75 420,40 600,40"/></svg></div>
   <div className="stats"><div><b className="g">{counts.up}</b><span>UP</span></div><div><b className="a">{counts.suspect}</b><span>SUSPECT / DEGRADED</span></div><div><b className="r">{counts.down}</b><span>DOWN</span></div><div><b>{counts.unknown}</b><span>UNKNOWN</span></div></div>
   <div className="row"><button className="primary" onClick={()=>checkAll()} disabled={!store.items.length||busy.size>0}>{busy.size?'Pinging…':'▶ Check all live'}</button>
   <label className="chk"><input type="checkbox" checked={store.auto} onChange={e=>setStore(s=>({...s,auto:e.target.checked}))}/> Auto-check each monitor at its interval while app open</label></div>
   <p className="note">Live pings from your device. No background monitoring when closed (v1) — sleep/closed time is UNKNOWN, never counted as up. 3 fails = DOWN, 2 successes = recovered; slow/throttled checks don't reset either streak.</p></section>
   {!store.items.length&&<section className="card empty"><h2>The scope is flat. Three steps to a pulse:</h2>
    <ol className="steps"><li><b>Add monitors</b> — starter presets (GitHub, Cloudflare, Discord, OpenAI status) or your own public health URL.</li>
    <li><b>Check all live</b> — real pings from this device, latency + status + keyword.</li>
    <li><b>Watch the board</b> — DOWN opens an incident after 3 fails; uptime shows its own coverage, never fake-green.</li></ol>
    <div className="row"><button className="primary" onClick={addStarters}>Add 4 starter presets</button><button onClick={()=>setTab('presets')}>Browse presets / add my own</button><button onClick={loadSamples}>Load samples first</button></div></section>}
   {store.items.length>0&&<div className="row chips" role="group" aria-label="Filter monitors">{(['all','attention','up'] as Filter[]).map(f=><button key={f} className={filter===f?'on':''} onClick={()=>setFilter(f)}>{f==='attention'?'Needs attention':f}</button>)}
    <span className="small">Sorted worst-first · {visible.length} of {store.items.length} shown</span></div>}
   <section className="grid">{visible.map(it=>{const h=store.history[it.id]||[];const last=latest(it.id);const d=L.displayState(h);const lat=h.filter(c=>c.latencyMs!=null).map(c=>c.latencyMs!);
    const w=L.weightedUptime(h,Date.now()-864e5,Date.now(),it.intervalMin*60000);
    const stale=last&&Date.now()-last.at>2*it.intervalMin*60000;
    const pts=h.slice(-36);
    return <article className="card mon" key={it.id}><div className="row spread"><span className={'lamp '+d} aria-hidden="true"/><b>{it.name}</b>{it.sample&&<em className="tag">SAMPLE</em>}{stale&&<em className="tag stale">STALE</em>}<span className={'state '+d}>{d}</span></div>
    <p className="mono small">{L.redactUrl(it.url)}</p><p className="small">{it.provider} · owner {it.owner||'—'} · {it.criticality} · every {it.intervalMin}m</p>
    <div className="readouts"><div><span>LATENCY</span><b>{last?.latencyMs??'—'}ms</b></div><div><span>STATUS</span><b>{last?.status??'—'}</b></div><div><span>UPTIME 24H*</span><b>{w.pct??'—'}%</b></div><div><span>COVERAGE</span><b>{w.coverage}%</b></div><div><span>P50/P95</span><b>{L.percentile(lat,50)??'—'}/{L.percentile(lat,95)??'—'}</b></div></div>
    <svg className="spark" viewBox="0 0 200 36" preserveAspectRatio="none" aria-hidden="true">
     <polyline points={pts.map((c,i)=>`${pts.length<2?100:i*200/(pts.length-1)},${c.latencyMs?34-Math.min(32,c.latencyMs/90):34}`).join(' ')}/>
     {pts.map((c,i)=>c.state==='down'||c.state==='degraded'?<circle key={i} cx={pts.length<2?100:i*200/(pts.length-1)} cy={c.latencyMs?34-Math.min(32,c.latencyMs/90):34} r="2.4" className={c.state}/>:null)}
    </svg>
    {last?<p className="small" title={fmt(last.at)}>checked {L.relativeTime(last.at)} ({fmt(last.at)}) · source: device ping · {last.mode}{last.sample?' · SAMPLE':''} {last.error&&<span className="err">· {last.error}</span>}</p>:<p className="small">Never checked — press Check now.</p>}
    <div className="row"><button className="primary" disabled={busy.has(it.id)} onClick={()=>checkOne(it)}>{busy.has(it.id)?'Pinging…':'Check now'}</button>
    <button onClick={()=>startEdit(it)}>Edit</button><button onClick={()=>remove(it)}>Remove</button></div></article>})}</section>
   {store.items.length>0&&!visible.length&&<p className="note">Nothing in this filter — everything is {filter==='up'?'not up yet':'up'}. </p>}
   <p className="note">* Uptime is time-weighted over 24h from this device's own checks, coverage shown; unknown/opaque/throttled (429) excluded, slow/keyword-degraded counts against. CORS-blocked endpoints show reachable-unverified, never fake-up.</p>
  </main>}
  {tab==='presets'&&<main><section className="card"><h2>Statuspage preset directory — known public Statuspage APIs; press Check to verify live from this device (failure reads unknown, never up)</h2>
   <div className="row"><button className="primary" onClick={addStarters}>Add 4 starters (GitHub · Cloudflare · Discord · OpenAI)</button></div>
   {L.PRESETS.map(p=>{const added=store.items.some(i=>i.url===p.url);return <div className="preset" key={p.url}><div><b>{p.name}</b><p className="mono small">{p.url}</p><p className="small">{p.provider} · owner {p.owner} · {p.criticality} · keyword “{p.keyword||'—'}”</p></div><button className="primary" disabled={added} onClick={()=>addPreset(p)}>{added?'Added ✓':'Add'}</button></div>})}
   <p className="note">GitHub API itself is rate-limited (60/hr unauthenticated) — preset uses GitHub Status page API instead.</p></section>
   <section className="card"><h2>Add your integration</h2><p className="note">Public health/status URL only. No secrets, no custom headers v1 — never paste tokens (query tokens are redacted in exports, but don't).</p>
   <div className="form">
   <label>Name<input placeholder="e.g. Stripe status" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
   <label>Provider<input placeholder="e.g. Stripe" value={form.provider} onChange={e=>setForm({...form,provider:e.target.value})}/></label>
   <label>Health URL<input placeholder="https://…/health" value={form.url} onChange={e=>setForm({...form,url:e.target.value})}/></label>
   <label>Owner<input placeholder="team or person" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/></label>
   <label>Keyword in body (GET only)<input placeholder="e.g. ok" value={form.keyword} onChange={e=>setForm({...form,keyword:e.target.value})}/></label>
   <label>Method<select value={form.method} onChange={e=>setForm({...form,method:e.target.value})}><option>GET</option><option>HEAD</option></select></label>
   <label>Expected status<input type="number" min={100} max={599} value={form.expected} onChange={e=>setForm({...form,expected:+e.target.value})}/></label>
   <label>Check every (minutes)<input type="number" min={1} max={1440} value={form.intervalMin} onChange={e=>setForm({...form,intervalMin:+e.target.value})}/></label>
   <label>Slow above (ms)<input type="number" min={0} step={100} value={form.slowMs} onChange={e=>setForm({...form,slowMs:+e.target.value})}/></label>
   <label>Criticality<select value={form.criticality} onChange={e=>setForm({...form,criticality:e.target.value})}><option>critical</option><option>high</option><option>normal</option></select></label>
   <label className="chk"><input type="checkbox" checked={form.allowLocal} onChange={e=>setForm({...form,allowLocal:e.target.checked})}/> Allow localhost/LAN for this monitor</label></div>
   <button className="primary" onClick={addCustom}>{editId?'Save changes':'Add integration'}</button>{editId&&<button onClick={()=>setEditId(null)}>Cancel edit</button>}</section></main>}
  {tab==='incidents'&&<main><section className="card"><h2>Incidents</h2><p>MTTR (closed): <b>{L.mttr(store.incidents)??'—'} min</b> · open: {store.incidents.filter(i=>!i.closedAt).length}</p>
   {store.incidents.slice().sort((a,b)=>b.openedAt-a.openedAt).map(i=><div className="preset" key={i.id}><div><b>{store.items.find(x=>x.id===i.integrationId)?.name||'removed'}</b>{i.sample&&<em className="tag"> SAMPLE</em>}<p className="small">{i.reason}</p><p className="small">{fmt(i.openedAt)} → {i.closedAt?fmt(i.closedAt):'OPEN'} · {dur(i.openedAt,i.closedAt??Date.now())}{i.closedAt?'':' so far'}</p></div><span className={i.closedAt?'state UP':'state DOWN'}>{i.closedAt?'CLOSED':'OPEN'}</span></div>)}
   {!store.incidents.length&&<p>No incidents yet. DOWN opens after 3 consecutive fails (slow/throttled checks in between don't reset the count).</p>}</section></main>}
  {tab==='vault'&&<main><section className="card"><h2>Vault</h2><div className="row wrap">
   <button onClick={()=>dl('integrations.csv',L.toCsv(store.items.map(i=>({...i,url:L.redactUrl(i.url)}))),'text/csv')}>Export CSV (redacted)</button>
   <label className="btn">Import CSV<input type="file" accept=".csv" hidden onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;const items=L.parseCsv(await f.text()).slice(0,20);
    if(store.items.length&&!confirm(`Replace ${store.items.length} current monitors with ${items.length} imported? History is kept only for monitors that stay.`))return;
    setStore(s=>{const ids=new Set(items.map(i=>i.id));const history:Record<string,L.Check[]>={};for(const id of ids)if(s.history[id])history[id]=s.history[id];
     return{...s,items,history,incidents:s.incidents.filter(i=>ids.has(i.integrationId))}});
    setMsg(items.length+' imported (rows failing the URL guard were dropped).')}}/></label>
   <button onClick={()=>dl('integrationpulse-backup.json',JSON.stringify(L.makeBackup(store),null,2),'application/json')}>JSON backup</button>
   <label className="btn">Restore<input type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;
    try{const parsed=L.parseBackup(await f.text());if(!parsed)throw new Error('bad');const next=sanitize({...parsed,auto:store.auto,webhookUrl:store.webhookUrl});if(store.items.length&&!confirm('Replace current data with this backup?'))return;setStore(next);setMsg('Backup restored ('+next.items.length+' monitors).')}catch{setMsg('That file is not a valid IntegrationPulse backup.')}}}/></label>
   <button onClick={()=>window.print()}>Print health report</button>
   <button onClick={loadSamples}>Load samples</button>
   <button onClick={()=>{if(confirm('Clear all monitors, history and incidents on this device?'))setStore(blank)}}>Clear all</button></div>
   <div className="form"><label>Alert webhook URL (optional, http/https, no credentials — payload has monitor/state/time only, never secrets)
   <input placeholder="https://hooks.example.com/…" value={store.webhookUrl||''} onChange={e=>{const v=e.target.value;setStore(s=>({...s,webhookUrl:v}));setMsg(v&&L.validateWebhookUrl(v)?'Webhook: '+L.validateWebhookUrl(v):'')}}/></label></div>
   <p className="note">Background checks: auto-check runs while the app is open and catches up when you return to it. Closed-app/OS background monitoring is not promised (Android background work is delayable, ~15-min minimum) — closed time reads UNKNOWN, never up. Data stays on this device. Alerts fire while app is open (Android notification / web). Honest limit: browser fetch — CORS can block full checks; opaque fallback is labelled reachable-unverified and excluded from uptime. The optional Python companion server in <span className="mono">server/</span> runs the same checks server-side (see its README).</p></section></main>}
  <footer>IntegrationPulse v{L.VERSION} · device-observed health · source: this device · no secrets stored</footer>
 </div>
}
