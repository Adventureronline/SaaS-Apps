import {useMemo,useState} from 'react';
import {parseLogs,findings,parseGrants,diffGrants,exportCsv,SAMPLE_CLOUDTRAIL,SAMPLE_BEFORE,SAMPLE_AFTER,type IamEvent} from './lib';
export default function App(){
 const [tab,setTab]=useState('Scope');const [events,setEvents]=useState<IamEvent[]>(()=>parseLogs(SAMPLE_CLOUDTRAIL));
 const [text,setText]=useState('');const [before,setBefore]=useState(SAMPLE_BEFORE);const [after,setAfter]=useState(SAMPLE_AFTER);const [msg,setMsg]=useState('SAMPLE CloudTrail loaded — paste your real export to audit it. Nothing leaves this device.');
 const finds=useMemo(()=>findings(events),[events]);const diff=useMemo(()=>diffGrants(parseGrants(before),parseGrants(after)),[before,after]);
 const high=finds.filter(f=>f.severity==='HIGH').length;
 const download=(name:string,content:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type:'text/csv'}));a.download=name;a.click()};
 return <div className="app"><header><div className="scope">◎</div><div><h1>GRANTSCOPE</h1><p>Who changed cloud permissions — and did anyone quietly become admin?</p></div>
 <nav>{['Scope','Events','Snapshot Diff','Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
 <div className="ticker">● {events.length} events in scope · {high} HIGH findings · {diff.adminAdded.length} new admin grants in diff · {diff.dormant.length} dormant principals</div>
 <p className="msg">{msg}</p>
 {tab==='Scope'&&<><section className="cards">
  <div className="card danger"><b>{high}</b><span>HIGH findings</span></div>
  <div className="card"><b>{events.length}</b><span>events audited</span></div>
  <div className="card"><b>{diff.added.length}</b><span>grants added (diff)</span></div>
  <div className="card"><b>{diff.dormant.length}</b><span>dormant &gt;90d</span></div></section>
  <section className="panel"><h2>Findings — fix in this order</h2>{finds.length===0?<p>No findings. Import logs to audit.</p>:finds.map((f,i)=><div key={i} className={`finding ${f.severity}`}><strong>{f.severity}</strong> {f.title}<small>{f.why}</small></div>)}</section></>}
 {tab==='Events'&&<section className="panel"><h2>Import IAM change logs</h2>
  <p>AWS CloudTrail JSON (Records), GCP audit log JSON (protoPayload), Azure Activity Log JSON, or CSV time,actor,action,target.</p>
  <textarea value={text} onChange={e=>setText(e.target.value)} placeholder='Paste CloudTrail / GCP / Azure export here…'/>
  <div className="row"><button className="primary" onClick={()=>{const ev=parseLogs(text);setEvents(ev);setMsg(ev.length?`Parsed ${ev.length} events (${ev[0].provider} format detected).`:'No events parsed — check format.');setTab('Scope')}}>Audit logs</button>
  <button onClick={()=>{setEvents(parseLogs(SAMPLE_CLOUDTRAIL));setMsg('SAMPLE CloudTrail loaded.')}}>Load sample</button></div>
  {events.map(e=><div key={e.id} className="event"><span className="prov">{e.provider}</span><div><strong>{e.action}</strong> → {e.target||'—'}<small>{e.time} · {e.actor}</small></div></div>)}</section>}
 {tab==='Snapshot Diff'&&<section className="panel"><h2>Grant snapshot diff</h2><p>Before / after principal,role,lastActive CSV (or JSON). Dormant = no activity &gt;90 days.</p>
  <div className="grid2"><label>Before<textarea value={before} onChange={e=>setBefore(e.target.value)}/></label><label>After<textarea value={after} onChange={e=>setAfter(e.target.value)}/></label></div>
  <h3>Added</h3>{diff.added.map((g,i)=><div key={i} className="finding HIGH">{g.principal} → {g.role}</div>)}
  <h3>Removed</h3>{diff.removed.map((g,i)=><div key={i} className="finding LOW">{g.principal} → {g.role}</div>)}
  <h3>Dormant</h3>{diff.dormant.map((g,i)=><div key={i} className="finding MEDIUM">{g.principal} ({g.role}) last active {g.lastActive}</div>)}</section>}
 {tab==='Data'&&<section className="panel"><h2>Export & honesty</h2>
  <button className="primary" onClick={()=>download('grantscope-audit.csv',exportCsv(events,finds))}>Export audit CSV</button>
  <p>Import-based audit of logs you export — no live cloud account connection in v1, no credentials asked, nothing uploaded. Findings are rules over the events provided; absence in the export is not proof nothing happened.</p>
  <p>Backend: Python FastAPI + PostgreSQL in server/.</p></section>}
 <footer>GrantScope v0.1.0 · local-first · SAMPLE labelled</footer></div>
}
