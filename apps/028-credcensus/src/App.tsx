import {useEffect,useMemo,useState} from 'react'
import {census,findings,coverage,parseImport,validateCred,mergeCreds,editCred,sample,toCSV,toJSON,toICS,TYPES,ENVS,VERSION,type Cred} from './lib'
const loadCreds=():Cred[]=>{try{
 const v=localStorage.getItem('credcensus.creds')
 if(!v)return sample()
 const creds=JSON.parse(v) as Cred[]
 // migrate pre-0.2 storage: the old separate sample flag tags the rows
 const wasSample=JSON.parse(localStorage.getItem('credcensus.sample')||'false')
 return wasSample?creds.map(c=>({...c,sample:true,source:c.source||'sample'})):creds
}catch{return sample()}}
const download=(name:string,text:string,type:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();URL.revokeObjectURL(a.href)}
const emptyForm={name:'',type:'api-key',owner:'',system:'',env:'prod',scope:'',created:'',expiry:'',lastUsed:'',shared:'no',status:'active'}
export default function App(){
 const [creds,setCreds]=useState<Cred[]>(loadCreds)
 const [tab,setTab]=useState('census');const [msg,setMsg]=useState('');const [importText,setImportText]=useState('')
 const [form,setForm]=useState(emptyForm);const [editingId,setEditingId]=useState<string|null>(null)
 const isSample=creds.length>0&&creds.every(c=>c.sample)
 useEffect(()=>{localStorage.setItem('credcensus.creds',JSON.stringify(creds))},[creds])
 const c=useMemo(()=>census(creds),[creds]);const f=useMemo(()=>findings(creds),[creds]);const cov=useMemo(()=>coverage(creds),[creds])
 const doImport=(text:string)=>{const r=parseImport(text)
  if(!r.rows.length){setMsg(`Nothing imported. ${r.skipped} row(s) skipped${r.secretRejected?`, ${r.secretRejected} refused for containing a secret value`:''}. ${r.errors[0]||''}`);return}
  const m=mergeCreds(creds,r.rows)
  if(!m.added&&!m.updated){setMsg(`Nothing merged — ${m.droppedSample} SAMPLE row(s) dropped so sample never mixes with real data. Clear all first if you want to restore a sample backup. ${r.errors[0]||''}`);return}
  setCreds(m.creds)
  setMsg(`Imported ${r.rows.length} credential(s) from ${r.format}: ${m.added} added, ${m.updated} updated in place (re-import dedupes)${m.purgedSample?`, ${m.purgedSample} SAMPLE row(s) purged`:''}${m.droppedSample?`, ${m.droppedSample} SAMPLE row(s) dropped (never mixed with real data)`:''}. Skipped ${r.skipped}${r.secretRejected?` — ${r.secretRejected} refused: secret value detected, not stored`:''}. ${r.errors[0]||''}`)}
 const doAdd=()=>{
  if(editingId){
   const r=editCred(creds,editingId,form)
   if(!r.creds){setMsg(r.error!);return}
   setCreds(r.creds);setEditingId(null);setForm(emptyForm);setTab('inventory')
   setMsg(`Updated "${form.name}" in place — owner/expiry fixed without delete + re-add.`);return
  }
  const v=validateCred(form)
  if(!v.cred){setMsg(v.error!);return}
  const m=mergeCreds(creds,[{...v.cred,source:'manual'}])
  setCreds(m.creds);setForm(emptyForm);setTab('inventory')
  setMsg(m.updated?`"${v.cred.name}" already existed (same name/system/env) — updated in place instead of duplicating.`
   :`Added "${v.cred.name}"${m.purgedSample?' (SAMPLE data purged)':''}.`)}
 const startEdit=(x:Cred)=>{setEditingId(x.id);setForm({name:x.name,type:x.type,owner:x.owner,system:x.system,env:ENVS.includes(x.env)?x.env:'unknown',scope:x.scope,created:x.created,expiry:x.expiry,lastUsed:x.lastUsed,shared:x.shared?'yes':'no',status:x.status});setTab('add')}
 const bars=(title:string,rows:[string,number][])=>{const max=Math.max(1,...rows.map(r=>r[1]))
  return <section className="card"><h3>{title}</h3>{rows.length?rows.map(([k,n])=><div className="bar" key={k}><span>{k}</span><div className="track"><i style={{width:(n/max*100)+'%'}}/></div><b>{n}</b></div>):<p className="muted">No active credentials yet.</p>}</section>}
 return <div className="wrap">
  <header><div className="logo">▦</div><div><h1>CredCensus</h1><p>Every credential that exists — who owns it, where it lives, what it can do. Metadata only: secret values are refused, never stored.</p></div>
   <div className="score" title={cov.deductions.map(d=>`${d.rule}: weight ${d.per} × ${d.count}/${cov.active} affected = −${d.points}`).join('\n')||'No deductions'}>
    <b>{cov.score==null?'—':cov.score}</b><span>coverage{cov.score==null?' unknown':''}</span></div></header>
  {isSample&&<p className="sample">SAMPLE DATA — labelled SAMPLE in the data and every export, purged on your first real import or add.</p>}
  {msg&&<p className="msg" role="status">{msg}</p>}
  <nav>{['census','findings','inventory','add','import'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t==='add'&&editingId?'edit':t}{t==='findings'&&f.length?` (${f.length})`:''}</button>)}</nav>
  {tab==='census'&&<main>
   <div className="stats">
    <div className="stat"><b>{c.active}</b><span>active credentials</span></div>
    <div className="stat"><b>{c.revoked}</b><span>revoked (excluded from findings)</span></div>
    <div className="stat"><b>{c.byOwner.find(([k])=>k==='(ownerless)')?.[1]||0}</b><span>ownerless</span></div>
    <div className="stat"><b>{c.unknownLastUsed}</b><span>last-used UNKNOWN (not counted unused)</span></div>
   </div>
   {c.active===0?<p className="empty">No active credentials in the census yet — that is an empty inventory, not a clean bill of health. Import or add credentials to start the count.</p>:
   <section className="card"><h3>Owner × system map</h3><div className="matrixWrap"><table className="matrix"><thead><tr><th>owner \ system</th>{c.systems.map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{c.matrix.map(m=><tr key={m.owner}><th className={m.owner==='(ownerless)'?'bad':''}>{m.owner}</th>{m.cells.map((n,i)=><td key={i} className={n?'hot'+Math.min(3,n):''}>{n||'·'}</td>)}</tr>)}</tbody></table></div></section>}
   <div className="grid">{bars('By environment',c.byEnv)}{bars('By type',c.byType)}{bars('By system',c.bySystem)}{bars('By owner',c.byOwner)}</div>
   <section className="card"><h3>Coverage score — every deduction</h3>
    {cov.score==null?<p className="muted">Unknown: no active credentials to score.</p>:
     cov.deductions.length?<><p className="muted">Scaled by census size: score = 100 − Σ(weight × affected ÷ {cov.active} active). Same proportions score the same at any census size.</p>
     <ul className="ded">{cov.deductions.map(d=><li key={d.rule}><span>{d.rule} ×{d.count} ({d.share}% of census, weight {d.per})</span><b>−{d.points}</b></li>)}<li className="tot"><span>100 − deductions</span><b>{cov.score}</b></li></ul></>
     :<p className="muted">100 — no findings on active credentials.</p>}</section>
  </main>}
  {tab==='findings'&&<main>{f.length?f.map((x,i)=><article className={'finding '+x.severity} key={i}><b>{x.rule}</b><span className="sev">{x.severity}</span><p><strong>{x.name}</strong> — {x.reason}</p></article>)
   :<p className="empty">{c.active? 'No findings on active credentials.':'No active credentials yet — nothing to judge. Import or add credentials first.'}</p>}</main>}
  {tab==='inventory'&&<main>
   <div className="row"><button onClick={()=>download('credcensus-audit.csv',toCSV(creds),'text/csv')}>Export audit CSV{isSample?' (SAMPLE labelled)':''}</button>
   <button onClick={()=>download('credcensus-backup.json',toJSON(creds),'application/json')}>Export JSON backup (restorable via Import)</button>
   <button onClick={()=>download('credcensus-expiry.ics',toICS(creds),'text/calendar')}>Export expiry .ics</button>
   <button onClick={()=>{setCreds([]);setEditingId(null);setMsg('Cleared all credentials. Import or add real data, or restore the sample.')}}>Clear all</button>
   <button onClick={()=>{setCreds(sample());setEditingId(null);setMsg('SAMPLE data restored — labelled SAMPLE, purged on your first real import or add.')}}>Restore sample</button></div>
   <div className="tableWrap"><table><thead><tr><th>Name</th><th>Type</th><th>Owner</th><th>System</th><th>Env</th><th>Scope</th><th>Expiry</th><th>Last used</th><th>Source</th><th>Status</th><th></th></tr></thead>
   <tbody>{creds.map(x=><tr key={x.id} className={x.status}><td>{x.name}{x.shared?' ⧉':''}{x.sample?' (SAMPLE)':''}</td><td>{x.type}</td><td>{x.owner||<em className="bad">ownerless</em>}</td><td>{x.system}</td><td>{x.env}</td><td>{x.scope||'—'}</td><td>{x.expiry||'none'}</td><td>{x.lastUsed||'UNKNOWN'}</td><td>{x.source||'manual'}{x.importedAt?` · ${x.importedAt}`:''}</td><td>{x.status}</td>
    <td className="acts"><button onClick={()=>startEdit(x)}>edit</button>
    {x.status==='active'&&<button onClick={()=>setCreds(creds.map(y=>y.id===x.id?{...y,status:'revoked' as const}:y))}>revoke</button>}
    <button onClick={()=>setCreds(creds.filter(y=>y.id!==x.id))}>delete</button></td></tr>)}</tbody></table></div>
   {!creds.length&&<p className="empty">Inventory is empty — not a finding, just nothing counted yet.</p>}</main>}
  {tab==='add'&&<main><section className="card"><h3>{editingId?`Edit credential in place (metadata only — never paste the secret value)`:'Add credential (metadata only — never paste the secret value)'}</h3>
   <div className="form">
    <label>Name / id<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="payments-api-key"/></label>
    <label>Type<select value={form.type} onChange={e=>setForm({...form,type:e.target.value})}>{TYPES.map(t=><option key={t}>{t}</option>)}</select></label>
    <label>Owner<input value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})} placeholder="person or team"/></label>
    <label>System / service<input value={form.system} onChange={e=>setForm({...form,system:e.target.value})} placeholder="AWS, Stripe, GitHub…"/></label>
    <label>Environment<select value={form.env} onChange={e=>setForm({...form,env:e.target.value})}>{ENVS.map(t=><option key={t}>{t}</option>)}</select></label>
    <label>Scope / permissions<input value={form.scope} onChange={e=>setForm({...form,scope:e.target.value})} placeholder="s3:GetObject, repo, admin…"/></label>
    <label>Created<input type="date" value={form.created} onChange={e=>setForm({...form,created:e.target.value})}/></label>
    <label>Expiry<input type="date" value={form.expiry} onChange={e=>setForm({...form,expiry:e.target.value})}/></label>
    <label>Last used<input type="date" value={form.lastUsed} onChange={e=>setForm({...form,lastUsed:e.target.value})}/></label>
    <label>Shared<select value={form.shared} onChange={e=>setForm({...form,shared:e.target.value})}><option value="no">no</option><option value="yes">yes</option></select></label>
    <label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}><option>active</option><option>revoked</option></select></label>
   </div><button className="primary" onClick={doAdd}>{editingId?'Save changes':'Add to census'}</button>
   {editingId&&<button onClick={()=>{setEditingId(null);setForm(emptyForm);setTab('inventory')}}>Cancel edit</button>}</section></main>}
  {tab==='import'&&<main><section className="card"><h3>Import inventory CSV / JSON</h3>
   <p className="muted">Columns: name,type,owner,system,environment,scope,created,expiry,last_used,shared,status (aliases accepted). Also recognised automatically: <b>AWS IAM credential-report CSV</b> (user, password_enabled, access_key_1_active, …) and <b>GCP service-account keys list JSON</b> ({`{keys:[{name,validAfterTime,validBeforeTime}]}`}) — metadata only; a downloaded GCP key file contains private_key and is refused. A CredCensus JSON backup restores here too. Re-importing the same credential (name+system+env) updates it in place. Bad rows are skipped and counted; impossible dates (2026-02-31) are rejected. Any row containing a secret value — a password/api_key/access_token/secret/private_key column, or a secret-shaped value (sk_live_…, sk-…, ghp_…, AKIA…, hex token ≥32 chars, long segmented token) in <i>any</i> field — is refused, counted, and never stored or exported.</p>
   <textarea rows={9} value={importText} onChange={e=>setImportText(e.target.value)} placeholder={'name,type,owner,system,environment,scope,created,expiry,last_used,shared,status\npayments-key,api-key,priya,Stripe,prod,charges:write,2026-06-01,2027-03-01,2026-12-30,no,active'}/>
   <div className="row"><button className="primary" onClick={()=>doImport(importText)}>Import pasted data</button>
   <label className="file">Import file<input type="file" accept=".csv,.json,.txt" onChange={async e=>{const file=e.target.files?.[0];if(file)doImport(await file.text())}}/></label></div>
  </section></main>}
  <footer>CredCensus v{VERSION} · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
 </div>
}
