import{useEffect,useMemo,useState}from'react'
import{Vendor,score,sample,parseCsv,toCsv,liveCheck,uid,days}from'./lib'
const KEY='vendorscope-v1'
export default function App(){
 const[vs,setVs]=useState<Vendor[]>(()=>{try{if(location.hash==='#samples')return sample();return JSON.parse(localStorage.getItem(KEY)||'[]')}catch{return[]}})
 const[tab,setTab]=useState('Scope');const[msg,setMsg]=useState('');const[form,setForm]=useState({name:'',domain:'',owner:'',category:'SaaS'})
 useEffect(()=>localStorage.setItem(KEY,JSON.stringify(vs)),[vs])
 const ranked=useMemo(()=>[...vs].map(v=>({v,r:score(v)})).sort((a,b)=>a.r.score-b.r.score),[vs])
 const avg=vs.length?Math.round(ranked.reduce((a,x)=>a+x.r.score,0)/vs.length):0
 const overdue=vs.filter(v=>days(v.reviewDue)<0).length
 async function check(v:Vendor){try{const r=await liveCheck(v.domain);setVs(xs=>xs.map(x=>x.id===v.id?{...x,...r}:x));setMsg(`${v.domain}: DMARC ${r.dmarc}, SPF ${r.spf?'present':'missing'} — live via Cloudflare DoH`)}catch(e:any){setMsg('Live check failed (unknown, not missing): '+e.message)}}
 async function checkAll(){for(const v of vs)await check(v)}
 function add(){if(!form.name||!form.domain)return;setVs([...vs,{id:uid(),...form,criticality:'medium',dataAccess:'',contractEnd:'',reviewDue:new Date(Date.now()+90*864e5).toISOString().slice(0,10),evidence:[],subprocessors:[],questionnaire:{total:0,answered:0}}]);setForm({name:'',domain:'',owner:'',category:'SaaS'})}
 function download(name:string,text:string){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download=name;a.click()}
 return <div className="app">
  <header><div className="logo">◎</div><div><h1>VENDORSCOPE</h1><p>Every vendor you trust with data — evidence, expiry, live domain check, review due.</p></div>
  <nav>{['Scope','Vendors','Reviews','Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
  {msg&&<div className="msg">{msg}</div>}
  {tab==='Scope'&&<><section className="cards">
   <div className="card big"><b>{avg||'—'}</b><span>average trust score /100</span></div>
   <div className="card"><b>{vs.length}</b><span>vendors tracked</span></div>
   <div className="card warn"><b>{overdue}</b><span>reviews overdue</span></div>
   <div className="card"><b>{ranked.filter(x=>x.r.score<60).length}</b><span>at risk / critical</span></div></section>
   <section className="panel"><h2>Fix first — lowest trust</h2>{ranked.length?ranked.map(({v,r})=><div className="row" key={v.id}><div className={"score "+r.band.replace(' ','')}>{r.score}</div><div><strong>{v.name}</strong> · {v.domain} · {r.band}<br/><small>{r.reasons.join(' · ')||'No deductions — evidence current, questionnaire complete.'}</small></div><button onClick={()=>check(v)}>Live DMARC/SPF</button></div>):<p>No vendors yet. Load SAMPLE or add your first vendor — score is transparent, every deduction listed.</p>}
   {vs.length>0&&<button className="primary" onClick={checkAll}>Check all domains live</button>}</section></>}
  {tab==='Vendors'&&<section className="panel"><h2>Add vendor</h2><div className="form">
   <input placeholder="Vendor name" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/>
   <input placeholder="domain.com" value={form.domain} onChange={e=>setForm({...form,domain:e.target.value.trim().toLowerCase()})}/>
   <input placeholder="Internal owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})}/>
   <input placeholder="Category" value={form.category} onChange={e=>setForm({...form,category:e.target.value})}/>
   <button className="primary" onClick={add}>Add</button></div>
   {ranked.map(({v,r})=><div className="row" key={v.id}><div className="score">{r.score}</div><div><strong>{v.name}</strong> {v.criticality} · {v.dataAccess||'data access not recorded'}<br/><small>Evidence: {v.evidence.map(e=>`${e.type} exp ${e.expiry}`).join(', ')||'none'} · Subprocessors: {v.subprocessors.length} · Questionnaire {v.questionnaire.answered}/{v.questionnaire.total} · DMARC {v.dmarc||'unchecked'}</small></div><button onClick={()=>setVs(vs.filter(x=>x.id!==v.id))}>Remove</button></div>)}</section>}
  {tab==='Reviews'&&<section className="panel"><h2>Review calendar</h2>{[...vs].sort((a,b)=>a.reviewDue.localeCompare(b.reviewDue)).map(v=><div className="row" key={v.id}><div><strong>{v.name}</strong><br/><small>Review due {v.reviewDue} ({days(v.reviewDue)}d) · contract ends {v.contractEnd||'—'}</small></div><button onClick={()=>setVs(vs.map(x=>x.id===v.id?{...x,reviewDue:new Date(Date.now()+365*864e5).toISOString().slice(0,10)}:x))}>Mark reviewed (+1y)</button></div>)}</section>}
  {tab==='Data'&&<section className="panel"><h2>Import / export</h2>
   <p>CSV columns: name,domain,category,owner,criticality,data,contractEnd,reviewDue,evidence,evidenceExpiry,subprocessors (; separated),qtotal,qanswered</p>
   <textarea id="csv" rows={6} placeholder="name,domain,owner,criticality,reviewDue,evidence,evidenceExpiry,qtotal,qanswered"/>
   <div className="btns"><button onClick={()=>{const t=(document.getElementById('csv') as HTMLTextAreaElement).value;const rows=parseCsv(t);setVs([...vs,...rows]);setMsg(`Imported ${rows.length} vendors`)}}>Import CSV</button>
   <button onClick={()=>download('vendorscope.csv',toCsv(vs))}>Export audit CSV</button>
   <button onClick={()=>download('vendorscope-backup.json',JSON.stringify(vs,null,2))}>JSON backup</button>
   <button onClick={()=>setVs(sample())}>Load SAMPLE vendors</button>
   <button onClick={()=>window.print()}>Print report</button></div></section>}
  <footer>VendorScope v0.1.0 · local-first, no login · score is a transparent aid, not a certification · Backend: Python FastAPI + PostgreSQL in server/</footer>
 </div>
}
