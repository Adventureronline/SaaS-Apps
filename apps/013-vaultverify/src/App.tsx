import {useEffect,useMemo,useRef,useState} from 'react';
import {Job,Drill,coverage,parseCsv,exportCsv,sampleJobs,sampleDrills,checklist,sha256Hex,uid} from './lib';
const load=(k:string,f:any)=>{try{return JSON.parse(localStorage.getItem(k)||'')||f}catch{return f}};
export default function App(){
 const [jobs,setJobs]=useState<Job[]>(()=>load('vv-jobs',sampleJobs));
 const [drills,setDrills]=useState<Drill[]>(()=>load('vv-drills',sampleDrills));
 const [tab,setTab]=useState('Vault'); const [form,setForm]=useState({name:'',source:'',owner:'',schedule:'daily 02:00',retentionDays:30,rtoTargetMin:240,rpoTargetMin:1440});
 const [drill,setDrill]=useState({jobId:'',result:'pass' as Drill['result'],rtoActualMin:60,rpoActualMin:720,checksumOk:'yes',notes:''});
 const [checks,setChecks]=useState<boolean[]>(checklist.map(()=>false)); const [timer,setTimer]=useState<number|null>(null); const [elapsed,setElapsed]=useState(0);
 const [hash,setHash]=useState(''); const [expected,setExpected]=useState(''); const [msg,setMsg]=useState('');
 useEffect(()=>{localStorage.setItem('vv-jobs',JSON.stringify(jobs))},[jobs]);
 useEffect(()=>{localStorage.setItem('vv-drills',JSON.stringify(drills))},[drills]);
 useEffect(()=>{if(timer===null)return;const i=setInterval(()=>setElapsed(Math.floor((Date.now()-timer)/1000)),1000);return()=>clearInterval(i)},[timer]);
 const cov=useMemo(()=>coverage(jobs,drills),[jobs,drills]);
 const download=(name:string,text:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv'}));a.download=name;a.click();};
 const onFile=async(f:File)=>{setHash(await sha256Hex(await f.arrayBuffer()));setMsg(`Hashed ${f.name} (${f.size} bytes) locally — file never uploaded.`);};
 return <div className="wrap">
  <header><div className="logo">◉</div><div><h1>VAULTVERIFY</h1><p>Backups claim success — can you actually restore?</p></div>
   <nav>{['Vault','Drills','Checksum','Vault Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  <div className="stripe"/>
  <p className="honest"><b>Honest limit:</b> no cloud backup integration in v1 — evidence is manual/imported. A green backup job is not a restore. Only a timed drill with checksum proof counts as verified.</p>
  {tab==='Vault'&&<><section className="stats">
    <div className="stat brass"><b>{cov.pct}%</b><span>restore-verified ({cov.verified}/{cov.total} jobs)</span></div>
    <div className="stat red"><b>{cov.findings.length}</b><span>coverage findings</span></div>
    <div className="stat"><b>{cov.rows.filter(r=>!r.last||r.untestedDays>30).length}</b><span>untested &gt;30d / never</span></div>
    <div className="stat"><b>{drills.length}</b><span>drills recorded</span></div></section>
   <section className="card"><h2>Register a backup job</h2><div className="grid">
    {(['name','source','owner','schedule'] as const).map(k=><input key={k} placeholder={k} value={form[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/>)}
    <label>Retention days<input type="number" value={form.retentionDays} onChange={e=>setForm({...form,retentionDays:+e.target.value})}/></label>
    <label>RTO target min<input type="number" value={form.rtoTargetMin} onChange={e=>setForm({...form,rtoTargetMin:+e.target.value})}/></label>
    <label>RPO target min<input type="number" value={form.rpoTargetMin} onChange={e=>setForm({...form,rpoTargetMin:+e.target.value})}/></label>
    <button className="primary" onClick={()=>{if(!form.name)return;setJobs([...jobs,{id:uid(),...form,lastSuccess:new Date().toISOString().slice(0,10)}]);setForm({...form,name:'',source:''});}}>Add job</button></div>
    <label className="file">Import jobs CSV<input type="file" accept=".csv" onChange={async e=>{const f=e.target.files?.[0];if(f){const j=parseCsv(await f.text());setJobs([...jobs,...j]);setMsg(`Imported ${j.length} jobs.`);}}}/></label> {msg}</section>
   <section className="jobs">{cov.rows.map(r=><article key={r.job.id} className="job">
     <div className="seal">{r.verified?'✓ VERIFIED':'⚠ GAP'}</div>
     <h3>{r.job.name} {r.job.sample&&<em>SAMPLE</em>}</h3>
     <p>{r.job.source} · {r.job.schedule} · retention {r.job.retentionDays}d · owner {r.job.owner||'—'}</p>
     <p>Last backup success {r.job.lastSuccess} · last drill {r.last?`${r.last.date} (${r.last.result})`:'never'}</p>
     {r.last&&<p>RTO actual {r.last.rtoActualMin}m / target {r.job.rtoTargetMin}m · RPO actual {r.last.rpoActualMin}m / target {r.job.rpoTargetMin}m · checksum {r.last.checksumOk===null?'not checked':r.last.checksumOk?'✓':'✗ MISMATCH'}</p>}
     {r.gaps.map(g=><p key={g} className="gap">⚠ {g}</p>)}
     <button onClick={()=>setJobs(jobs.filter(j=>j.id!==r.job.id))}>Remove</button></article>)}</section></>}
  {tab==='Drills'&&<section className="card"><h2>Restore drill</h2>
    <div className="timer"><b>{String(Math.floor(elapsed/60)).padStart(2,'0')}:{String(elapsed%60).padStart(2,'0')}</b>
    <button className="primary" onClick={()=>{setTimer(Date.now());setElapsed(0);}}>Start RTO timer</button>
    <button onClick={()=>{setDrill({...drill,rtoActualMin:Math.max(1,Math.round(elapsed/60))});setTimer(null);}}>Stop → use as RTO</button></div>
    {checklist.map((c,i)=><label key={c} className="check"><input type="checkbox" checked={checks[i]} onChange={()=>setChecks(checks.map((x,j)=>j===i?!x:x))}/> {c}</label>)}
    <div className="grid"><select value={drill.jobId} onChange={e=>setDrill({...drill,jobId:e.target.value})}><option value="">Select job…</option>{jobs.map(j=><option key={j.id} value={j.id}>{j.name}</option>)}</select>
    <select value={drill.result} onChange={e=>setDrill({...drill,result:e.target.value as Drill['result']})}><option>pass</option><option>partial</option><option>fail</option></select>
    <label>RTO actual min<input type="number" value={drill.rtoActualMin} onChange={e=>setDrill({...drill,rtoActualMin:+e.target.value})}/></label>
    <label>RPO actual min<input type="number" value={drill.rpoActualMin} onChange={e=>setDrill({...drill,rpoActualMin:+e.target.value})}/></label>
    <select value={drill.checksumOk} onChange={e=>setDrill({...drill,checksumOk:e.target.value})}><option value="yes">checksum ✓</option><option value="no">checksum ✗</option><option value="na">not checked</option></select>
    <input placeholder="notes / evidence" value={drill.notes} onChange={e=>setDrill({...drill,notes:e.target.value})}/>
    <button className="primary" onClick={()=>{if(!drill.jobId)return;setDrills([{id:uid(),jobId:drill.jobId,date:new Date().toISOString().slice(0,10),result:drill.result,rtoActualMin:drill.rtoActualMin,rpoActualMin:drill.rpoActualMin,checksumOk:drill.checksumOk==='na'?null:drill.checksumOk==='yes',notes:drill.notes},...drills]);setMsg('Drill recorded.');}}>Record drill</button></div>{msg}
    <h3>Drill history</h3>{drills.map(d=><p key={d.id} className="row">{d.date} · {jobs.find(j=>j.id===d.jobId)?.name||d.jobId} · <b>{d.result}</b> · RTO {d.rtoActualMin}m · RPO {d.rpoActualMin}m · {d.notes}</p>)}</section>}
  {tab==='Checksum'&&<section className="card"><h2>Checksum verify (real SHA-256, on-device)</h2>
    <label className="file">Choose backup file<input type="file" onChange={e=>e.target.files?.[0]&&onFile(e.target.files[0])}/></label>
    {hash&&<p className="mono">{hash}</p>}
    <input placeholder="expected hash from backup manifest" value={expected} onChange={e=>setExpected(e.target.value.trim().toLowerCase())} style={{width:'100%'}}/>
    {hash&&expected&&<p className={hash===expected?'ok':'gap'}>{hash===expected?'✓ MATCH — file is intact':'✗ MISMATCH — do not trust this backup'}</p>}
    <p>{msg}</p><p>Python companion does the same server-side: <code>POST /hash</code> (see server/README).</p></section>}
  {tab==='Vault Data'&&<section className="card"><h2>Vault data & audit</h2>
    <button className="primary" onClick={()=>download('vaultverify-audit.csv',exportCsv(jobs,drills))}>Export audit CSV</button>{' '}
    <button onClick={()=>window.print()}>Print audit report</button>{' '}
    <button onClick={()=>download('vaultverify-backup.json',JSON.stringify({jobs,drills},null,2))}>JSON backup</button>
    <label className="file">Restore JSON<input type="file" accept=".json" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;const j=JSON.parse(await f.text());setJobs(j.jobs||[]);setDrills(j.drills||[]);}}/></label>
    <div className="print"><h3>Audit summary — {new Date().toISOString().slice(0,10)}</h3>
    <p>{cov.verified}/{cov.total} jobs restore-verified ({cov.pct}%). Findings: {cov.findings.length}. Evidence manual/imported; no cloud integration v1.</p>
    {cov.findings.map((f,i)=><p key={i}>⚠ {f.job}: {f.gap}</p>)}</div></section>}
  <footer>VaultVerify · React+TS · Tauri/Capacitor · Python FastAPI + PostgreSQL/SQLite + Docker companion · local-first</footer>
 </div>;
}
