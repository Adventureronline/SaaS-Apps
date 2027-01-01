import {useEffect,useMemo,useState} from 'react'
import {Doc,RiskClass,TYPES,REQUIRED_BY_RISK,RISK_CLASSES,RISK_LABELS,FRAMEWORKS,FRAMEWORK_NOTES,frameworkCoverage,validateEvidence,findings,coverage,importCsv,normalizeDocs,docsCsv,
 sampleDocs,sampleCoverage,sampleFindings,isSample,isValidDate,daysTo,expiryLabel,approvalBlockers,canApprove,filterDocs,docKey,canonicalControl,systemNames,
 systemSummaries,currentRealDocs,supersededIds,mergeReal,updateDoc,makeBackup,stripUnsafeLink,timelineStatus,fetchHfModel} from './lib'

const KEY='docwarden-v1',ONBOARDED='docwarden-onboarded-v1'
const OLD_SAMPLE_IDS=new Set(['s1','s2','s3','s4'])
function load():Doc[]{
 try{
  const raw=localStorage.getItem(KEY)
  if(!raw)return sampleDocs()
  const parsed=JSON.parse(raw)
  if(!Array.isArray(parsed))return sampleDocs()
  // Pre-advance installs stored a 4-doc fixed-date sample; swap in the fresh
  // relative-date sample rather than leaving it to rot into all-expired.
  if(parsed.length&&parsed.every((d:Doc)=>OLD_SAMPLE_IDS.has(d.id)))return sampleDocs()
  return normalizeDocs(parsed,new Date(),{preserveStatus:true,preserveExpiry:true}).docs
 }catch{return sampleDocs()}}

const TABS=['Archive','Register','Frameworks','Data'] as const
export default function App(){
 const [docs,setDocs]=useState<Doc[]>(load)
 const [tab,setTab]=useState<(typeof TABS)[number]>('Archive')
 const [msg,setMsg]=useState('')
 const [showOnboarding,setShowOnboarding]=useState(()=>{try{return !localStorage.getItem(ONBOARDED)}catch{return true}})
 const [confirmBlank,setConfirmBlank]=useState(false)
 const [q,setQ]=useState('');const [fSystem,setFSystem]=useState('');const [fStatus,setFStatus]=useState('');const [fFramework,setFFramework]=useState('')
 const [pendingJson,setPendingJson]=useState<{docs:Doc[];note:string}|null>(null)
 const [fType,setFType]=useState('');const [sort,setSort]=useState('expiry')
 const [form,setForm]=useState({title:'',type:'Model Card',system:'',owner:'',approver:'',
  framework:'EU AI Act',control:'',evidence:'',expiry:'',version:'',supersedesId:'',
  riskClass:'unknown' as RiskClass,notes:''})
 const [editingId,setEditingId]=useState('')
 const [hfId,setHfId]=useState('');const [hfSystem,setHfSystem]=useState('');const [hfBusy,setHfBusy]=useState(false)
 useEffect(()=>{try{localStorage.setItem(KEY,JSON.stringify(docs))}catch{/* storage full/blocked */}},[docs])
 const now=useMemo(()=>new Date(),[])
 const f=useMemo(()=>findings(docs,now),[docs,now])
 const cov=useMemo(()=>coverage(docs,now),[docs,now])
 const systems=useMemo(()=>systemNames(docs).sort(),[docs])
 const shown=useMemo(()=>filterDocs(docs,{q,system:fSystem,status:fStatus,type:fType,framework:fFramework,sort},now),
  [docs,q,fSystem,fStatus,fType,fFramework,sort,now])
 const sampleCount=docs.filter(isSample).length
 const realCurrent=useMemo(()=>currentRealDocs(docs),[docs])
 const supIds=useMemo(()=>supersededIds(docs),[docs])
 const summaries=useMemo(()=>systemSummaries(docs,now),[docs,now])
 const sampleCov=useMemo(()=>sampleCount?sampleCoverage(docs,now):null,[docs,now,sampleCount])
 const sampleGaps=useMemo(()=>sampleCount?sampleFindings(docs,now):[],[docs,now,sampleCount])
 const expired=realCurrent.filter(d=>isValidDate(d.expiry)&&daysTo(d.expiry,now)<0).length
 const badDates=realCurrent.filter(d=>!isValidDate(d.expiry)).length

 const dismissOnboarding=()=>{setShowOnboarding(false)
  try{localStorage.setItem(ONBOARDED,'1')}catch{/* ignore */}}
 const startBlank=()=>{setDocs([]);setConfirmBlank(false);dismissOnboarding();setTab('Register')
  setMsg('Blank register. File your first document below — or import a CSV in Data.')}
 const clearSample=()=>{setDocs(docs.filter(d=>!isSample(d)));dismissOnboarding()
  setMsg(`Cleared ${sampleCount} SAMPLE document${sampleCount===1?'':'s'}. Your own documents were kept.`)}
 const restoreSample=()=>{const fresh=sampleDocs();const mine=docs.filter(d=>!isSample(d))
  setDocs([...fresh,...mine]);setMsg('Fresh SAMPLE register loaded (dates relative to today). Your own documents were kept.')}

 const add=()=>{
  if(!form.title.trim()){setMsg('Title is required.');return}
  if(form.expiry&&!isValidDate(form.expiry)){setMsg('Expiry must be a real date (YYYY-MM-DD).');return}
  const evidence=stripUnsafeLink(form.evidence)
  if(form.evidence.trim()&&!evidence){setMsg('That evidence link uses an unsafe scheme (javascript:/data:/file:) and was rejected. Use an https:// link.');return}
  if(editingId){
   const r=updateDoc(docs,editingId,{...form,title:form.title.trim(),evidence},now)
   if(r.error){setMsg(`Could not save edit: ${r.error}.`);return}
   setDocs(r.docs);setEditingId('')
   setForm({...form,title:'',evidence:'',control:'',version:'',supersedesId:'',notes:''})
   setMsg(r.downgraded?'Saved — but the edit broke the approval gate, so it returned to draft.'
    :'Saved. The document was edited in place; its version-chain position is unchanged.')
   return}
  if(docs.some(d=>!isSample(d)&&docKey(d)===docKey(form))){
   setMsg(`Already registered: "${form.title.trim()}" (${form.type} · ${form.system||'no system'}${form.version?' · v'+form.version:''}). Edit it in place, or file a new version that supersedes it.`);return}
  const doc:Doc={...form,title:form.title.trim(),system:form.system.trim(),owner:form.owner.trim(),
   approver:form.approver.trim(),evidence,control:canonicalControl(form.framework,form.control),
   supersedesId:form.supersedesId||undefined,
   id:'doc-'+Date.now(),status:'draft'}
  const merged=mergeReal(docs,[doc]);setDocs(merged.docs)
  setForm({...form,title:'',evidence:'',control:'',version:'',supersedesId:'',notes:''})
  setMsg('Filed as draft. Approval needs owner, approver, a valid evidence link and an in-date expiry.'+
   (merged.clearedSample?` Your first real document cleared the ${merged.clearedSample} SAMPLE documents.` :''))}
 const startEdit=(d:Doc)=>{setEditingId(d.id)
  setForm({title:d.title,type:d.type,system:d.system,owner:d.owner,approver:d.approver,
   framework:d.framework,control:d.control,evidence:d.evidence,expiry:d.expiry,
   version:d.version||'',supersedesId:d.supersedesId||'',riskClass:d.riskClass||'unknown',notes:d.notes||''})
  setMsg(`Editing "${d.title}" in place — change fields above and save.`)}
 const reclassify=(system:string,risk:RiskClass)=>{
  setDocs(docs.map(d=>!isSample(d)&&d.system.trim().toLowerCase()===system.trim().toLowerCase()
   ?{...d,riskClass:risk}:d))
  setMsg(`${system} classified as ${RISK_LABELS[risk]}. Required documents now follow that class.`+
   (risk==='unknown'?' Requirements are unknown until classified — not zero, not the full set.':''))}
 const pullHf=async()=>{
  setHfBusy(true)
  const r=await fetchHfModel(hfId,hfSystem)
  setHfBusy(false)
  if(!r.ok){setMsg(r.error);return}
  if(docs.some(d=>!isSample(d)&&docKey(d)===docKey(r.doc))){
   setMsg(`Already registered: ${r.doc.title}. The live check confirmed it exists (source ${r.meta.source}, checked ${r.meta.checkedAt}).`);return}
  const merged=mergeReal(docs,[r.doc]);setDocs(merged.docs);setHfId('')
  setMsg(`Pulled ${r.meta.id} from Hugging Face — licence ${r.meta.licence}, task ${r.meta.pipelineTag}. `+
   `Filed as a draft model card with source + checked-at provenance; classify its risk and add owner/approver/expiry before approval.`+
   (merged.clearedSample?` First real data cleared the ${merged.clearedSample} SAMPLE documents.`:''))}
 const approve=(d:Doc)=>{
  const blockers=approvalBlockers(d,now)
  if(blockers.length){setMsg(`Cannot approve "${d.title}" yet — missing ${blockers.join(', ')}.`);return}
  setDocs(docs.map(x=>x.id===d.id?{...x,status:'approved'}:x));setMsg(`Approved: ${d.title}`)}
 const download=(name:string,text:string,type='text/plain')=>{
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}))
  a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
 const importFile=(file:File)=>file.text().then(t=>{
  try{
    if(file.name.toLowerCase().endsWith('.json')){
    const r=normalizeDocs(JSON.parse(t),now)
    const note=`${r.docs.length} documents`+
     (r.duplicates?`, ${r.duplicates} duplicates dropped`:'')+
     (r.invalidExpiry?`, ${r.invalidExpiry} invalid expiry dates cleared`:'')+
     (r.downgraded?`, ${r.downgraded} approved-but-incomplete downgraded to draft`:'')+
     (r.unsafeLinks?`, ${r.unsafeLinks} unsafe evidence links stripped`:'')+
     (r.brokenChains?`, ${r.brokenChains} broken version-chain links dropped`:'')+
     (r.clearedSample?`, ${r.clearedSample} SAMPLE rows dropped (never mixed with real data)`:'')
    setPendingJson({docs:r.docs,note})
    setMsg(`JSON backup ready (${note}). Restoring replaces your current ${docs.length} documents — confirm in Data, or keep your register.`)
   }else{
    const r=importCsv(t,docs.filter(d=>!isSample(d)),now)
    const merged=mergeReal(docs,r.docs);setDocs(merged.docs)
    setMsg(`Imported ${r.docs.length} documents`+
     (merged.clearedSample?`, cleared ${merged.clearedSample} SAMPLE documents (first real data)`:'' )+
     (r.unsafeLinks?`, stripped ${r.unsafeLinks} unsafe evidence links`:'' )+
     (r.brokenChains?`, dropped ${r.brokenChains} broken version-chain links`:'' )+
     (r.duplicates?`, skipped ${r.duplicates} duplicates`:'')+
     (r.invalidExpiry?`, cleared ${r.invalidExpiry} invalid expiry dates`:'')+
     (r.downgraded?`, downgraded ${r.downgraded} approved-but-incomplete to draft`:'')+
     (r.skipped?`, skipped ${r.skipped} rows without a title`:'')+'.')
   }
  }catch{setMsg('Import failed — check the file format (CSV with a title column, or a DocWarden JSON backup).')}})
 const clearFilters=()=>{setQ('');setFSystem('');setFStatus('');setFType('');setFFramework('')}

 return <div className="wrap">
  <header><div className="seal" aria-hidden="true">§</div>
   <div><h1>DOCWARDEN</h1>
    <p>AI compliance documents — policies, DPIAs, model cards: approved, in date, with evidence?</p></div>
   <nav aria-label="DocWarden sections">{TABS.map(t=>
    <button key={t} aria-pressed={tab===t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav>
  </header>
  <div className="rule" aria-hidden="true"/>
  <p className="honest"><b>Honest limit:</b> a document register and gap checklist — <b>not legal advice</b> and
   not a compliance certification. Framework mapping is a starting checklist; confirm obligations with qualified
   counsel. Evidence links are checked for form (valid http(s), no embedded credentials), not fetched — a link on file does not prove the document behind it is current.{sampleCount>0&&<> The {sampleCount} documents labelled <b>SAMPLE</b> are example data: they never count in totals, coverage or exports, and your first real document, import or live check clears them automatically.</>}</p>

  {showOnboarding&&<section className="panel onboarding" aria-labelledby="onboarding-title">
   <h2 id="onboarding-title">Getting started</h2>
   <ol className="steps">
    <li><b>1 · Classify, then register each system&rsquo;s papers</b><span>Required documents follow the risk
     class: high-risk systems need the full set, minimal-risk ones a light set, and an unclassified system&rsquo;s
     requirements are unknown — never assumed. File in Register or import a CSV in Data.</span></li>
    <li><b>2 · Approve only with proof</b><span>DocWarden blocks approval until a document has an owner, a named
     approver (not the owner — no self-approval), a valid evidence link and an in-date expiry.</span></li>
    <li><b>3 · Work the gap list</b><span>Archive ranks what is missing, expired or unapproved, so you fix the
     highest-risk gaps first and keep coverage climbing.</span></li>
   </ol>
   <div className="row">
    <button className="primary" onClick={dismissOnboarding}>Explore the SAMPLE register</button>
    <button onClick={startBlank}>Start blank</button>
    {sampleCount>0&&<button onClick={clearSample}>Clear SAMPLE data</button>}
   </div>
  </section>}

  {msg&&<p className="msg" role="status" aria-live="polite">{msg}</p>}

  {tab==='Archive'&&<>
   <section className="cards" aria-label="Register summary">
    <div className="card big"><b>{cov.pct===null?'Not assessed':cov.pct+'%'}</b>
     <span>{cov.pct===null
       ?'required-doc coverage unknown — no classified real AI systems yet (absence is not 0%)'
       :`required-doc coverage (${cov.have}/${cov.total} across ${cov.assessedSystems} classified AI system${cov.assessedSystems===1?'':'s'})`}
      {cov.unknownSystems>0&&` · ${cov.unknownSystems} unclassified (requirements unknown)`}
      {cov.unacceptableSystems>0&&` · ${cov.unacceptableSystems} unacceptable/prohibited`}</span></div>
    <div className="card"><b className="red">{f.filter(x=>x.severity==='high').length}</b><span>high gaps (real documents)</span></div>
    <div className="card"><b>{realCurrent.filter(d=>d.status==='approved'&&canApprove(d,now)).length}/{realCurrent.length}</b>
     <span>approved &amp; in-date current documents</span></div>
    <div className="card"><b className={expired||badDates?'red':''}>{expired}</b>
     <span>expired{badDates?` · ${badDates} missing/invalid date${badDates===1?'':'s'}`:''}</span></div>
   </section>
   {summaries.length>0&&<><h2>AI systems &amp; risk classification</h2>
    <div className="grid">{summaries.map(sm=><article key={sm.system} className="doc">
     <span className={'stamp '+(sm.risk==='unacceptable'||sm.conflict?'bad':sm.pct===100?'good':'bad')}>
      {sm.conflict?'CONFLICT':sm.risk.toUpperCase()}</span>
     <h3>{sm.system}</h3>
     <p className="meta">{sm.conflict?'Documents disagree on the risk class — requirements unknown until resolved.'
       :RISK_LABELS[sm.risk]}</p>
     {sm.required
       ?<p>Coverage {sm.have}/{sm.total} ({sm.pct}%). Required: {sm.required.join(' · ')}.
          {sm.missing.length>0&&<><br/><span className="blockers">Missing: {sm.missing.join(', ')}</span></>}</p>
       :<p>{sm.risk==='unacceptable'
          ?'Prohibited practice — no document set makes it compliant.'
          :'Requirements unknown — classify this system to see which documents are required. Not zero, not the full high-risk set.'}</p>}
     <label className="meta">Risk class
      <select aria-label={`Risk class for ${sm.system}`} value={sm.conflict?'unknown':sm.risk}
       onChange={e=>reclassify(sm.system,e.target.value as RiskClass)}>
       {RISK_CLASSES.map(r=><option key={r} value={r}>{RISK_LABELS[r]}</option>)}</select></label>
    </article>)}</div></>}
   <h2>Gaps — fix in this order</h2>
   {realCurrent.length===0?<p className="ok">No real documents yet — coverage is <b>not assessed</b>, not 0%.
     File a document in Register, import a CSV in Data, or pull a model card from Hugging Face.
     {sampleCount>0&&' The SAMPLE preview below shows how gaps are ranked.'}</p>
    :f.length===0?<p className="ok">No gaps. Every classified system has its required approved, in-date documents.</p>
    :<ul className="findings">{f.map(x=><li key={x.id} className={'finding '+x.severity}>
      <b>{x.severity.toUpperCase()} · {x.kind}</b><span>{x.detail}</span></li>)}</ul>}
   <p className="note">Required documents follow risk class — high: {REQUIRED_BY_RISK.high!.join(' · ')};
    limited: {REQUIRED_BY_RISK.limited!.join(' · ')}; minimal: {REQUIRED_BY_RISK.minimal!.join(' · ')};
    unknown: requirements unknown; unacceptable: prohibited, no document set cures it.
    Drafts, expired, superseded and approved-but-incomplete documents do not count.</p>
   {sampleCov&&<section className="panel" aria-labelledby="sample-preview">
    <h2 id="sample-preview">SAMPLE preview <span className="sample-badge">SAMPLE</span></h2>
    <p className="note">Example data only — excluded from every total, coverage figure and export above.
     Sample coverage would be {sampleCov.pct===null?'not assessed':sampleCov.pct+'%'}
     {' '}({sampleCov.have}/{sampleCov.total} across {sampleCov.assessedSystems} classified sample systems),
     with {sampleGaps.length} sample gaps. Your first real document clears it.</p>
    <ul className="findings">{sampleGaps.slice(0,8).map(x=><li key={x.id} className={'finding '+x.severity}>
      <b>SAMPLE · {x.kind}</b><span>{x.detail}</span></li>)}</ul>
   </section>}
  </>}

  {tab==='Register'&&<>
   <section className="panel" aria-labelledby="file-title"><h2 id="file-title">{editingId?'Edit document in place':'File a document'}</h2>
    <div className="form">
     <label>Title<input value={form.title} onChange={e=>setForm({...form,title:e.target.value})}
       placeholder="e.g. Support Copilot Model Card v2" autoComplete="off"/></label>
     <label>Type<select value={form.type} onChange={e=>setForm({...form,type:e.target.value})}>
       {TYPES.map(t=><option key={t}>{t}</option>)}</select></label>
     <label>AI system<input value={form.system} onChange={e=>setForm({...form,system:e.target.value})}
       placeholder="e.g. Support Copilot" list="docwarden-systems" autoComplete="off"/>
       <datalist id="docwarden-systems">{systems.map(s=><option key={s} value={s}/>)}</datalist></label>
     <label>Owner<input value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}
       placeholder="named person or role" autoComplete="off"/></label>
     <label>Approver<input value={form.approver} onChange={e=>setForm({...form,approver:e.target.value})}
       placeholder="who signed it off" autoComplete="off"/></label>
     <label>Framework<select value={form.framework} onChange={e=>setForm({...form,framework:e.target.value})}>
       {Object.keys(FRAMEWORKS).map(t=><option key={t}>{t}</option>)}</select></label>
     <label>Control / clause<input value={form.control} onChange={e=>setForm({...form,control:e.target.value})}
       placeholder="pick from the list or type your own" list="docwarden-controls" autoComplete="off"/>
       <datalist id="docwarden-controls">{(FRAMEWORKS[form.framework]||[]).map(c=><option key={c} value={c}/>)}</datalist></label>
     <label>Evidence link<input type="url" inputMode="url" value={form.evidence}
       onChange={e=>setForm({...form,evidence:e.target.value})} placeholder="https://…"/></label>
     <label>Expiry / review date<input type="date" value={form.expiry}
       onChange={e=>setForm({...form,expiry:e.target.value})}/></label>
     <label>Document version<input value={form.version} onChange={e=>setForm({...form,version:e.target.value})}
       placeholder="e.g. 2.3" autoComplete="off"/></label>
     <label>System risk class<select value={form.riskClass}
       onChange={e=>setForm({...form,riskClass:e.target.value as RiskClass})}>
       {RISK_CLASSES.map(r=><option key={r} value={r}>{RISK_LABELS[r]}</option>)}</select></label>
     <label>Supersedes (older version)<select value={form.supersedesId}
       onChange={e=>setForm({...form,supersedesId:e.target.value})}>
       <option value="">— supersedes nothing —</option>
       {docs.filter(d=>d.id!==editingId&&!isSample(d)).map(d=>
        <option key={d.id} value={d.id}>{d.title}{d.version?' (v'+d.version+')':''}</option>)}</select></label>
     <label>Notes<input value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}
       placeholder="optional" autoComplete="off"/></label>
     <button className="primary" onClick={add}>{editingId?'Save changes':'File as draft'}</button>
     {editingId&&<button onClick={()=>{setEditingId('');setMsg('Edit cancelled — document unchanged.')}}>Cancel edit</button>}
    </div>
    <p className="note">New documents start as drafts. The approval gate then checks owner, approver,
     evidence link and expiry before anything counts as approved. A document that supersedes an older
     version removes the older one from current coverage (it stays visible as history); self-supersede
     and version-chain cycles are rejected.</p>
   </section>

   <section className="panel" aria-labelledby="hf-title"><h2 id="hf-title">Pull a model card from Hugging Face</h2>
    <p>Enter a public model id — DocWarden fetches the live model card (no key needed) and files it as a
     draft Model Card with licence, tags and source + checked-at provenance. A missing or unreachable
     model is reported as <b>unknown</b>; nothing is fabricated or registered.</p>
    <div className="form">
     <label>Hugging Face model id<input value={hfId} onChange={e=>setHfId(e.target.value)}
       placeholder="e.g. openai-community/gpt2" autoComplete="off"/></label>
     <label>AI system (optional)<input value={hfSystem} onChange={e=>setHfSystem(e.target.value)}
       placeholder="defaults to the model id" autoComplete="off"/></label>
     <button className="primary" disabled={hfBusy} onClick={pullHf}>{hfBusy?'Pulling…':'Pull model card'}</button>
    </div>
   </section>

   <section className="panel filters" aria-label="Search and filter documents">
    <label>Search<input type="search" value={q} onChange={e=>setQ(e.target.value)}
      placeholder="title, system, owner, control…"/></label>
    <label>AI system<select value={fSystem} onChange={e=>setFSystem(e.target.value)}>
      <option value="">All systems</option>{systems.map(s=><option key={s}>{s}</option>)}</select></label>
    <label>Status<select value={fStatus} onChange={e=>setFStatus(e.target.value)}>
      <option value="">All statuses</option><option value="approved">Approved</option>
      <option value="draft">Draft</option><option value="expired">Expired</option>
      <option value="expiring">Expiring ≤30d</option><option value="invalid-date">Missing/invalid date</option>
      <option value="current">Current (not superseded)</option><option value="superseded">Superseded (history)</option>
      </select></label>
    <label>Type<select value={fType} onChange={e=>setFType(e.target.value)}>
      <option value="">All types</option>{TYPES.map(t=><option key={t}>{t}</option>)}</select></label>
    <label>Framework<select value={fFramework} onChange={e=>setFFramework(e.target.value)}>
      <option value="">All frameworks</option>{Object.keys(FRAMEWORKS).map(t=><option key={t}>{t}</option>)}</select></label>
    <label>Sort by<select value={sort} onChange={e=>setSort(e.target.value)}>
      <option value="expiry">Expiry (soonest first)</option><option value="title">Title</option>
      <option value="system">AI system</option></select></label>
    {(q||fSystem||fStatus||fType||fFramework)&&<button onClick={clearFilters}>Clear filters</button>}
   </section>
   <p className="note" role="status" aria-live="polite">Showing {shown.length} of {docs.length} documents
    {sampleCount>0&&<> · {sampleCount} SAMPLE</>}.</p>

   {shown.length===0?<p className="ok">{docs.length===0
     ?'No documents yet — file one above, import a CSV in Data, or restore the SAMPLE register.'
     :'No documents match these filters.'}</p>
   :<div className="grid">{shown.map(d=>{
     const blockers=d.status==='approved'?[]:approvalBlockers(d,now)
     const superseded=supIds.has(d.id)
     const successor=docs.find(x=>x.supersedesId===d.id)
     const predecessor=docs.find(x=>x.id===d.supersedesId)
     const stamp=superseded?'SUPERSEDED':!isValidDate(d.expiry)?'NO DATE':daysTo(d.expiry,now)<0?'EXPIRED':d.status.toUpperCase()
     return <article key={d.id} className="doc">
      <span className={'stamp '+(d.status==='approved'&&canApprove(d,now)?'good':'bad')}>{stamp}</span>
      {isSample(d)&&<span className="sample-badge">SAMPLE</span>}
      <h3>{d.title}</h3>
      <p className="meta">{d.type}{d.version?' v'+d.version:''} · {d.system||'no system'} · {RISK_LABELS[d.riskClass||'unknown']}
       <br/>{d.framework}{d.control?' · '+d.control:''}
       {predecessor&&<><br/>Supersedes: {predecessor.title}{predecessor.version?' (v'+predecessor.version+')':''}</>}
       {superseded&&successor&&<><br/>Superseded by: {successor.title}{successor.version?' (v'+successor.version+')':''} — history only, excluded from coverage</>}
       {d.source&&<><br/>Source: {stripUnsafeLink(d.source)?<a href={stripUnsafeLink(d.source)} target="_blank" rel="noreferrer">{d.source}</a>:d.source}
        {d.checkedAt?' · checked '+d.checkedAt:''}</>}
       {d.notes&&<><br/>{d.notes}</>}</p>
      <p>Owner {d.owner||'—'} · Approver {d.approver||'—'}<br/>{expiryLabel(d,now)}<br/>
       {validateEvidence(d.evidence).ok
        ?<a href={d.evidence.trim()} target="_blank" rel="noreferrer">Evidence ↗</a>
        :d.evidence?(stripUnsafeLink(d.evidence)
          ?<>Evidence (invalid link): {d.evidence}</>
          :<>Evidence link removed — unsafe scheme, never rendered or exported</>)
        :'No evidence link'}
       {validateEvidence(d.evidence).warning&&!isSample(d)&&
        <><br/><span className="blockers">⚠ {validateEvidence(d.evidence).warning}</span></>}</p>
      {blockers.length>0&&<p className="blockers">To approve, add {blockers.join(', ')}.</p>}
      <div className="row">
       {!isSample(d)&&<button onClick={()=>startEdit(d)} aria-label={`Edit ${d.title}`}>Edit</button>}
       {d.status!=='approved'&&!superseded&&<button onClick={()=>approve(d)}
         aria-label={`Approve ${d.title}`}>Approve</button>}
       <button onClick={()=>{setDocs(docs.filter(x=>x.id!==d.id));setMsg(`Removed: ${d.title}`)}}
         aria-label={`Remove ${d.title}`}>Remove</button>
      </div>
     </article>})}</div>}
  </>}

  {tab==='Frameworks'&&<>
   <p className="note">Counts include only approved, in-date documents with owner, approver and evidence —
    an expired approval does not cover a control. Which controls actually apply to a system depends on its
    classification and your role; an uncovered control is a prompt to check applicability, not proof of a breach.</p>
   <section className="panel" aria-labelledby="timeline-title"><h2 id="timeline-title">EU AI Act timeline</h2>
    <p className="note">Phased application dates of Regulation (EU) 2024/1689 as amended by the Digital
     Omnibus on AI (Regulation (EU) 2026/1744), which deferred the high-risk duties.
     <b> Verify against the official source</b> (EUR-Lex consolidated text) before relying on a date —
     planning aid, not legal advice.</p>
    <ul className="findings">{timelineStatus(now).map(m=>
     <li key={m.date} className={'finding '+(m.state==='upcoming'?'medium':'low')}>
      <b>{m.date} · {m.state==='past'?`${-m.days}d ago`:m.state==='today'?'today':`in ${m.days}d`}</b>
      <span><b>{m.label}.</b> {m.detail}</span></li>)}</ul>
   </section>
   <div className="grid">{Object.entries(FRAMEWORKS).map(([name,controls])=>
    <article key={name} className="doc"><h3>{name}</h3>
     <p className="meta">{FRAMEWORK_NOTES[name]}</p>
     <ul>{controls.map(c=>{
       const n=frameworkCoverage(docs,name,c,now)
       return <li key={c}><span aria-hidden="true">{n>0?'✓':'○'}</span> {c}{' '}
        <span className="meta">({n} approved{n===0?', uncovered':''})</span></li>})}</ul>
    </article>)}</div>
  </>}

  {tab==='Data'&&<section className="panel" aria-labelledby="data-title"><h2 id="data-title">Import / export</h2>
   <p>CSV columns: id,title,type,system,owner,approver,status,framework,control,evidence,expiry,version,supersedesId,riskClass,source,checkedAt,notes
    (older files without the new columns still import; unknown risk class stays unknown)
    (spreadsheet header variants like “Document Title”, “AI System”, “Expiry Date” also work;
    comma, semicolon and tab delimiters are auto-detected). Quoted fields (delimiters, quotes,
    line breaks) are supported. Unambiguous dates (31/12/2027, 30-Jun-2027) convert to ISO;
    ambiguous ones (05/06/2027) are cleared and reported, never guessed. Imports are deduplicated
    against the register and approved-but-incomplete rows are downgraded to draft — the approval
    gate (including no self-approval) applies to imports too. Unsafe evidence links
    (javascript:/data:/file:) are stripped, broken version-chain links dropped, and SAMPLE rows are
    never mixed with real data — the first real import clears SAMPLE, and exports contain real
    documents only. Re-importing the same file dedupes. A JSON backup restore replaces the
    whole register and asks for confirmation first.</p>
   {pendingJson&&<div className="row" role="alert">
    <button className="danger" onClick={()=>{setDocs(pendingJson.docs);setPendingJson(null);
      setMsg(`Backup restored: ${pendingJson.note}.`)}}>
      Confirm restore — replace {docs.length} documents with {pendingJson.docs.length}</button>
    <button onClick={()=>{setPendingJson(null);setMsg('Restore cancelled — register unchanged.')}}>Keep my register</button>
   </div>}
   <div className="row">
    <label className="filebtn">Import CSV / JSON
     <input type="file" accept=".csv,.json" hidden aria-label="Import CSV or JSON file"
      onChange={e=>{if(e.target.files?.[0])importFile(e.target.files[0]);e.target.value=''}}/></label>
    <button onClick={()=>{download('docwarden-register.csv',docsCsv(docs),'text/csv')
      setMsg(`Exported ${docs.filter(d=>!isSample(d)).length} real documents to CSV`+
       (sampleCount?` — ${sampleCount} SAMPLE documents excluded.`:'.'))}}>Export register CSV</button>
    <button onClick={()=>{download('docwarden-backup.json',makeBackup(docs),'application/json')
      setMsg('JSON backup exported (real documents only, labelled with version and export time). Restoring it round-trips the register.')}}>JSON backup</button>
    <button onClick={()=>window.print()}>Print report</button>
    <button onClick={restoreSample}>Restore SAMPLE register</button>
    {sampleCount>0&&<button onClick={clearSample}>Clear SAMPLE data</button>}
    {!confirmBlank
     ?<button onClick={()=>setConfirmBlank(true)}>Start blank…</button>
     :<><button className="danger" onClick={startBlank}>Confirm: delete all {docs.length} documents</button>
       <button onClick={()=>setConfirmBlank(false)}>Keep my register</button></>}
   </div>
   <p className="note">Local-first: data stays on this device. Export a JSON backup to move PC ↔ phone.
    Companion backend in server/ (Python FastAPI + PostgreSQL) for team use.</p>
  </section>}
  <footer>DocWarden v0.3.0 · local-first, no login · not legal advice</footer>
 </div>}
