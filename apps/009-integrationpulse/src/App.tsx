import{useEffect,useMemo,useRef,useState}from'react';
import{LocalNotifications}from'@capacitor/local-notifications';
import* as L from'./lib';
type Tab='board'|'presets'|'incidents'|'vault';
const KEY='integrationpulse-v1';
interface Store{items:L.Integration[];history:Record<string,L.Check[]>;incidents:L.Incident[];auto:boolean}
const blank:Store={items:[],history:{},incidents:[],auto:false};
function load():Store{try{return{...blank,...JSON.parse(localStorage.getItem(KEY)||'{}')}}catch{return blank}}
const fmt=(t?:number)=>t?new Date(t).toLocaleString():'—';
async function notify(title:string,body:string){try{const p=await LocalNotifications.requestPermissions();if(p.display==='granted')await LocalNotifications.schedule({notifications:[{id:Date.now()%100000,title,body}]});return}catch{} if('Notification'in window&&Notification.permission==='granted')new Notification(title,{body})}
export default function App(){
 const[store,setStore]=useState<Store>(load);const[tab,setTab]=useState<Tab>('board');const[busy,setBusy]=useState('');const[msg,setMsg]=useState('');
 const[form,setForm]=useState({name:'',provider:'',url:'https://',owner:'',keyword:'',method:'GET',expected:200,allowLocal:false});
 const running=useRef<Set<string>>(new Set());
 useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(store))},[store]);
 useEffect(()=>{if(new URLSearchParams(location.search).has('samples')&&!store.items.length){const s=L.samples();setStore({items:s.items,history:s.history,incidents:s.incidents,auto:false})}},[]);
 const latest=(id:string)=>store.history[id]?.[store.history[id].length-1];
 const counts=useMemo(()=>{const d=store.items.map(i=>L.displayState(store.history[i.id]||[]));return{up:d.filter(x=>x==='UP').length,down:d.filter(x=>x==='DOWN').length,suspect:d.filter(x=>['SUSPECT','RECOVERING','DEGRADED'].includes(x)).length,unknown:d.filter(x=>x==='UNKNOWN').length}},[store]);
 async function checkOne(it:L.Integration){
  if(running.current.has(it.id))return; running.current.add(it.id); setBusy(it.id);
  const t0=performance.now();let check:L.Check;
  const ctl=new AbortController();const timer=setTimeout(()=>ctl.abort(),Math.min(20000,it.timeoutMs||10000));
  try{
   const r=await fetch(it.url,{method:it.method,signal:ctl.signal,cache:'no-store'});
   let body=''; if(it.method==='GET'&&it.keyword){body=(await r.text()).slice(0,65536)}
   const lat=Math.round(performance.now()-t0);
   if(r.status===429)check={at:Date.now(),state:'degraded',latencyMs:lat,status:429,error:'throttled (429) — not counted down',mode:'full'};
   else if(it.method==='HEAD'&&r.status===405)check={at:Date.now(),state:'degraded',latencyMs:lat,status:405,error:'HEAD not allowed (405) — switch to GET',mode:'full'};
   else{const c=L.classify(r.status,it.expected,lat,it.slowMs,!it.keyword||body.includes(it.keyword));check={at:Date.now(),state:c.state,latencyMs:lat,status:r.status,error:c.error,mode:'full'}}
  }catch(e){
   // opaque fallback: reachable-only, excluded from uptime
   try{await fetch(it.url,{method:it.method,mode:'no-cors',cache:'no-store'});check={at:Date.now(),state:'unknown',latencyMs:Math.round(performance.now()-t0),status:null,error:'reachable-unverified (CORS opaque) — excluded from uptime',mode:'reachable-only'}}
   catch{check={at:Date.now(),state:'down',latencyMs:null,status:null,error:L.errorClass(e,ctl.signal.aborted),mode:'full'}}
  }finally{clearTimeout(timer);running.current.delete(it.id);setBusy('')}
  setStore(s=>{const hist=[...(s.history[it.id]||[]),check].slice(-200);const before=L.displayState(s.history[it.id]||[]);const after=L.displayState(hist);
   let incidents=s.incidents;
   if(after==='DOWN'&&before!=='DOWN'){incidents=L.applyCheck(undefined,{...check,state:'down'},incidents,it.id);notify('Integration DOWN',`${it.name}: ${check.error}`)}
   if(after==='UP'&&['DOWN','RECOVERING'].includes(before)){incidents=L.applyCheck('down',{...check,state:'up'},incidents,it.id);notify('Integration recovered',it.name)}
   return{...s,history:{...s.history,[it.id]:hist},incidents}});
 }
 async function checkAll(){const q=[...store.items];const workers=Array.from({length:4},async()=>{while(q.length){const it=q.shift()!;await new Promise(r=>setTimeout(r,Math.random()*400));await checkOne(it)}});await Promise.all(workers);setMsg('Check complete — results are device-observed just now.')}
 useEffect(()=>{if(!store.auto)return;const t=setInterval(()=>{checkAll()},60000);return()=>clearInterval(t)},[store.auto,store.items.length]);
 function addPreset(p:Omit<L.Integration,'id'>){if(store.items.length>=20)return setMsg('Max 20 monitors v1.');if(store.items.some(i=>i.url===p.url))return setMsg('Already added.');setStore(s=>({...s,items:[...s.items,{...p,id:Math.random().toString(36).slice(2)}]}));setMsg(p.name+' added — press Check now.')}
 function addCustom(){const err=L.validateUrl(form.url,form.allowLocal);if(err)return setMsg(err);if(store.items.length>=20)return setMsg('Max 20 monitors.');
  setStore(s=>({...s,items:[...s.items,{id:Math.random().toString(36).slice(2),name:form.name||form.provider||'Integration',provider:form.provider,url:form.url,method:form.method as 'GET'|'HEAD',expected:+form.expected||200,keyword:form.method==='GET'?form.keyword:'',timeoutMs:10000,intervalMin:5,owner:form.owner,criticality:'high',slowMs:2000}]}));setMsg('Added. No secrets stored — public health endpoints only.')}
 const dl=(name:string,text:string,type='text/plain')=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click()};
 return <div className="app">
  <header><div className="logo">∿</div><div><h1>INTEGRATIONPULSE</h1><p>Which integration is down, slow, or erroring — right now, from this device?</p></div>
  <nav>{(['board','presets','incidents','vault'] as Tab[]).map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  {msg&&<div className="msg">{msg}</div>}
  {tab==='board'&&<main>
   <section className="hero"><div className="pulse"><svg viewBox="0 0 600 80" preserveAspectRatio="none"><polyline points="0,40 120,40 150,10 180,70 210,40 330,40 360,5 390,75 420,40 600,40"/></svg></div>
   <div className="stats"><div><b className="g">{counts.up}</b><span>UP</span></div><div><b className="a">{counts.suspect}</b><span>SUSPECT / DEGRADED</span></div><div><b className="r">{counts.down}</b><span>DOWN</span></div><div><b>{counts.unknown}</b><span>UNKNOWN</span></div></div>
   <div className="row"><button className="primary" onClick={checkAll} disabled={!store.items.length}>▶ Check all live</button>
   <label className="chk"><input type="checkbox" checked={store.auto} onChange={e=>setStore(s=>({...s,auto:e.target.checked}))}/> Auto-check every 60s while app open</label></div>
   <p className="note">First app in the series that actually pings live endpoints from your device. No background monitoring when closed (v1) — sleep/closed time is UNKNOWN, never counted as up. 3 fails = DOWN, 2 successes = recovered.</p></section>
   {!store.items.length&&<section className="card empty"><h2>The scope is flat.</h2><p>Add a preset (GitHub, Cloudflare…) or your own public health URL, then Check all.</p><div className="row"><button className="primary" onClick={()=>setTab('presets')}>Add preset</button><button onClick={()=>{const s=L.samples();setStore({items:s.items,history:s.history,incidents:s.incidents,auto:false});setMsg('Sample data loaded — labelled SAMPLE, not real checks.')}}>Load samples</button></div></section>}
   <section className="grid">{store.items.map(it=>{const h=store.history[it.id]||[];const last=latest(it.id);const d=L.displayState(h);const lat=h.filter(c=>c.latencyMs).map(c=>c.latencyMs!);
    const w=L.weightedUptime(h,Date.now()-7*864e5,Date.now(),it.intervalMin*60000);
    return <article className="card mon" key={it.id}><div className="row spread"><span className={'lamp '+d}/><b>{it.name}</b>{it.sample&&<em className="tag">SAMPLE</em>}<span className={'state '+d}>{d}</span></div>
    <p className="mono small">{L.redactUrl(it.url)}</p><p className="small">{it.provider} · owner {it.owner||'—'} · {it.criticality}</p>
    <div className="readouts"><div><span>LATENCY</span><b>{last?.latencyMs??'—'}ms</b></div><div><span>STATUS</span><b>{last?.status??'—'}</b></div><div><span>UPTIME 7D*</span><b>{w.pct??'—'}%</b></div><div><span>COVERAGE</span><b>{w.coverage}%</b></div><div><span>P50/P95</span><b>{L.percentile(lat,50)??'—'}/{L.percentile(lat,95)??'—'}</b></div></div>
    <svg className="spark" viewBox="0 0 200 36" preserveAspectRatio="none"><polyline points={h.slice(-24).map((c,i)=>`${i*8.7},${c.latencyMs?34-Math.min(32,c.latencyMs/90):34}`).join(' ')}/></svg>
    {last&&<p className="small">{fmt(last.at)} · {last.mode}{last.sample?' · SAMPLE':''} {last.error&&<span className="err">· {last.error}</span>}</p>}
    <div className="row"><button className="primary" disabled={busy===it.id} onClick={()=>checkOne(it)}>{busy===it.id?'Pinging…':'Check now'}</button>
    <button onClick={()=>setStore(s=>({...s,items:s.items.filter(x=>x.id!==it.id)}))}>Remove</button></div></article>})}</section>
   <p className="note">* Uptime is time-weighted from this device's own checks, coverage shown; unknown/opaque excluded. CORS-blocked endpoints show reachable-unverified, never fake-up.</p>
  </main>}
  {tab==='presets'&&<main><section className="card"><h2>Preset catalog — verified live, CORS-friendly</h2>
   {L.PRESETS.map(p=><div className="preset" key={p.url}><div><b>{p.name}</b><p className="mono small">{p.url}</p></div><button className="primary" onClick={()=>addPreset(p)}>Add</button></div>)}
   <p className="note">GitHub API itself is rate-limited (60/hr unauthenticated) — preset uses GitHub Status page API instead.</p></section>
   <section className="card"><h2>Add your integration</h2><p className="note">Public health/status URL only. No secrets, no custom headers v1 — never paste tokens (query tokens are redacted in exports, but don't).</p>
   <div className="form"><input placeholder="Name e.g. Stripe" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/>
   <input placeholder="Provider" value={form.provider} onChange={e=>setForm({...form,provider:e.target.value})}/>
   <input placeholder="https://…/health" value={form.url} onChange={e=>setForm({...form,url:e.target.value})}/>
   <input placeholder="Owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/>
   <input placeholder="Keyword in body (GET only)" value={form.keyword} onChange={e=>setForm({...form,keyword:e.target.value})}/>
   <select value={form.method} onChange={e=>setForm({...form,method:e.target.value})}><option>GET</option><option>HEAD</option></select>
   <input type="number" value={form.expected} onChange={e=>setForm({...form,expected:+e.target.value})}/>
   <label className="chk"><input type="checkbox" checked={form.allowLocal} onChange={e=>setForm({...form,allowLocal:e.target.checked})}/> Allow localhost/LAN for this monitor</label></div>
   <button className="primary" onClick={addCustom}>Add integration</button></section></main>}
  {tab==='incidents'&&<main><section className="card"><h2>Incidents</h2><p>MTTR (closed): <b>{L.mttr(store.incidents)??'—'} min</b> · open: {store.incidents.filter(i=>!i.closedAt).length}</p>
   {store.incidents.slice().reverse().map(i=><div className="preset" key={i.id}><div><b>{store.items.find(x=>x.id===i.integrationId)?.name||'removed'}</b><p className="small">{i.reason}</p><p className="small">{fmt(i.openedAt)} → {i.closedAt?fmt(i.closedAt):'OPEN'}</p></div><span className={i.closedAt?'state UP':'state DOWN'}>{i.closedAt?'CLOSED':'OPEN'}</span></div>)}
   {!store.incidents.length&&<p>No incidents yet. DOWN opens after 3 consecutive fails.</p>}</section></main>}
  {tab==='vault'&&<main><section className="card"><h2>Vault</h2><div className="row wrap">
   <button onClick={()=>dl('integrations.csv',L.toCsv(store.items.map(i=>({...i,url:L.redactUrl(i.url)}))),'text/csv')}>Export CSV (redacted)</button>
   <label className="btn">Import CSV<input type="file" accept=".csv" hidden onChange={async e=>{const f=e.target.files?.[0];if(f){const items=L.parseCsv(await f.text()).slice(0,20);setStore(s=>({...s,items}));setMsg(items.length+' imported')}}}/></label>
   <button onClick={()=>dl('integrationpulse-backup.json',JSON.stringify(store,null,2),'application/json')}>JSON backup</button>
   <label className="btn">Restore<input type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];if(f)setStore({...blank,...JSON.parse(await f.text())})}}/></label>
   <button onClick={()=>window.print()}>Print health report</button>
   <button onClick={()=>{const s=L.samples();setStore({items:s.items,history:s.history,incidents:s.incidents,auto:false})}}>Load samples</button>
   <button onClick={()=>setStore(blank)}>Clear all</button></div>
   <p className="note">Data stays on this device. Alerts fire while app is open (Android notification / web). Honest limit: browser fetch — CORS can block full checks; opaque fallback is labelled reachable-unverified and excluded from uptime.</p></section></main>}
  <footer>IntegrationPulse · device-observed health · no secrets stored</footer>
 </div>
}
