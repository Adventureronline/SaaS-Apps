import{useEffect,useMemo,useState}from'react'
import{Answer,Q,match,stale,expiringSoon,parseQuestions,exportCsv,uid,sampleBank,sampleQs}from'./lib'
const load=(k:string,d:any)=>{try{return JSON.parse(localStorage.getItem(k)||'')??d}catch{return d}}
export default function App(){
 const[tab,setTab]=useState('desk');const[bank,setBank]=useState<Answer[]>(()=>load('al-bank',sampleBank));const[qs,setQs]=useState<Q[]>(()=>load('al-qs',sampleQs))
 const[paste,setPaste]=useState('');const[msg,setMsg]=useState('');const[form,setForm]=useState({topic:'',answer:'',evidence:'',owner:'',approvedBy:'',expiresAt:'',keywords:''})
 useEffect(()=>{localStorage.setItem('al-bank',JSON.stringify(bank))},[bank]);useEffect(()=>{localStorage.setItem('al-qs',JSON.stringify(qs))},[qs])
 const stats=useMemo(()=>({total:qs.length,approved:qs.filter(q=>q.status==='approved').length,matched:qs.filter(q=>q.status==='matched').length,gaps:qs.filter(q=>q.status==='gap').length,stale:bank.filter(a=>stale(a)).length,soon:bank.filter(a=>expiringSoon(a)).length}),[qs,bank])
 const runMatch=()=>{setQs(qs.map(q=>{if(q.status==='approved')return q;const m=match(q.text,bank);return m?{...q,status:'matched',answerId:m.a.id,confidence:m.score}:{...q,status:'gap',answerId:undefined,confidence:0}}));setMsg('Matched against approved bank only. No match = gap, never invented.')}
 const dl=(name:string,text:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/csv'}));a.download=name;a.click()}
 return <div className="wrap"><header><div className="seal">§</div><div><h1>ANSWERLEDGER</h1><p>Customer sends 200 security questions — answer only from the approved bank, with evidence. Never invent.</p></div>
 <nav>{[['desk','Desk'],['bank','Answer Bank'],['review','Review'],['vault','Vault']].map(([k,l])=><button key={k} className={tab===k?'on':''} onClick={()=>setTab(k)}>{l}</button>)}</nav></header>
 <div className="rule"/><div className="honest"><b>Honest rule:</b> keyword matching against human-approved answers only — no LLM, no generated claims. Expired answers are never matched. A gap is shown as a gap.</div>
 {msg&&<div className="msg">{msg}</div>}
 <section className="stats"><div><b>{stats.total}</b><span>questions</span></div><div><b className="ok">{stats.approved}</b><span>approved</span></div><div><b>{stats.matched}</b><span>matched, awaiting review</span></div><div><b className="bad">{stats.gaps}</b><span>gaps — no approved answer</span></div><div><b className="warn">{stats.stale}</b><span>expired answers</span></div><div><b>{stats.soon}</b><span>expiring ≤30d</span></div></section>
 {tab==='desk'&&<><section className="card"><h2>Import questionnaire</h2><p>Paste one question per line, or CSV <code>Section,Question</code>.</p>
 <textarea rows={5} value={paste} onChange={e=>setPaste(e.target.value)} placeholder={'Encryption,Is data encrypted in transit?\nAccess,Do you enforce MFA?'}/>
 <div className="row"><button className="primary" onClick={()=>{const q=parseQuestions(paste);if(q.length){setQs([...qs,...q]);setPaste('');setMsg(q.length+' questions imported.')}}}>Import questions</button>
 <button className="primary" onClick={runMatch}>Match from approved bank</button>
 <button onClick={()=>dl('questionnaire-filled.csv',exportCsv(qs,bank))}>Export filled questionnaire CSV</button></div></section>
 <section className="list">{qs.map(q=>{const a=bank.find(x=>x.id===q.answerId);return <article key={q.id} className="q"><span className={'stamp '+q.status}>{q.status}{q.confidence?` ${q.confidence}%`:''}</span>
 <small>{q.section}</small><h3>{q.text}</h3>{a?<><p>{a.answer}</p><p className="ev">Evidence: <a href={a.evidence} target="_blank">{a.evidence}</a> · approved by {a.approvedBy} · expires {a.expiresAt}</p></>:q.status==='gap'&&<p className="bad">No approved answer — needs a human to write & approve one in the bank.</p>}
 <div className="row">{q.status==='matched'&&<button className="primary" onClick={()=>setQs(qs.map(x=>x.id===q.id?{...x,status:'approved'}:x))}>Reviewer approve</button>}
 {q.status!=='gap'&&<button onClick={()=>setQs(qs.map(x=>x.id===q.id?{...x,status:'gap',answerId:undefined,confidence:0}:x))}>Mark gap</button>}
 <button onClick={()=>setQs(qs.filter(x=>x.id!==q.id))}>Remove</button></div></article>})}</section></>}
 {tab==='bank'&&<><section className="card"><h2>Add approved answer</h2><div className="grid">
 {(['topic','answer','evidence','owner','approvedBy','keywords']as const).map(k=><label key={k}>{k}<input value={(form as any)[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/></label>)}
 <label>expires<input type="date" value={form.expiresAt} onChange={e=>setForm({...form,expiresAt:e.target.value})}/></label></div>
 <button className="primary" onClick={()=>{if(!form.topic||!form.answer||!form.approvedBy){setMsg('Topic, answer and approver required — unapproved answers cannot enter the bank.');return}
 setBank([{id:uid(),question:form.topic,approvedAt:new Date().toISOString().slice(0,10),...form},...bank]);setForm({topic:'',answer:'',evidence:'',owner:'',approvedBy:'',expiresAt:'',keywords:''})}}>Add to bank</button></section>
 <section className="list">{bank.map(a=><article key={a.id} className="q"><span className={'stamp '+(stale(a)?'gap':expiringSoon(a)?'matched':'approved')}>{stale(a)?'EXPIRED':expiringSoon(a)?'EXPIRING':'APPROVED'}</span>
 <h3>{a.topic} {a.sample&&<small>SAMPLE</small>}</h3><p>{a.answer}</p><p className="ev">Evidence: {a.evidence} · owner {a.owner} · approved by {a.approvedBy} {a.approvedAt} · expires {a.expiresAt}</p>
 <button onClick={()=>setBank(bank.filter(x=>x.id!==a.id))}>Retire</button></article>)}</section></>}
 {tab==='review'&&<section className="card"><h2>Review queue</h2><p>{stats.matched} matched awaiting reviewer approval · {stats.gaps} gaps need new approved answers · {stats.stale} expired bank answers to re-approve.</p>
 <button className="primary" onClick={()=>window.print()}>Print questionnaire dossier</button></section>}
 {tab==='vault'&&<section className="card"><h2>Vault</h2><div className="row">
 <button onClick={()=>dl('answerledger-backup.json',JSON.stringify({bank,qs},null,2))}>JSON backup</button>
 <label className="file">Restore<input type="file" accept=".json" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;const d=JSON.parse(await f.text());setBank(d.bank||[]);setQs(d.qs||[])}}/></label>
 <button onClick={()=>{setBank(sampleBank);setQs(sampleQs)}}>Reset samples</button></div>
 <p>Local-first, no login. Backend companion: Python FastAPI + PostgreSQL in <code>server/</code>.</p></section>}
 <footer>AnswerLedger v0.1.0 · approved answers only · gaps stay gaps</footer></div>}
