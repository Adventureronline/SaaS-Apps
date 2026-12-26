import {useEffect,useMemo,useState} from 'react'
import {Doc,TYPES,REQUIRED,FRAMEWORKS,findings,coverage,parseCsv,docsCsv,sample,daysTo} from './lib'
const KEY='docwarden-v1'
const load=():Doc[]=>{try{const s=localStorage.getItem(KEY);return s?JSON.parse(s):sample}catch{return sample}}
export default function App(){
 const [docs,setDocs]=useState<Doc[]>(load);const [tab,setTab]=useState('Archive');const [msg,setMsg]=useState('')
 const [q,setQ]=useState('');const [form,setForm]=useState({title:'',type:'Model Card',system:'',owner:'',approver:'',framework:'EU AI Act',control:'',evidence:'',expiry:''})
 useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(docs))},[docs])
 const f=useMemo(()=>findings(docs),[docs]);const cov=useMemo(()=>coverage(docs),[docs])
 const shown=docs.filter(d=>JSON.stringify(d).toLowerCase().includes(q.toLowerCase()))
 const add=()=>{if(!form.title.trim()){setMsg('Title required.');return}
  setDocs([{...form,id:Date.now()+'',status:'draft'},...docs]);setForm({...form,title:'',evidence:''});setMsg('Added as draft — approve only with evidence + approver.')}
 const approve=(d:Doc)=>{if(!d.evidence||!d.approver){setMsg(`Cannot approve "${d.title}": evidence link and approver required.`);return}
  setDocs(docs.map(x=>x.id===d.id?{...x,status:'approved'}:x));setMsg(`Approved: ${d.title}`)}
 const download=(name:string,text:string,type='text/plain')=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click()}
 const importFile=(file:File)=>file.text().then(t=>{try{
   if(file.name.endsWith('.json')){setDocs(JSON.parse(t));setMsg('Backup restored.')}
   else{const d=parseCsv(t);setDocs([...d,...docs]);setMsg(`Imported ${d.length} documents.`)}
  }catch{setMsg('Import failed — check file format.')}})
 return <div className="wrap">
  <header><div className="seal">§</div><div><h1>DOCWARDEN</h1><p>AI compliance documents — policies, DPIAs, model cards: approved, in date, with evidence?</p></div>
   <nav>{['Archive','Register','Frameworks','Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  <div className="rule"/>
  <p className="honest"><b>Honest limit:</b> a document register and gap checklist — <b>not legal advice</b> and not a compliance certification. Framework mapping is a starting checklist; confirm obligations with qualified counsel. SAMPLE data labelled in titles.</p>
  {msg&&<p className="msg">{msg}</p>}
  {tab==='Archive'&&<>
   <section className="cards">
    <div className="card big"><b>{cov.pct}%</b><span>required-doc coverage ({cov.have}/{cov.total} across {cov.systems} systems)</span></div>
    <div className="card"><b className="red">{f.filter(x=>x.severity==='high').length}</b><span>high gaps</span></div>
    <div className="card"><b>{docs.filter(d=>d.status==='approved').length}/{docs.length}</b><span>approved documents</span></div>
    <div className="card"><b>{docs.filter(d=>daysTo(d.expiry)<0).length}</b><span>expired</span></div>
   </section>
   <h2>Gaps — fix in this order</h2>
   {f.length===0?<p className="ok">No gaps. Every system has its required approved, in-date documents.</p>:
    f.map(x=><div key={x.id} className={'finding '+x.severity}><b>{x.severity.toUpperCase()} · {x.kind}</b><span>{x.detail}</span></div>)}
   <p className="note">Required per AI system: {REQUIRED.join(' · ')}. Drafts and expired documents do not count.</p></>}
  {tab==='Register'&&<>
   <section className="panel"><h2>File a document</h2><div className="form">
    <input placeholder="title" value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/>
    <select value={form.type} onChange={e=>setForm({...form,type:e.target.value})}>{TYPES.map(t=><option key={t}>{t}</option>)}</select>
    <input placeholder="AI system" value={form.system} onChange={e=>setForm({...form,system:e.target.value})}/>
    <input placeholder="owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/>
    <input placeholder="approver" value={form.approver} onChange={e=>setForm({...form,approver:e.target.value})}/>
    <select value={form.framework} onChange={e=>setForm({...form,framework:e.target.value})}>{Object.keys(FRAMEWORKS).map(t=><option key={t}>{t}</option>)}</select>
    <input placeholder="control / clause" value={form.control} onChange={e=>setForm({...form,control:e.target.value})}/>
    <input placeholder="evidence link" value={form.evidence} onChange={e=>setForm({...form,evidence:e.target.value})}/>
    <label>Expiry / review<input type="date" value={form.expiry} onChange={e=>setForm({...form,expiry:e.target.value})}/></label>
    <button className="primary" onClick={add}>File as draft</button></div></section>
   <input className="search" placeholder="Search documents…" value={q} onChange={e=>setQ(e.target.value)}/>
   <div className="grid">{shown.map(d=><article key={d.id} className="doc">
     <span className={'stamp '+(d.status==='approved'&&daysTo(d.expiry)>=0?'good':'bad')}>{daysTo(d.expiry)<0?'EXPIRED':d.status.toUpperCase()}</span>
     <h3>{d.title}</h3><p className="meta">{d.type} · {d.system||'no system'} · {d.framework}{d.control?' · '+d.control:''}</p>
     <p>Owner {d.owner||'—'} · Approver {d.approver||'—'}<br/>Expiry {d.expiry||'—'}{d.expiry?` (${daysTo(d.expiry)}d)`:''}<br/>
     {d.evidence?<a href={d.evidence} target="_blank" rel="noreferrer">Evidence ↗</a>:'No evidence link'}</p>
     <div className="row">{d.status!=='approved'&&<button onClick={()=>approve(d)}>Approve</button>}
     <button onClick={()=>setDocs(docs.filter(x=>x.id!==d.id))}>Remove</button></div></article>)}</div></>}
  {tab==='Frameworks'&&<div className="grid">{Object.entries(FRAMEWORKS).map(([name,controls])=><article key={name} className="doc">
    <h3>{name}</h3><ul>{controls.map(c=>{const n=docs.filter(d=>d.framework===name&&d.control===c&&d.status==='approved').length
     return <li key={c}>{n>0?'✓':'○'} {c} <span className="meta">({n} approved)</span></li>})}</ul></article>)}</div>}
  {tab==='Data'&&<section className="panel"><h2>Import / export</h2>
   <p>CSV columns: title,type,system,owner,approver,status,framework,control,evidence,expiry</p>
   <div className="row">
    <label className="filebtn">Import CSV / JSON<input type="file" accept=".csv,.json" hidden onChange={e=>e.target.files&&importFile(e.target.files[0])}/></label>
    <button onClick={()=>download('docwarden-register.csv',docsCsv(docs),'text/csv')}>Export register CSV</button>
    <button onClick={()=>download('docwarden-backup.json',JSON.stringify(docs,null,2),'application/json')}>JSON backup</button>
    <button onClick={()=>window.print()}>Print report</button>
    <button onClick={()=>{setDocs(sample);setMsg('Sample restored.')}}>Restore sample</button>
   </div><p className="note">Local-first: data stays on this device. Backend in server/ (Python FastAPI + PostgreSQL) for team use.</p></section>}
  <footer>DocWarden v0.1.0 · local-first, no login · not legal advice</footer></div>}
