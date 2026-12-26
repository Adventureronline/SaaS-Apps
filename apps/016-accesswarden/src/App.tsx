import{useEffect,useMemo,useState}from'react'
import{findings,parseCsv,reviewCsv,sample,type Grant}from'./lib'
const KEY='accesswarden-v1'
const load=():Grant[]=>{try{return JSON.parse(localStorage.getItem(KEY)||'null')||sample}catch{return sample}}
export default function App(){
 const[grants,setGrants]=useState<Grant[]>(load);const[tab,setTab]=useState('Checkpoint');const[app,setApp]=useState('Slack');const[msg,setMsg]=useState('')
 const[form,setForm]=useState({email:'',role:'member',mfa:false,external:false,employment:'active',lastLogin:''})
 useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(grants))},[grants])
 const f=useMemo(()=>findings(grants),[grants]);const high=f.filter(x=>x.severity==='high').length
 const apps=[...new Set(grants.map(g=>g.app))]
 const dl=(name:string,text:string)=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text]));a.download=name;a.click()}
 const decide=(id:string,review:string)=>setGrants(grants.map(g=>g.id===id?{...g,review}:g))
 return <div className="wrap"><header><div className="logo">🛂</div><div><h1>ACCESSWARDEN</h1><p>Who has access to what — admins, leavers, dormant, risky.</p></div>
 <nav>{['Checkpoint','People','Review','Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
 <div className="strip"/><p className="note"><b>Honest limit:</b> import-based audit — no live SaaS API connection in v1. Export users CSV from each app admin console, import here. SAMPLE data labelled by company.com/agency.io examples.</p>
 {msg&&<p className="msg">{msg}</p>}
 {tab==='Checkpoint'&&<><section className="grid">
  <div className="card big"><b>{grants.length}</b><span>access grants · {apps.length} apps</span></div>
  <div className="card big red"><b>{high}</b><span>high findings</span></div>
  <div className="card big"><b>{grants.filter(g=>g.admin).length}</b><span>admins total</span></div>
  <div className="card big"><b>{grants.filter(g=>g.review!=='pending').length}/{grants.length}</b><span>reviewed</span></div></section>
  <h2>Findings — fix in this order</h2>{f.length===0&&<p>✅ No findings. Clean checkpoint.</p>}
  {f.map(x=><div key={x.id} className={'finding '+x.severity}><b>{x.severity.toUpperCase()} · {x.kind}</b><span>{x.detail}</span></div>)}</>}
 {tab==='People'&&<><section className="card"><h2>Import users CSV (per app)</h2>
  <p>Columns: email, name, role, mfa, last_login, status — app column optional.</p>
  <label>App name <input value={app} onChange={e=>setApp(e.target.value)}/></label>
  <input type="file" accept=".csv" onChange={async e=>{const file=e.target.files?.[0];if(!file)return;const g=parseCsv(await file.text(),app);setGrants([...grants,...g]);setMsg(`Imported ${g.length} grants for ${app}`)}}/>
  <h3>Add one grant</h3><div className="row">
   <input placeholder="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/>
   <input placeholder="role (admin/member)" value={form.role} onChange={e=>setForm({...form,role:e.target.value})}/>
   <input type="date" value={form.lastLogin} onChange={e=>setForm({...form,lastLogin:e.target.value})}/>
   <label><input type="checkbox" checked={form.mfa} onChange={e=>setForm({...form,mfa:e.target.checked})}/> MFA</label>
   <label><input type="checkbox" checked={form.external} onChange={e=>setForm({...form,external:e.target.checked})}/> External</label>
   <select value={form.employment} onChange={e=>setForm({...form,employment:e.target.value})}><option value="active">active</option><option value="leaver">leaver</option></select>
   <button className="on" onClick={()=>{if(!form.email)return;setGrants([...grants,{id:Date.now()+'',app,name:'',admin:/admin|owner/i.test(form.role),review:'pending',...form}]);setForm({...form,email:''})}}>Add grant</button></div></section>
  {apps.map(a=><section key={a}><h2>{a} — {grants.filter(g=>g.app===a).length} people, {grants.filter(g=>g.app===a&&g.admin).length} admins</h2>
   {grants.filter(g=>g.app===a).map(g=><div key={g.id} className="grant"><b>{g.email}</b><span>{g.role}{g.admin?' 👑':''} · MFA {g.mfa?'✓':'✗'} · {g.employment}{g.external?' · external':''} · last {g.lastLogin||'never'}</span>
   <button onClick={()=>setGrants(grants.filter(x=>x.id!==g.id))}>Remove</button></div>)}</section>)}</>}
 {tab==='Review'&&<><h2>Access review — approve or revoke each grant</h2>
  {grants.map(g=><div key={g.id} className="grant"><b>{g.app} · {g.email}</b><span>{g.role} · {g.review}</span>
   <button className="on" onClick={()=>decide(g.id,'approved')}>Approve</button>
   <button className="danger" onClick={()=>decide(g.id,'revoke')}>Revoke</button></div>)}
  <p><button className="on" onClick={()=>dl('access-review.csv',reviewCsv(grants))}>Export review checklist CSV</button></p></>}
 {tab==='Data'&&<section className="card"><h2>Data</h2>
  <p><button onClick={()=>dl('accesswarden-backup.json',JSON.stringify(grants,null,2))}>JSON backup</button>{' '}
  <button onClick={()=>dl('access-review.csv',reviewCsv(grants))}>Review CSV</button>{' '}
  <button onClick={()=>window.print()}>Print audit report</button>{' '}
  <button onClick={()=>{setGrants(sample);setMsg('Sample restored')}}>Restore sample</button></p>
  <label>Restore backup <input type="file" accept=".json" onChange={async e=>{const file=e.target.files?.[0];if(file)setGrants(JSON.parse(await file.text()))}}/></label>
  <p>Local-first, no login. Backend: Python FastAPI + PostgreSQL in server/.</p></section>}
 <footer>AccessWarden v0.1.0 · local-first · import-based audit, decisions exported — revocation happens in each SaaS admin console.</footer></div>
}
