import {useEffect,useMemo,useState} from 'react';
import {Job,Drill,APP_VERSION,coverage,drillDue,parseImport,mergeImportedJobs,purgeSample,effectiveData,exportCsv,makeSampleJobs,makeSampleDrills,refreshSampleDates,checklist,sha256Hex,uid,validateJobInput,validateDrillInput,validateImportedData,makeBackup,humanMinutes,relativeDays,formatBytes,formatElapsed,elapsedToRtoMin,normalizeHash,isSha256Hex,localDateISO,immutableLabel,rpoAtRestore,LIMITS} from './lib';

function loadInitial():{jobs:Job[];drills:Drill[]}{
  try{
    const j=JSON.parse(localStorage.getItem('vv-jobs')||'null');
    const d=JSON.parse(localStorage.getItem('vv-drills')||'null');
    if(Array.isArray(j)&&Array.isArray(d))return refreshSampleDates(j,d);
  }catch{/* corrupted storage → fall back to labelled sample */}
  return {jobs:makeSampleJobs(),drills:makeSampleDrills()};
}
type Msg={kind:'ok'|'err';text:string}|null;
const immToForm=(j?:Job)=>j?.immutable===true?'yes':j?.immutable===false?'no':'unknown';
const immFromForm=(v:string)=>v==='yes'?true:v==='no'?false:null;

export default function App(){
  const [initial]=useState(loadInitial);
  const [jobs,setJobs]=useState<Job[]>(initial.jobs);
  const [drills,setDrills]=useState<Drill[]>(initial.drills);
  const [tab,setTab]=useState('Vault');
  const [msg,setMsg]=useState<Msg>(null);
  const blankForm={name:'',source:'',owner:'',schedule:'daily 02:00',retentionDays:30,rtoTargetMin:240,rpoTargetMin:1440,lastSuccess:localDateISO(),immutable:'unknown'};
  const [form,setForm]=useState(blankForm);
  const [editingJobId,setEditingJobId]=useState<string|null>(null);
  const [drill,setDrill]=useState({jobId:'',date:localDateISO(),result:'pass' as Drill['result'],rtoActualMin:60,rpoActualMin:720,rpoSource:'manual' as 'manual'|'derived',backupPointAt:'',checksumOk:'yes',notes:''});
  const [editingDrillId,setEditingDrillId]=useState<string|null>(null);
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
  const due=useMemo(()=>drillDue(jobs,drills),[jobs,drills]);
  const eff=useMemo(()=>effectiveData(jobs,drills),[jobs,drills]);
  const hasSample=jobs.some(j=>j.sample)||drills.some(d=>d.sample);
  const say=(text:string)=>setMsg({kind:'ok',text});
  const fail=(text:string)=>setMsg({kind:'err',text});
  const download=(name:string,text:string,type='text/csv')=>{
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  };
  const saveJob=()=>{
    const errs=validateJobInput(form,jobs,new Date(),editingJobId||undefined);
    if(errs.length)return fail(errs.join(' '));
    const fields={name:form.name.trim(),source:form.source.trim(),owner:form.owner.trim(),
      schedule:form.schedule.trim()||'unknown schedule',retentionDays:Math.round(form.retentionDays),
      rtoTargetMin:Math.round(form.rtoTargetMin),rpoTargetMin:Math.round(form.rpoTargetMin),
      lastSuccess:form.lastSuccess,immutable:immFromForm(form.immutable)};
    if(editingJobId){
      setJobs(jobs.map(j=>j.id===editingJobId?{...j,...fields}:j));
      setEditingJobId(null);setForm(blankForm);
      say(`Job “${fields.name}” updated in place — its drill history is unchanged.`);
      return;
    }
    // First real job auto-clears SAMPLE so it never mixes into real coverage.
    const base=purgeSample(jobs,drills);
    setJobs([...base.jobs,{id:uid(),...fields,provenance:'manual entry'}]);
    if(base.removed)setDrills(base.drills);
    setForm({...blankForm,schedule:form.schedule});
    say(`Job “${fields.name}” registered${base.removed?' — SAMPLE data was cleared automatically':''}. It counts as a gap until a drill passes.`);
  };
  const startEditJob=(j:Job)=>{
    setEditingJobId(j.id);setTab('Vault');
    setForm({name:j.name,source:j.source,owner:j.owner,schedule:j.schedule,
      retentionDays:j.retentionDays>0?j.retentionDays:30,rtoTargetMin:j.rtoTargetMin>0?j.rtoTargetMin:240,
      rpoTargetMin:j.rpoTargetMin>0?j.rpoTargetMin:1440,lastSuccess:j.lastSuccess,immutable:immToForm(j)});
    say(`Editing “${j.name}”${j.sample?' (SAMPLE — editing keeps the SAMPLE label)':''}. Unknown imported fields are prefilled with editable starting values — set them to your real targets before saving.`);
  };
  const removeJob=(j:Job)=>{
    const n=drills.filter(d=>d.jobId===j.id).length;
    if(!window.confirm(`Remove “${j.name}”${n?` and its ${n} drill record${n>1?'s':''}`:''}? This cannot be undone.`))return;
    setJobs(jobs.filter(x=>x.id!==j.id));setDrills(drills.filter(d=>d.jobId!==j.id));
    if(drill.jobId===j.id)setDrill({...drill,jobId:''});
    if(editingJobId===j.id){setEditingJobId(null);setForm(blankForm);}
    say(`Removed “${j.name}”.`);
  };
  const clearSample=()=>{
    const base=purgeSample(jobs,drills);setJobs(base.jobs);setDrills(base.drills);
    say('Sample data cleared — the vault now holds only your real jobs.');
  };
  const resetSample=()=>{setJobs(makeSampleJobs());setDrills(makeSampleDrills());setEditingJobId(null);setEditingDrillId(null);say('Sample data reset (dates are relative to today).');};
  const onImport=async(f:File)=>{
    const result=parseImport(await f.text(),f.name);
    if(!result.jobs.length)return fail(`${result.format}: nothing imported. ${result.errors.join(' ')}`);
    const merged=mergeImportedJobs(jobs,drills,result.jobs);
    setJobs(merged.jobs);setDrills(merged.drills);
    const notes=[...result.errors,...(result.skipped?[`Skipped ${result.skipped} bad row${result.skipped>1?'s':''}.`]:[])];
    (notes.length?fail:say)(`${result.format}: ${merged.added} job${merged.added===1?'':'s'} added, ${merged.updated} updated (re-import dedupes, never double-counts)${merged.samplePurged?' — SAMPLE data cleared automatically':''}. Fields the source does not carry (targets, retention, immutability) stay unknown until you edit the job.${notes.length?' '+notes.join(' '):''}`);
  };
  const stopTimerToRto=()=>{
    if(runningSince===null&&accum===0)return fail('Timer has not run yet — start it when the restore begins, then stop it when the system is usable.');
    const sec=elapsed;setAccum(0);setRunningSince(null);
    setDrill(d=>({...d,rtoActualMin:elapsedToRtoMin(sec)}));
    say(`Timer stopped at ${formatElapsed(sec)} → RTO actual set to ${elapsedToRtoMin(sec)} min (rounded up).`);
  };
  const drillJob=jobs.find(j=>j.id===drill.jobId);
  const chooseBackupPoint=(iso:string)=>{
    if(!iso){setDrill({...drill,backupPointAt:'',rpoSource:'manual'});return;}
    const mins=rpoAtRestore(iso);
    if(mins===null)return fail('That backup point is in the future or invalid — RPO cannot be derived from it.');
    setDrill({...drill,backupPointAt:iso,rpoSource:'derived',rpoActualMin:mins});
    say(`RPO actual derived from backup point ${iso}: ${humanMinutes(mins)} of data age. Switch to manual to override (labelled manual).`);
  };
  const recordDrill=()=>{
    const errs=validateDrillInput(drill,jobs);
    if(!editingDrillId&&drill.result==='pass'&&checks.some(c=>!c))errs.push(`A passing drill needs the full checklist (${checks.filter(Boolean).length}/${checklist.length} done) — finish it, or record partial/fail honestly.`);
    if(runningSince!==null)errs.push('Timer is still running — stop it first so the RTO is real.');
    let rpoActualMin=Math.round(drill.rpoActualMin);
    if(drill.rpoSource==='derived'){
      const mins=drill.backupPointAt?rpoAtRestore(drill.backupPointAt):null;
      if(mins===null)errs.push('Derived RPO needs a valid past backup point — pick one or switch to manual.');
      else rpoActualMin=mins;
    }
    if(errs.length)return fail(errs.join(' '));
    const job=jobs.find(j=>j.id===drill.jobId)!;
    const fields={jobId:drill.jobId,date:drill.date||localDateISO(),result:drill.result,
      rtoActualMin:Math.round(drill.rtoActualMin),rpoActualMin,rpoSource:drill.rpoSource,
      backupPointAt:drill.rpoSource==='derived'?drill.backupPointAt:undefined,
      checksumOk:drill.checksumOk==='na'?null:drill.checksumOk==='yes',notes:drill.notes.trim()};
    if(editingDrillId){
      setDrills(drills.map(d=>d.id===editingDrillId?{...d,...fields}:d));
      setEditingDrillId(null);
      say(`Drill for “${job.name}” updated in place (${drill.result}, RPO ${drill.rpoSource}).`);
    }else{
      const base=job.sample?{jobs,drills,removed:0}:purgeSample(jobs,drills);
      if(base.removed)setJobs(base.jobs);
      setDrills([{id:uid(),...fields},...base.drills]);
      say(`Drill recorded for “${job.name}” (${drill.result}, RPO ${drill.rpoSource})${base.removed?' — SAMPLE data cleared automatically':''}. Coverage updated on the Vault tab.`);
    }
    setChecks(checklist.map(()=>false));setDrill({...drill,notes:'',date:localDateISO()});
  };
  const startEditDrill=(d:Drill)=>{
    setEditingDrillId(d.id);setTab('Drills');
    setDrill({jobId:d.jobId,date:d.date,result:d.result,rtoActualMin:d.rtoActualMin,
      rpoActualMin:d.rpoActualMin,rpoSource:d.rpoSource||'manual',backupPointAt:d.backupPointAt||'',
      checksumOk:d.checksumOk===null?'na':d.checksumOk?'yes':'no',notes:d.notes});
    say(`Editing drill record from ${d.date}${d.sample?' (SAMPLE — editing keeps the SAMPLE label)':''}. The checklist gate applies to new drills, not corrections.`);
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
      <span className={target>0&&actual>target?'over':''} style={{width:`${target>0?Math.min(100,actual/target*100):0}%`}}/>
    </div>);

  return <div className="wrap">
    <header><div className="logo" aria-hidden="true">◉</div>
      <div><h1>VAULTVERIFY</h1><p>Backups claim success — can you actually restore? · v{APP_VERSION}</p></div>
      <nav aria-label="Sections">{['Vault','Drills','Checksum','Vault Data'].map(t=>
        <button key={t} className={tab===t?'on':''} aria-pressed={tab===t} onClick={()=>{setTab(t);setMsg(null);}}>{t}</button>)}</nav>
    </header>
    <div className="stripe" aria-hidden="true"/>
    <p className="honest"><b>Honest limit:</b> evidence is manual or imported (CSV, restic snapshots, borg list, AWS Backup job report) — no live cloud connection. Unknowns read as unknown, never as safe or 0%. Only a recent, passing drill with checksum proof counts as verified.</p>
    {hasSample&&<div className="samplebar"><span><b>SAMPLE data</b> is in this vault (tagged SAMPLE, dates refresh relative to today).{cov.sampleExcluded>0?' It is excluded from coverage, totals and exports now that real jobs exist.':' Your first real job or import clears it automatically.'}</span>
      <span className="sampleactions"><button onClick={clearSample}>Clear sample data</button><button onClick={resetSample}>Reset sample</button></span></div>}
    {msg&&<p className={msg.kind==='err'?'msg err':'msg okmsg'} role="status">{msg.text}</p>}

    {tab==='Vault'&&<>
      <section className="stats">
        <div className="stat brass"><b>{cov.pct===null?'unknown':`${cov.pct}%`}</b>
          <span>{cov.pct===null?'coverage not assessed — no jobs yet':`restore-verified (${cov.verified}/${cov.total} jobs)${cov.sampleOnly?' · SAMPLE only':''}`}</span>
          <div className="bar big"><span style={{width:`${cov.pct??0}%`}}/></div></div>
        <div className="stat red"><b>{cov.findings.length}</b><span>coverage findings</span></div>
        <div className="stat"><b>{due.length}</b><span>drill-due (untested &gt;30d / never)</span></div>
        <div className="stat"><b>{eff.drills.length}</b><span>drills recorded{cov.sampleOnly?' (SAMPLE)':cov.sampleExcluded?' (SAMPLE excluded)':''}</span></div>
      </section>

      {due.length>0&&<section className="card findings"><h2>⏰ Drill-due reminders ({due.length})</h2>
        <p className="meta">In-app digest: these jobs have no restore proof inside 30 days. Oldest first.</p>
        {due.map(r=><p key={r.job.id} className="row drillrow">
          <span>⚠ <b>{r.job.name}</b>{r.job.sample?' (SAMPLE)':''} — {r.reason}{r.job.owner?` · owner ${r.job.owner}`:''}</span>
          <button className="small" onClick={()=>{setDrill({...drill,jobId:r.job.id});setEditingDrillId(null);setTab('Drills');}}>Start drill</button>
        </p>)}</section>}

      <section className="card"><h2>{editingJobId?'Edit backup job':'Register a backup job'}</h2>
        <div className="grid">
          <label>Job name *<input placeholder="Postgres prod nightly" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
          <label>Source / system *<input placeholder="db-prod-1" value={form.source} onChange={e=>setForm({...form,source:e.target.value})}/></label>
          <label>Owner<input placeholder="Platform" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/></label>
          <label>Schedule<input placeholder="daily 02:00 / weekly" value={form.schedule} onChange={e=>setForm({...form,schedule:e.target.value})}/></label>
          <label>Last backup success<input type="date" max={localDateISO()} value={form.lastSuccess} onChange={e=>setForm({...form,lastSuccess:e.target.value})}/><small>Leave empty if unknown — unknown is honest</small></label>
          <label>Retention days<input type="number" min={LIMITS.retentionDays[0]} max={LIMITS.retentionDays[1]} value={form.retentionDays} onChange={e=>setForm({...form,retentionDays:+e.target.value})}/></label>
          <label>RTO target (min)<input type="number" min={LIMITS.rtoTargetMin[0]} max={LIMITS.rtoTargetMin[1]} value={form.rtoTargetMin} onChange={e=>setForm({...form,rtoTargetMin:+e.target.value})}/><small>{humanMinutes(form.rtoTargetMin)} to be back up</small></label>
          <label>RPO target (min)<input type="number" min={LIMITS.rpoTargetMin[0]} max={LIMITS.rpoTargetMin[1]} value={form.rpoTargetMin} onChange={e=>setForm({...form,rpoTargetMin:+e.target.value})}/><small>{humanMinutes(form.rpoTargetMin)} of data loss max</small></label>
          <label>Immutability / air-gap<select value={form.immutable} onChange={e=>setForm({...form,immutable:e.target.value})}>
            <option value="unknown">unknown — not assessed</option>
            <option value="yes">yes — immutable / air-gapped copy exists</option>
            <option value="no">no — backups are mutable / deletable</option></select></label>
          <button className="primary" onClick={saveJob}>{editingJobId?'Save changes':'Add job'}</button>
          {editingJobId&&<button onClick={()=>{setEditingJobId(null);setForm(blankForm);}}>Cancel edit</button>}
        </div>
        <label className="file">Import jobs — CSV / restic / borg / AWS Backup<input type="file" accept=".csv,.json,.txt,text/csv,application/json,text/plain" onChange={async e=>{
          const f=e.target.files?.[0];e.target.value='';if(f)await onImport(f);
        }}/></label>
        <small className="hint">Formats: jobs CSV (name, source, owner, schedule, retentionDays, lastSuccess, rtoTargetMin, rpoTargetMin, immutable) · <code>restic snapshots --json</code> · <code>borg list --json</code> (or borg text list) · AWS Backup job-report CSV (only COMPLETED jobs count as evidence). Bad rows are skipped and counted; re-importing the same file updates jobs instead of double-counting.</small>
      </section>

      {cov.findings.length>0
        ?<section className="card findings"><h2>Coverage findings ({cov.findings.length})</h2>
          {cov.findings.map((f,i)=><p key={i} className="row">⚠ <b>{f.job}</b>{f.sample?' (SAMPLE)':''} — {f.gap}</p>)}</section>
        :cov.assessed&&<section className="card findings"><h2>Coverage findings</h2><p className="ok">✓ No findings — every job has a recent, passing, checksum-proved restore.</p></section>}

      {jobs.length===0
        ?<section className="empty"><h2>The vault is empty — coverage unknown</h2>
          <p>No backup jobs registered yet, so coverage is <b>not assessed</b> (not 0%, not safe). Register your first job above, import from restic/borg/AWS Backup/CSV, or load the labelled sample to see how coverage works.</p>
          <button className="primary" onClick={resetSample}>Load SAMPLE data</button></section>
        :<section className="jobs">{cov.rows.map(r=><article key={r.job.id} className={`job ${r.verified?'is-verified':'is-gap'}`}>
          <div className="seal">{r.verified?'✓ VERIFIED':'⚠ GAP'}</div>
          <h3>{r.job.name} {r.job.sample&&<em>SAMPLE</em>}</h3>
          <p className="meta">{r.job.source||'source unknown'} · {r.job.schedule} · retention {r.job.retentionDays>0?`${r.job.retentionDays}d`:'unknown'} · owner {r.job.owner||'—'}<br/>
            {r.job.immutable===true?'🔒':'⚠'} {immutableLabel(r.job)}<br/>
            <small>Source: {r.job.provenance||'manual entry'}{r.job.importedAt?` · imported ${r.job.importedAt.slice(0,16).replace('T',' ')} UTC`:''}</small></p>
          <p>Last backup success {r.job.lastSuccess?<><b>{r.job.lastSuccess}</b> ({relativeDays(r.job.lastSuccess)})</>:<b>unknown — not assessed</b>}<br/>
             Last drill {r.last?<><b>{r.last.date}</b> ({relativeDays(r.last.date)}) · <span className={`pill ${r.last.result}`}>{r.last.result}</span>{r.last.sample?' · SAMPLE':''}</>:<b>never</b>}
             {r.rpo.count>0&&<><br/>Backup points known: <b>{r.rpo.count}</b> · latest {r.rpo.latestAt?.slice(0,16).replace('T',' ')} UTC ({humanMinutes(r.rpo.ageMin??NaN)} old)
             {r.rpo.worstIntervalMin!==null?<> · worst interval <b>{humanMinutes(r.rpo.worstIntervalMin)}</b> (derived RPO exposure)</>:<> · interval unknown (one point)</>}</>}</p>
          {r.last&&<div className="meters">
            <div><span>RTO actual {humanMinutes(r.last.rtoActualMin)} / target {r.job.rtoTargetMin>0?humanMinutes(r.job.rtoTargetMin):'unknown'}</span>{bar(r.last.rtoActualMin,r.job.rtoTargetMin)}</div>
            <div><span>RPO actual {humanMinutes(r.last.rpoActualMin)} ({r.last.rpoSource||'manual'}) / target {r.job.rpoTargetMin>0?humanMinutes(r.job.rpoTargetMin):'unknown'}</span>{bar(r.last.rpoActualMin,r.job.rpoTargetMin)}</div>
            <p>Checksum {r.last.checksumOk===null?'not checked':r.last.checksumOk?'✓ proved':'✗ MISMATCH'}</p>
          </div>}
          {r.gaps.map(g=><p key={g} className="gap">⚠ {g}</p>)}
          <button onClick={()=>startEditJob(r.job)}>Edit job</button>{' '}
          <button className="danger" onClick={()=>removeJob(r.job)}>Remove job</button>
        </article>)}</section>}
      {cov.sampleExcluded>0&&<p className="meta">{cov.sampleExcluded} SAMPLE job(s) still in storage are excluded above and from exports — clear them from the banner when ready.</p>}
    </>}

    {tab==='Drills'&&<section className="card"><h2>{editingDrillId?'Edit drill record':'Restore drill'}</h2>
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
        <label>Job restored *<select value={drill.jobId} onChange={e=>setDrill({...drill,jobId:e.target.value,backupPointAt:'',rpoSource:'manual'})}>
          <option value="">Select job…</option>{jobs.map(j=><option key={j.id} value={j.id}>{j.name}{j.sample?' (SAMPLE)':''}</option>)}</select></label>
        <label>Drill date<input type="date" max={localDateISO()} value={drill.date} onChange={e=>setDrill({...drill,date:e.target.value})}/></label>
        <label>Result<select value={drill.result} onChange={e=>setDrill({...drill,result:e.target.value as Drill['result']})}>
          <option value="pass">pass — full restore</option><option value="partial">partial</option><option value="fail">fail</option></select></label>
        <label>RTO actual (min)<input type="number" min={LIMITS.rtoActualMin[0]} max={LIMITS.rtoActualMin[1]} value={drill.rtoActualMin} onChange={e=>setDrill({...drill,rtoActualMin:+e.target.value})}/><small>{humanMinutes(drill.rtoActualMin)}</small></label>
        <label>Backup point restored (derives RPO)<select value={drill.backupPointAt} onChange={e=>chooseBackupPoint(e.target.value)}>
          <option value="">manual RPO entry</option>
          {(drillJob?.backupTimestamps||[]).map(t=><option key={t} value={t}>{t.slice(0,16).replace('T',' ')} UTC</option>)}
        </select><small>{drillJob?.backupTimestamps?.length?'Pick the point you restored — RPO is derived from its timestamp':'No imported backup points for this job — RPO stays manual'}</small></label>
        <label>RPO actual (min) — {drill.rpoSource}<input type="number" min={LIMITS.rpoActualMin[0]} max={LIMITS.rpoActualMin[1]} value={drill.rpoActualMin}
          onChange={e=>setDrill({...drill,rpoActualMin:+e.target.value,rpoSource:'manual',backupPointAt:''})}/>
          <small>{humanMinutes(drill.rpoActualMin)} of data age{drill.rpoSource==='derived'?' (derived; typing here switches to manual override)':' (manual)'}</small></label>
        <label>Checksum<select value={drill.checksumOk} onChange={e=>setDrill({...drill,checksumOk:e.target.value})}>
          <option value="yes">checksum ✓ proved</option><option value="no">checksum ✗ mismatch</option><option value="na">not checked</option></select></label>
        <label>Notes / evidence<input placeholder="Restored to staging, row counts matched" value={drill.notes} onChange={e=>setDrill({...drill,notes:e.target.value})}/></label>
        <button className="primary" onClick={recordDrill}>{editingDrillId?'Save drill changes':'Record drill'}</button>
        {editingDrillId&&<button onClick={()=>setEditingDrillId(null)}>Cancel edit</button>}
      </div>
      <h3>Drill history</h3>
      {drills.length===0
        ?<p className="empty inline">No drills recorded yet. A backup that has never been restored is a hope, not a backup — run the first drill above.</p>
        :[...drills].sort((a,b)=>b.date.localeCompare(a.date)).map(d=><p key={d.id} className="row drillrow">
          <span>{d.date} ({relativeDays(d.date)}) · <b>{jobs.find(j=>j.id===d.jobId)?.name||'(job removed)'}</b>{d.sample?' · SAMPLE':''} · <span className={`pill ${d.result}`}>{d.result}</span> · RTO {humanMinutes(d.rtoActualMin)} · RPO {humanMinutes(d.rpoActualMin)} ({d.rpoSource||'manual'}) · checksum {d.checksumOk===null?'not checked':d.checksumOk?'✓':'✗'}{d.notes?` · ${d.notes}`:''}</span>
          <span><button className="small" onClick={()=>startEditDrill(d)}>Edit</button>{' '}
          <button className="danger small" aria-label="Delete drill record" onClick={()=>{setDrills(drills.filter(x=>x.id!==d.id));if(editingDrillId===d.id)setEditingDrillId(null);say('Drill record deleted.');}}>Delete</button></span>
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
        <button onClick={()=>download('vaultverify-backup.json',JSON.stringify(makeBackup(jobs,drills),null,2),'application/json')}>JSON backup</button>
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
        <button className="danger" onClick={()=>{if(window.confirm('Delete ALL jobs and drills in this vault? Export a JSON backup first if unsure.')){setJobs([]);setDrills([]);say('Vault cleared. Coverage is now unknown / not assessed. Register a real job on the Vault tab to begin.');}}}>Delete everything</button>
      </div>
      <p className="meta">Audit CSV and coverage exclude SAMPLE once real jobs exist; a sample-only export labels every row SAMPLE. JSON backup labels <code>containsSample</code> and contains only whitelisted fields — no secrets.</p>
      <div className="print"><h3>Audit summary — {localDateISO()}</h3>
        {!cov.assessed
          ?<p>No jobs registered — coverage unknown / not assessed. Nothing to audit yet.</p>
          :<><p>{cov.verified}/{cov.total} jobs restore-verified ({cov.pct}%). Findings: {cov.findings.length}. Drill-due: {due.length}. Immutability unknown: {cov.rows.filter(r=>r.job.immutable!==true&&r.job.immutable!==false).length}; known mutable: {cov.rows.filter(r=>r.job.immutable===false).length}. Evidence manual/imported with provenance; no live cloud connection.{cov.sampleOnly?' SAMPLE ONLY — not real evidence.':cov.sampleExcluded?' SAMPLE excluded from these numbers.':''}</p>
            {cov.findings.length===0?<p>✓ No findings.</p>:cov.findings.map((f,i)=><p key={i}>⚠ {f.job}{f.sample?' (SAMPLE)':''}: {f.gap}</p>)}</>}
      </div>
    </section>}
    <footer>VaultVerify v{APP_VERSION} · React+TS · Tauri/Capacitor · Python FastAPI + PostgreSQL/SQLite + Docker companion · local-first, data stays on this device</footer>
  </div>;
}
