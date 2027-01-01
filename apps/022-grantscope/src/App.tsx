import {useEffect,useMemo,useState} from 'react';
import {parseLogsReport,parseGrantsReport,realFindings,sampleFindings,diffGrants,exportCsv,exportBackup,importBackup,
 loadState,saveState,sampleState,applyLogImport,applySnapshotImport,applyManualGrant,updateGrant,VERSION,
 type AuditState,type Grant,type ReviewStatus} from './lib';

const download=(name:string,content:string,type='text/csv')=>{const a=document.createElement('a');
 a.href=URL.createObjectURL(new Blob([content],{type}));a.download=name;a.click();URL.revokeObjectURL(a.href)};
const readFile=async(f:File|undefined)=>f?await f.text():'';

export default function App(){
 const [tab,setTab]=useState('Scope');
 const [state,setState]=useState<AuditState>(()=>loadState(localStorage));
 const [text,setText]=useState('');const [beforeText,setBeforeText]=useState('');const [afterText,setAfterText]=useState('');
 const [backupText,setBackupText]=useState('');
 const [msg,setMsg]=useState(()=>state.hasReal?'Your saved audit was restored from this device. Nothing leaves it.'
   :'SAMPLE data loaded (labelled, not counted in totals). Import a real export — sample data clears automatically.');
 useEffect(()=>{saveState(localStorage,state)},[state]);

 const realEvents=useMemo(()=>state.events.filter(e=>!e.sample),[state]);
 const sampleEvents=useMemo(()=>state.events.filter(e=>e.sample),[state]);
 const finds=useMemo(()=>realFindings(state.events),[state]);
 const sFinds=useMemo(()=>sampleFindings(state.events),[state]);
 const realBefore=state.before.filter(g=>!g.sample),realAfter=state.after.filter(g=>!g.sample);
 const diff=useMemo(()=>diffGrants(realBefore,realAfter),[state]); // eslint-disable-line
 const sampleDiff=useMemo(()=>diffGrants(state.before.filter(g=>g.sample),state.after.filter(g=>g.sample)),[state]);
 const high=finds.filter(f=>f.severity==='HIGH').length;
 const hasSample=sampleEvents.length>0||state.before.some(g=>g.sample)||state.after.some(g=>g.sample);

 const reportMsg=(label:string,info:{imported:number;duplicates:number;skipped:number;errors:string[]})=>
  `${label}: ${info.imported} imported${info.duplicates?`, ${info.duplicates} duplicate(s) ignored`:''}`+
  `${info.skipped?`, ${info.skipped} bad row(s) skipped — ${info.errors.slice(0,3).join(' | ')}`:''}.`;
 const importLogs=(raw:string,source:string)=>{
   if(!raw.trim()){setMsg('Nothing to import — paste or choose a file first.');return}
   const r=parseLogsReport(raw,{source});
   if(!r.items.length){setMsg(`No events imported. ${r.skipped} row(s) skipped: ${r.errors.slice(0,3).join(' | ')||'unrecognised format'}`);return}
   const {state:next,info}=applyLogImport(state,r,source);setState(next);
   setMsg(reportMsg(`Logs (${r.items[0].provider} format, source: ${source})`,info)+' Sample data cleared.');setTab('Scope');};
 const importSnapshot=(side:'before'|'after',raw:string,source:string)=>{
   if(!raw.trim()){setMsg('Nothing to import — paste or choose a file first.');return}
   const r=parseGrantsReport(raw,{source});
   if(!r.items.length){setMsg(`No snapshot rows imported. ${r.skipped} row(s) skipped: ${r.errors.slice(0,3).join(' | ')||'unrecognised format'}`);return}
   const {state:next,info}=applySnapshotImport(state,side,r,source);setState(next);
   setMsg(reportMsg(`${side} snapshot (source: ${source})`,info)+' Sample data cleared.');};
 const setFinding=(key:string,patch:Partial<{status:ReviewStatus;note:string}>)=>setState(st=>({...st,
   findingState:{...st.findingState,[key]:{status:st.findingState[key]?.status||'open',note:st.findingState[key]?.note||'',...patch}}}));
 const editGrant=(side:'before'|'after',id:string,patch:Partial<Grant>)=>setState(st=>({...st,[side]:updateGrant(st[side],id,patch)}));
 const removeGrant=(side:'before'|'after',id:string)=>setState(st=>({...st,[side]:st[side].filter(g=>g.id!==id)}));

 const grantRows=(side:'before'|'after',rows:Grant[])=>rows.length===0?<p>No {side} rows yet — import or add one.</p>:
  rows.map(g=><div key={g.id} className="grantrow">
   {g.sample&&<span className="badge">SAMPLE</span>}
   <input aria-label="principal" value={g.principal} disabled={g.sample} onChange={e=>editGrant(side,g.id,{principal:e.target.value})}/>
   <input aria-label="role" value={g.role} disabled={g.sample} onChange={e=>editGrant(side,g.id,{role:e.target.value})}/>
   <input aria-label="last active (blank = unknown)" placeholder="last active / unknown" value={g.lastActive?g.lastActive.slice(0,10):''} disabled={g.sample}
     onChange={e=>editGrant(side,g.id,{lastActive:e.target.value||undefined})}/>
   <select aria-label="status" value={g.status||'open'} disabled={g.sample} onChange={e=>editGrant(side,g.id,{status:e.target.value as ReviewStatus})}>
     <option value="open">open</option><option value="acknowledged">acknowledged</option><option value="resolved">resolved</option></select>
   <input aria-label="note" placeholder="note" value={g.note||''} disabled={g.sample} onChange={e=>editGrant(side,g.id,{note:e.target.value})}/>
   {!g.sample&&<button onClick={()=>removeGrant(side,g.id)}>Delete row</button>}
   <small>{g.kind?`${g.kind} · `:''}source: {g.source||'unknown'} · imported: {g.importedAt?g.importedAt.slice(0,19).replace('T',' '):'unknown'}{!g.lastActive?' · last activity unknown (not dormant)':''}</small>
  </div>);

 return <div className="app"><header><div className="scope">◎</div><div><h1>GRANTSCOPE</h1><p>Who changed cloud permissions — and did anyone quietly become admin?</p></div>
 <nav>{['Scope','Events','Snapshot Diff','Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
 <div className="ticker">● {realEvents.length} real events in scope · {high} HIGH findings (real) · {diff.adminAdded.length} new admin grants in diff · {diff.dormant.length} dormant · {diff.dormantUnknown.length} last-activity unknown{hasSample?' · SAMPLE preview below, not counted':''}</div>
 <p className="msg">{msg}</p>
 {state.lastImport&&<p className="msg">Last import: {state.lastImport.source} at {state.lastImport.importedAt.slice(0,19).replace('T',' ')} — {state.lastImport.imported} imported, {state.lastImport.duplicates} duplicates, {state.lastImport.skipped} skipped{state.lastImport.errors.length?`: ${state.lastImport.errors.slice(0,3).join(' | ')}`:''}</p>}
 {tab==='Scope'&&<><section className="cards">
  <div className="card danger"><b>{high}</b><span>HIGH findings (real)</span></div>
  <div className="card"><b>{realEvents.length}</b><span>real events audited</span></div>
  <div className="card"><b>{diff.added.length}</b><span>grants added (real diff)</span></div>
  <div className="card"><b>{diff.dormant.length}</b><span>dormant &gt;90d ({diff.dormantUnknown.length} unknown)</span></div></section>
  <section className="panel"><h2>Findings — fix in this order</h2>
  {finds.length===0?<p>No real findings yet. Import logs to audit (sample findings below are not counted).</p>:
   finds.map(f=>{const key=`${f.eventId}|${f.title}`;const fs=state.findingState[key];
    return <div key={key} className={`finding ${f.severity}`}><strong>{f.severity}</strong> {f.title}<small>{f.why}</small>
     <div className="row"><select aria-label="finding status" value={fs?.status||'open'} onChange={e=>setFinding(key,{status:e.target.value as ReviewStatus})}>
       <option value="open">open</option><option value="acknowledged">acknowledged</option><option value="resolved">resolved</option></select>
      <input aria-label="finding note" placeholder="note (e.g. ticket #)" value={fs?.note||''} onChange={e=>setFinding(key,{note:e.target.value})}/></div></div>})}
  </section>
  {hasSample&&<section className="panel"><h2><span className="badge">SAMPLE</span> preview — not in totals or exports</h2>
   {sFinds.map((f,i)=><div key={i} className={`finding ${f.severity}`}><span className="badge">SAMPLE</span> <strong>{f.severity}</strong> {f.title}<small>{f.why}</small></div>)}
   <p>Sample diff preview: {sampleDiff.added.length} added · {sampleDiff.adminAdded.length} new admin · {sampleDiff.dormant.length} dormant. First real import clears all sample data, including this diff.</p></section>}
 </>}
 {tab==='Events'&&<section className="panel"><h2>Import IAM change logs</h2>
  <p>AWS CloudTrail JSON (Records), GCP audit log JSON (protoPayload), Azure Activity Log JSON, or CSV time,actor,action,target. Paste or choose a file. Re-importing the same export adds no duplicates. Bad rows are counted and reported, never silently dropped. Secret/credential fields in imports are stripped.</p>
  <textarea value={text} onChange={e=>setText(e.target.value)} placeholder='Paste CloudTrail / GCP / Azure export here…'/>
  <div className="row"><button className="primary" onClick={()=>importLogs(text,'paste')}>Audit pasted logs</button>
   <label className="filebtn">Import log file<input type="file" accept=".json,.csv,.txt,application/json,text/csv" hidden
     onChange={async e=>{const f=e.target.files?.[0];importLogs(await readFile(f),f?`file:${f.name}`:'file');e.target.value=''}}/></label>
   <button onClick={()=>{setState(sampleState());setMsg('SAMPLE data loaded (labelled, not counted). Real data was replaced.')}}>Reset to sample</button></div>
  {state.events.map(e=><div key={e.id} className="event"><span className="prov">{e.provider}</span><div>
   {e.sample&&<span className="badge">SAMPLE</span>} <strong>{e.action}</strong> → {e.target||'unknown target'}
   <small>{e.time||'time unknown'} · {e.actor||'actor unknown'} · source: {e.source||'unknown'} · imported: {e.importedAt?e.importedAt.slice(0,19).replace('T',' '):'unknown'}</small></div></div>)}
 </section>}
 {tab==='Snapshot Diff'&&<section className="panel"><h2>Grant snapshot diff</h2>
  <p>Before / after as principal,role,lastActive CSV or JSON, an AWS IAM credential-report CSV (dormant from password/key last-used dates; missing dates = unknown, never dormant), or AWS get-account-authorization-details JSON (users/groups/roles/policies). Paste or choose a file per side. Rows are editable in place.</p>
  <div className="grid2">
   <div><h3>Before {state.before.some(g=>g.sample)&&<span className="badge">SAMPLE</span>}</h3>
    <textarea value={beforeText} onChange={e=>setBeforeText(e.target.value)} placeholder='Paste before snapshot…'/>
    <div className="row"><button className="primary" onClick={()=>importSnapshot('before',beforeText,'paste')}>Import before (paste)</button>
     <label className="filebtn">Before file<input type="file" accept=".json,.csv,.txt,application/json,text/csv" hidden
       onChange={async e=>{const f=e.target.files?.[0];importSnapshot('before',await readFile(f),f?`file:${f.name}`:'file');e.target.value=''}}/></label>
     <button onClick={()=>{setState(applyManualGrant(state,'before','new-principal','roles/viewer'));setMsg('Row added to before — edit it in place. Sample data cleared.')}}>Add row</button></div>
    {grantRows('before',state.before)}</div>
   <div><h3>After {state.after.some(g=>g.sample)&&<span className="badge">SAMPLE</span>}</h3>
    <textarea value={afterText} onChange={e=>setAfterText(e.target.value)} placeholder='Paste after snapshot…'/>
    <div className="row"><button className="primary" onClick={()=>importSnapshot('after',afterText,'paste')}>Import after (paste)</button>
     <label className="filebtn">After file<input type="file" accept=".json,.csv,.txt,application/json,text/csv" hidden
       onChange={async e=>{const f=e.target.files?.[0];importSnapshot('after',await readFile(f),f?`file:${f.name}`:'file');e.target.value=''}}/></label>
     <button onClick={()=>{setState(applyManualGrant(state,'after','new-principal','roles/viewer'));setMsg('Row added to after — edit it in place. Sample data cleared.')}}>Add row</button></div>
    {grantRows('after',state.after)}</div>
  </div>
  <h3>Added (real)</h3>{diff.added.length===0?<p>None / unknown — import both sides.</p>:diff.added.map((g,i)=><div key={i} className={`finding ${diff.adminAdded.includes(g)?'HIGH':'MEDIUM'}`}>{g.principal} → {g.role}</div>)}
  <h3>Removed (real)</h3>{diff.removed.length===0?<p>None.</p>:diff.removed.map((g,i)=><div key={i} className="finding LOW">{g.principal} → {g.role}</div>)}
  <h3>Dormant &gt;90d (real)</h3>{diff.dormant.length===0?<p>None with known dates.</p>:diff.dormant.map((g,i)=><div key={i} className="finding MEDIUM">{g.principal} ({g.role}) last active {g.lastActive?.slice(0,10)}</div>)}
  <h3>Last activity unknown — not counted dormant</h3>{diff.dormantUnknown.length===0?<p>None.</p>:diff.dormantUnknown.map((g,i)=><div key={i} className="finding">{g.principal} ({g.role}) — unknown</div>)}
 </section>}
 {tab==='Data'&&<section className="panel"><h2>Export, backup & honesty</h2>
  <div className="row">
   <button className="primary" onClick={()=>download('grantscope-audit.csv',exportCsv(state.events,finds,state.findingState))}>Export audit CSV (real only)</button>
   <button onClick={()=>download('grantscope-backup.json',exportBackup(state),'application/json')}>Export backup JSON</button>
   <label className="filebtn">Restore backup file<input type="file" accept=".json,application/json" hidden
     onChange={async e=>{const f=e.target.files?.[0];try{setState(importBackup(await readFile(f)));setMsg('Backup restored.')}catch(err:any){setMsg(`Restore failed: ${err.message}`)}e.target.value=''}}/></label>
   <button onClick={()=>{setState(sampleState());setMsg('Cleared back to SAMPLE data.')}}>Clear real data</button>
  </div>
  <textarea value={backupText} onChange={e=>setBackupText(e.target.value)} placeholder='…or paste a GrantScope backup JSON here to restore'/>
  <div className="row"><button onClick={()=>{try{setState(importBackup(backupText));setMsg('Backup restored.')}catch(err:any){setMsg(`Restore failed: ${err.message}`)}}}>Restore pasted backup</button></div>
  <p>Your audit (events, snapshots, finding status/notes) is saved on this device only and restored on reload. Exports contain real data only — sample rows are excluded, and secret/credential fields are stripped on import and never exported.</p>
  <p>Import-based audit of logs you export — no live cloud account connection, no credentials asked, nothing uploaded. Findings are rules over the events provided; absence in the export is not proof nothing happened, and unknown dates/actors stay unknown.</p>
  <p>Backend: Python FastAPI + PostgreSQL in server/ (same removal-safe findings rules).</p></section>}
 <footer>GrantScope v{VERSION} · local-first · SAMPLE labelled &amp; excluded from totals/exports</footer></div>
}
