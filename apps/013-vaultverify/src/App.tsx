import {useEffect,useMemo,useState} from 'react';
import {Job,Drill,coverage,parseCsvDetailed,exportCsv,makeSampleJobs,makeSampleDrills,refreshSampleDates,checklist,sha256Hex,uid,validateJobInput,validateDrillInput,validateImportedData,humanMinutes,relativeDays,formatBytes,formatElapsed,elapsedToRtoMin,normalizeHash,isSha256Hex,localDateISO,LIMITS} from './lib';

function loadInitial():{jobs:Job[];drills:Drill[]}{
  try{
    const j=JSON.parse(localStorage.getItem('vv-jobs')||'null');
    const d=JSON.parse(localStorage.getItem('vv-drills')||'null');
    if(Array.isArray(j)&&Array.isArray(d))return refreshSampleDates(j,d);
  }catch{/* corrupted storage → fall back to labelled sample */}
  return {jobs:makeSampleJobs(),drills:makeSampleDrills()};
}
type Msg={kind:'ok'|'err';text:string}|null;

export default function App(){
  const [initial]=useState(loadInitial);
  const [jobs,setJobs]=useState<Job[]>(initial.jobs);
  const [drills,setDrills]=useState<Drill[]>(initial.drills);
  const [tab,setTab]=useState('Vault');
  const [msg,setMsg]=useState<Msg>(null);
  const [form,setForm]=useState({name:'',source:'',owner:'',schedule:'daily 02:00',retentionDays:30,rtoTargetMin:240,rpoTargetMin:1440,lastSuccess:localDateISO()});
  const [drill,setDrill]=useState({jobId:'',result:'pass' as Drill['result'],rtoActualMin:60,rpoActualMin:720,checksumOk:'yes',notes:''});
  const [checks,setChecks]=useState<boolean[]>(checklist.map(()=>false));
  // Drill timer: accumulated seconds + running-since timestamp, so pause/resume
  // and stopping between 1s ticks are both exact (no fabricated 1-minute RTO).
  const [accum,setAccum]=useState(0);const [runningSince,setRunningSince]=useState<number|null>(null);const [tick,setTick]=useState(0);
  const elapsed=accum+(runningSince?Math.floor((Date.now()-runningSince)/1000):0);
  useEffect(()=>{if(runningSince===null)return;const i=setInterval(()=>setTick(t=>t+1),250);return()=>clearInterval(i);},[runningSince]);
  void tick;
  const [hash,setHash]=useState('');const [hashFile,setHashFile]=useState<{name:string;size:number}|null>(null);
  const [hashing,setHashing]=useState(false);const [expected,setExpected]=useState('');
  useEffect(()=>{try{localStorage.setItem('vv-jobs',JSON.stringify(jobs));}catch{/* storage full/blocked */}},[jobs]);
  useEffect(()=>{try{localStorage.setItem('vv-drills',JSON.stringify(drills));}catch{/* storage full/blocked */}},[drills]);
  const cov=useMemo(()=>coverage(jobs,drills),[jobs,drills]);
  const hasSample=jobs.some(j=>j.sample)||drills.some(d=>d.sample);
  const say=(text:string)=>setMsg({kind:'ok',text});
  const fail=(text:string)=>setMsg({kind:'err',text});
  const download=(name:string,text:string,type='text/csv')=>{
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  };
  const addJob=()=>{
    const errs=validateJobInput(form,jobs);
    if(errs.length)return fail(errs.join(' '));
    setJobs([...jobs,{id:uid(),name:form.name.trim(),source:form.source.trim(),owner:form.owner.trim(),schedule:form.schedule.trim()||'daily',retentionDays:Math.round(form.retentionDays),rtoTargetMin:Math.round(form.rtoTargetMin),rpoTargetMin:Math.round(form.rpoTargetMin),lastSuccess:form.lastSuccess||localDateISO()}]);
    setForm({...form,name:'',source:'',owner:''});say(`Job “${form.name.trim()}” registered — it counts as a gap until a drill passes.`);
  };
  const removeJob=(j:Job)=>{
    const n=drills.filter(d=>d.jobId===j.id).length;
    if(!window.confirm(`Remove “${j.name}”${n?` and its ${n} drill record${n>1?'s':''}`:''}? This cannot be undone.`))return;
    setJobs(jobs.filter(x=>x.id!==j.id));setDrills(drills.filter(d=>d.jobId!==j.id));
    if(drill.jobId===j.id)setDrill({...drill,jobId:''});
    say(`Removed “${j.name}”.`);
  };
  const clearSample=()=>{
    const keepJobs=jobs.filter(j=>!j.sample);const keepIds=new Set(keepJobs.map(j=>j.id));
    setJobs(keepJobs);setDrills(drills.filter(d=>!d.sample&&keepIds.has(d.jobId)));
    say('Sample data cleared — the vault now holds only your real jobs.');
  };
  const resetSample=()=>{setJobs(makeSampleJobs());setDrills(makeSampleDrills());say('Sample data reset (dates are relative to today).');};
  const stopTimerToRto=()=>{
    if(runningSince===null&&accum===0)return fail('Timer has not run yet — start it when the restore begins, then stop it when the system is usable.');
    const sec=elapsed;setAccum(0);setRunningSince(null);
    setDrill(d=>({...d,rtoActualMin:elapsedToRtoMin(sec)}));
    say(`Timer stopped at ${formatElapsed(sec)} → RTO actual set to ${elapsedToRtoMin(sec)} min (rounded up).`);
  };
  const recordDrill=()=>{
    const errs=validateDrillInput(drill,jobs);
    if(drill.result==='pass'&&checks.some(c=>!c))errs.push(`A passing drill needs the full checklist (${checks.filter(Boolean).length}/${checklist.length} done) — finish it, or record partial/fail honestly.`);
    if(runningSince!==null)errs.push('Timer is still running — stop it first so the RTO is real.');
    if(errs.length)return fail(errs.join(' '));
    const job=jobs.find(j=>j.id===drill.jobId)!;
    setDrills([{id:uid(),jobId:drill.jobId,date:localDateISO(),result:drill.result,rtoActualMin:Math.round(drill.rtoActualMin),rpoActualMin:Math.round(drill.rpoActualMin),checksumOk:drill.checksumOk==='na'?null:drill.checksumOk==='yes',notes:drill.notes.trim()},...drills]);
    setChecks(checklist.map(()=>false));setDrill({...drill,notes:''});
    say(`Drill recorded for “${job.name}” (${drill.result}). Coverage updated on the Vault tab.`);
  };
  const onHashFile=async(f:File)=>{
    setHashing(true);setHash('');setHashFile({name:f.name,size:f.size});
    try{
      setHash(await sha256Hex(await f.arrayBuffer()));
      say(`Hashed ${f.name} (${formatBytes(f.size)}) locally — the file never left this device.${f.size>512*1024*1024?' Note: very large files are loaded into memory to hash in the browser; the Python companion streams instead.':''}`);
    }catch(e){fail(`Could not hash that file: ${e instanceof Error?e.message:String(e)}`);}
    finally{setHashing(false);}
  };
  const expectedNorm=normalizeHash(expected);
  const expectedState=!expectedNorm?'none':!isSha256Hex(expectedNorm)?'invalid':hash?(hash===expectedNorm?'match':'mismatch'):'waiting';
  const bar=(actual:number,target:number)=>(
    <div className="bar" role="img" aria-label={`${actual} of ${target} minutes`}>
      <span className={actual>target?'over':''} style={{width:`${Math.min(100,target>0?actual/target*100:100)}%`}}/>
    </div>);

  return <div className="wrap">
    <header><div className="logo" aria-hidden="true">◉</div>
      <div><h1>VAULTVERIFY</h1><p>Backups claim success — can you actually restore?</p></div>
      <nav aria-label="Sections">{['Vault','Drills','Checksum','Vault Data'].map(t=>
        <button key={t} className={tab===t?'on':''} aria-pressed={tab===t} onClick={()=>{setTab(t);setMsg(null);}}>{t}</button>)}</nav>
    </header>
    <div className="stripe" aria-hidden="true"/>
    <p className="honest"><b>Honest limit:</b> no cloud backup integration in v1 — evidence is manual/imported. A green backup job is not a restore. Only a recent, passing drill with checksum proof counts as verified.</p>
    {hasSample&&<div className="samplebar"><span><b>SAMPLE data</b> is in this vault (tagged SAMPLE, dates refresh relative to today). It is not your real backup evidence.</span>
      <span className="sampleactions"><button onClick={clearSample}>Clear sample data</button><button onClick={resetSample}>Reset sample</button></span></div>}
    {msg&&<p className={msg.kind==='err'?'msg err':'msg okmsg'} role="status">{msg.text}</p>}

    {tab==='Vault'&&<>
      <section className="stats">
        <div className="stat brass"><b>{jobs.length?`${cov.pct}%`:'—'}</b><span>restore-verified ({cov.verified}/{cov.total} jobs)</span>
          <div className="bar big"><span style={{width:`${cov.pct}%`}}/></div></div>
        <div className="stat red"><b>{cov.findings.length}</b><span>coverage findings</span></div>
        <div className="stat"><b>{cov.rows.filter(r=>!r.last||(r.untestedDays??0)>30).length}</b><span>untested &gt;30d / never</span></div>
        <div className="stat"><b>{drills.length}</b><span>drills recorded{hasSample?' (incl. SAMPLE)':''}</span></div>
      </section>

      <section className="card"><h2>Register a backup job</h2>
        <div className="grid">
          <label>Job name *<input placeholder="Postgres prod nightly" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
          <label>Source / system *<input placeholder="db-prod-1" value={form.source} onChange={e=>setForm({...form,source:e.target.value})}/></label>
          <label>Owner<input placeholder="Platform" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/></label>
          <label>Schedule<input placeholder="daily 02:00 / weekly" value={form.schedule} onChange={e=>setForm({...form,schedule:e.target.value})}/></label>
          <label>Last backup success<input type="date" max={localDateISO()} value={form.lastSuccess} onChange={e=>setForm({...form,lastSuccess:e.target.value})}/></label>
          <label>Retention days<input type="number" min={LIMITS.retentionDays[0]} max={LIMITS.retentionDays[1]} value={form.retentionDays} onChange={e=>setForm({...form,retentionDays:+e.target.value})}/></label>
          <label>RTO target (min)<input type="number" min={LIMITS.rtoTargetMin[0]} max={LIMITS.rtoTargetMin[1]} value={form.rtoTargetMin} onChange={e=>setForm({...form,rtoTargetMin:+e.target.value})}/><small>{humanMinutes(form.rtoTargetMin)} to be back up</small></label>
          <label>RPO target (min)<input type="number" min={LIMITS.rpoTargetMin[0]} max={LIMITS.rpoTargetMin[1]} value={form.rpoTargetMin} onChange={e=>setForm({...form,rpoTargetMin:+e.target.value})}/><small>{humanMinutes(form.rpoTargetMin)} of data loss max</small></label>
          <button className="primary" onClick={addJob}>Add job</button>
        </div>
        <label className="file">Import jobs CSV<input type="file" accept=".csv,text/csv" onChange={async e=>{
          const f=e.target.files?.[0];e.target.value='';if(!f)return;
          const {jobs:imported,errors}=parseCsvDetailed(await f.text());
          const fresh=imported.filter(j=>!jobs.some(x=>x.name.trim().toLowerCase()===j.name.trim().toLowerCase()));
          const dupes=imported.length-fresh.length;
          setJobs([...jobs,...fresh]);
          const notes=[...errors,...(dupes?[`Skipped ${dupes} duplicate name${dupes>1?'s':''}.`]:[])];
          (notes.length?fail:say)(`Imported ${fresh.length} job${fresh.length===1?'':'s'}.${notes.length?' '+notes.join(' '):''}`);
        }}/></label>
        <small className="hint">CSV columns: name, source, owner, schedule, retentionDays, lastSuccess, rtoTargetMin, rpoTargetMin. Quoted fields are supported.</small>
      </section>

      {cov.findings.length>0
        ?<section className="card findings"><h2>Coverage findings ({cov.findings.length})</h2>
          {cov.findings.map((f,i)=><p key={i} className="row">⚠ <b>{f.job}</b>{f.sample?' (SAMPLE)':''} — {f.gap}</p>)}</section>
        :jobs.length>0&&<section className="card findings"><h2>Coverage findings</h2><p className="ok">✓ No findings — every job has a recent, passing, checksum-proved restore.</p></section>}

      {jobs.length===0
        ?<section className="empty"><h2>The vault is empty</h2>
          <p>No backup jobs registered yet, so there is nothing to verify. Register your first job above, import a CSV, or load the labelled sample to see how coverage works.</p>
          <button className="primary" onClick={resetSample}>Load SAMPLE data</button></section>
        :<section className="jobs">{cov.rows.map(r=><article key={r.job.id} className={`job ${r.verified?'is-verified':'is-gap'}`}>
          <div className="seal">{r.verified?'✓ VERIFIED':'⚠ GAP'}</div>
          <h3>{r.job.name} {r.job.sample&&<em>SAMPLE</em>}</h3>
          <p className="meta">{r.job.source||'—'} · {r.job.schedule} · retention {r.job.retentionDays}d · owner {r.job.owner||'—'}</p>
          <p>Last backup success <b>{r.job.lastSuccess}</b> ({relativeDays(r.job.lastSuccess)})<br/>
             Last drill {r.last?<><b>{r.last.date}</b> ({relativeDays(r.last.date)}) · <span className={`pill ${r.last.result}`}>{r.last.result}</span>{r.last.sample?' · SAMPLE':''}</>:<b>never</b>}</p>
          {r.last&&<div className="meters">
            <div><span>RTO actual {humanMinutes(r.last.rtoActualMin)} / target {humanMinutes(r.job.rtoTargetMin)}</span>{bar(r.last.rtoActualMin,r.job.rtoTargetMin)}</div>
            <div><span>RPO actual {humanMinutes(r.last.rpoActualMin)} / target {humanMinutes(r.job.rpoTargetMin)}</span>{bar(r.last.rpoActualMin,r.job.rpoTargetMin)}</div>
            <p>Checksum {r.last.checksumOk===null?'not checked':r.last.checksumOk?'✓ proved':'✗ MISMATCH'}</p>
          </div>}
          {r.gaps.map(g=><p key={g} className="gap">⚠ {g}</p>)}
          <button className="danger" onClick={()=>removeJob(r.job)}>Remove job</button>
        </article>)}</section>}
    </>}

    {tab==='Drills'&&<section className="card"><h2>Restore drill</h2>
      {jobs.length===0
        ?<div className="empty inline"><h3>No jobs to drill yet</h3><p>Register a backup job on the Vault tab first — a drill proves a specific job can be restored.</p>
          <button className="primary" onClick={()=>setTab('Vault')}>Go to Vault</button></div>
        :<>
      <div className="timer"><b aria-live="off">{formatElapsed(elapsed)}</b>
        {runningSince===null
          ?<button className="primary" onClick={()=>setRunningSince(Date.now())}>{accum>0?'Resume timer':'Start RTO timer'}</button>
          :<button className="primary" onClick={()=>{setAccum(elapsed);setRunningSince(null);}}>Pause</button>}
        <button onClick={stopTimerToRto}>Stop → use as RTO</button>
        <button onClick={()=>{setAccum(0);setRunningSince(null);}}>Reset</button>
        <small>Start when the restore begins, stop when the system is usable.</small>
      </div>
      <h3>Drill checklist ({checks.filter(Boolean).length}/{checklist.length})</h3>
      <div className="bar big"><span style={{width:`${checks.filter(Boolean).length/checklist.length*100}%`}}/></div>
      {checklist.map((c,i)=><label key={c} className="check"><input type="checkbox" checked={checks[i]} onChange={()=>setChecks(checks.map((x,j)=>j===i?!x:x))}/> {c}</label>)}
      <div className="grid">
        <label>Job restored *<select value={drill.jobId} onChange={e=>setDrill({...drill,jobId:e.target.value})}>
          <option value="">Select job…</option>{jobs.map(j=><option key={j.id} value={j.id}>{j.name}{j.sample?' (SAMPLE)':''}</option>)}</select></label>
        <label>Result<select value={drill.result} onChange={e=>setDrill({...drill,result:e.target.value as Drill['result']})}>
          <option value="pass">pass — full restore</option><option value="partial">partial</option><option value="fail">fail</option></select></label>
        <label>RTO actual (min)<input type="number" min={LIMITS.rtoActualMin[0]} max={LIMITS.rtoActualMin[1]} value={drill.rtoActualMin} onChange={e=>setDrill({...drill,rtoActualMin:+e.target.value})}/><small>{humanMinutes(drill.rtoActualMin)}</small></label>
        <label>RPO actual (min)<input type="number" min={LIMITS.rpoActualMin[0]} max={LIMITS.rpoActualMin[1]} value={drill.rpoActualMin} onChange={e=>setDrill({...drill,rpoActualMin:+e.target.value})}/><small>{humanMinutes(drill.rpoActualMin)} of data age</small></label>
        <label>Checksum<select value={drill.checksumOk} onChange={e=>setDrill({...drill,checksumOk:e.target.value})}>
          <option value="yes">checksum ✓ proved</option><option value="no">checksum ✗ mismatch</option><option value="na">not checked</option></select></label>
        <label>Notes / evidence<input placeholder="Restored to staging, row counts matched" value={drill.notes} onChange={e=>setDrill({...drill,notes:e.target.value})}/></label>
        <button className="primary" onClick={recordDrill}>Record drill</button>
      </div>
      <h3>Drill history</h3>
      {drills.length===0
        ?<p className="empty inline">No drills recorded yet. A backup that has never been restored is a hope, not a backup — run the first drill above.</p>
        :[...drills].sort((a,b)=>b.date.localeCompare(a.date)).map(d=><p key={d.id} className="row drillrow">
          <span>{d.date} ({relativeDays(d.date)}) · <b>{jobs.find(j=>j.id===d.jobId)?.name||'(job removed)'}</b>{d.sample?' · SAMPLE':''} · <span className={`pill ${d.result}`}>{d.result}</span> · RTO {humanMinutes(d.rtoActualMin)} · RPO {humanMinutes(d.rpoActualMin)} · checksum {d.checksumOk===null?'not checked':d.checksumOk?'✓':'✗'}{d.notes?` · ${d.notes}`:''}</span>
          <button className="danger small" aria-label="Delete drill record" onClick={()=>{setDrills(drills.filter(x=>x.id!==d.id));say('Drill record deleted.');}}>Delete</button>
        </p>)}
      </>}
    </section>}

    {tab==='Checksum'&&<section className="card"><h2>Checksum verify (real SHA-256, on-device)</h2>
      <p>Pick a backup file and VaultVerify hashes it here — nothing is uploaded. Paste the expected hash from the backup manifest to compare.</p>
      <label className="file">{hashing?'Hashing…':'Choose backup file'}<input type="file" disabled={hashing} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)onHashFile(f);}}/></label>
      {hashFile&&<p className="meta">{hashFile.name} · {formatBytes(hashFile.size)}{hashing?' · hashing…':''}</p>}
      {hash&&<><p className="mono">{hash}</p>
        <button onClick={async()=>{try{await navigator.clipboard.writeText(hash);say('Hash copied.');}catch{fail('Copy failed — select the hash text manually.');}}}>Copy hash</button>{' '}
        <button onClick={()=>{setHash('');setHashFile(null);setExpected('');}}>Clear</button></>}
      {!hash&&!hashing&&<p className="empty inline">No file hashed yet. Try any file — even a text file — then change one byte and hash again to see the digest change completely.</p>}
      <label className="expected">Expected hash from backup manifest
        <input placeholder="64 hex characters, e.g. ba7816bf…" value={expected} onChange={e=>setExpected(e.target.value)} spellCheck={false}/></label>
      {expectedState==='invalid'&&<p className="gap">⚠ That is not a SHA-256 hash yet ({expectedNorm.length}/64 hex characters) — paste the full hash from the manifest.</p>}
      {expectedState==='waiting'&&<p>Hash a file above to compare against this expected value.</p>}
      {expectedState==='match'&&<p className="ok big-result">✓ MATCH — file is intact, byte for byte.</p>}
      {expectedState==='mismatch'&&<p className="gap big-result">✗ MISMATCH — do not trust this backup. Re-download or restore from another copy.</p>}
      <p className="meta">The Python companion does the same server-side with streaming (better for huge files): <code>POST /hash</code> — see server/README.</p>
    </section>}

    {tab==='Vault Data'&&<section className="card"><h2>Vault data &amp; audit</h2>
      <div className="actions">
        <button className="primary" onClick={()=>download('vaultverify-audit.csv',exportCsv(jobs,drills))}>Export audit CSV</button>
        <button onClick={()=>window.print()}>Print audit report</button>
        <button onClick={()=>download('vaultverify-backup.json',JSON.stringify({app:'VaultVerify',exportedAt:new Date().toISOString(),jobs,drills},null,2),'application/json')}>JSON backup</button>
        <label className="file">Restore JSON<input type="file" accept=".json,application/json" onChange={async e=>{
          const f=e.target.files?.[0];e.target.value='';if(!f)return;
          try{
            const data=validateImportedData(JSON.parse(await f.text()));
            if(!window.confirm(`Replace the current vault (${jobs.length} jobs, ${drills.length} drills) with this backup (${data.jobs.length} jobs, ${data.drills.length} drills)?`))return;
            const fresh=refreshSampleDates(data.jobs,data.drills);setJobs(fresh.jobs);setDrills(fresh.drills);
            say(`Restored ${data.jobs.length} jobs and ${data.drills.length} drills from backup.`);
          }catch(err){fail(err instanceof SyntaxError?'That file is not valid JSON — nothing was imported.':err instanceof Error?err.message:'Import failed — nothing was changed.');}
        }}/></label>
        {hasSample&&<button onClick={clearSample}>Clear SAMPLE data</button>}
        <button onClick={resetSample}>Reset SAMPLE data</button>
        <button className="danger" onClick={()=>{if(window.confirm('Delete ALL jobs and drills in this vault? Export a JSON backup first if unsure.')){setJobs([]);setDrills([]);say('Vault cleared. Register a real job on the Vault tab to begin.');}}}>Delete everything</button>
      </div>
      <div className="print"><h3>Audit summary — {localDateISO()}</h3>
        {jobs.length===0
          ?<p>No jobs registered — nothing to audit yet.</p>
          :<><p>{cov.verified}/{cov.total} jobs restore-verified ({cov.pct}%). Findings: {cov.findings.length}. Evidence manual/imported; no cloud integration v1.{hasSample?' Includes SAMPLE data — clear it before sharing this audit.':''}</p>
            {cov.findings.length===0?<p>✓ No findings.</p>:cov.findings.map((f,i)=><p key={i}>⚠ {f.job}{f.sample?' (SAMPLE)':''}: {f.gap}</p>)}</>}
      </div>
    </section>}
    <footer>VaultVerify · React+TS · Tauri/Capacitor · Python FastAPI + PostgreSQL/SQLite + Docker companion · local-first, data stays on this device</footer>
  </div>;
}
