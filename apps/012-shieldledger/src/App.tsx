import{useEffect,useState}from'react';import{Control,Status,sample,score,gaps,grade,parseImport,toCsv,dmarcVerdict}from'./lib';
const KEY='shieldledger-v1';
export default function App(){const[cs,setCs]=useState<Control[]>(()=>{try{return JSON.parse(localStorage.getItem(KEY)||'')||sample()}catch{return sample()}});
const[snaps,setSnaps]=useState<{date:string;score:number}[]>(()=>{try{return JSON.parse(localStorage.getItem(KEY+'-snap')||'[]')}catch{return[]}});
const[tab,setTab]=useState('Vault');const[domain,setDomain]=useState('example.com');const[msg,setMsg]=useState('');
useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(cs))},[cs]);useEffect(()=>{localStorage.setItem(KEY+'-snap',JSON.stringify(snaps))},[snaps]);
const s=score(cs),g=gaps(cs);
const upd=(id:string,p:Partial<Control>)=>setCs(cs.map(c=>c.id===id?{...c,...p,source:'manual'}:c));
async function dmarc(){setMsg('Checking DMARC live…');try{const r=await fetch(`https://cloudflare-dns.com/dns-query?name=_dmarc.${domain}&type=TXT`,{headers:{accept:'application/dns-json'}});const j=await r.json();const txt=(j.Answer||[]).map((a:any)=>a.data.replace(/"/g,''));const v=dmarcVerdict(txt);upd('dmarc',{status:v.status,evidence:v.detail+' (live DoH '+new Date().toISOString().slice(0,10)+')'});setMsg('DMARC: '+v.detail)}catch{setMsg('DMARC check failed — unknown, not faked')}}
function download(name:string,text:string){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text]));a.download=name;a.click()}
return <div className="wrap"><header><div className="shield">🛡</div><div><h1>SHIELDLEDGER</h1><p>Small-business security posture — score with evidence, fix first what matters.</p></div>
<nav>{['Vault','Controls','Plan','Vault Data'].map(t=><button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>{t}</button>)}</nav></header>
{tab==='Vault'&&<><section className="hero"><div className="score"><b>{s}</b><span>/100 · {grade(s)}</span><small>Weighted: yes=full, partial=half, no/unknown=0. Weights shown per control — no black box.</small></div>
<div><h2>Fix first</h2>{g.slice(0,4).map(c=><p key={c.id}><b>{c.name}</b> — loses {c.lost} pts · {c.fix} · {c.owner} · due {c.due}</p>)}</div>
<div><h2>Trend</h2>{snaps.length?snaps.map((x,i)=><p key={i}>{x.date}: {x.score}</p>):<p>No snapshots yet.</p>}<button onClick={()=>setSnaps([...snaps,{date:new Date().toISOString().slice(0,10),score:s}])}>Record snapshot</button></div></section>
<section className="card"><h2>Live DMARC check (your domain)</h2><input value={domain} onChange={e=>setDomain(e.target.value)}/><button onClick={dmarc}>Check DMARC live</button><p>{msg}</p></section></>}
{tab==='Controls'&&<section className="grid">{cs.map(c=><article key={c.id} className="card"><span className={'stamp '+c.status}>{c.status.toUpperCase()}</span><h3>{c.name}</h3><p>{c.category} · weight {c.weight} · {c.source}</p>
<select value={c.status} onChange={e=>upd(c.id,{status:e.target.value as Status})}>{['yes','partial','no','unknown'].map(x=><option key={x}>{x}</option>)}</select>
<input placeholder="Evidence" value={c.evidence} onChange={e=>upd(c.id,{evidence:e.target.value})}/>
<input placeholder="Owner" value={c.owner} onChange={e=>upd(c.id,{owner:e.target.value})}/><input type="date" value={c.due} onChange={e=>upd(c.id,{due:e.target.value})}/><p>{c.fix}</p></article>)}</section>}
{tab==='Plan'&&<section className="card print"><h2>Board report — posture {s}/100 ({grade(s)})</h2><p>Generated {new Date().toISOString().slice(0,10)}. Self-assessed with evidence notes; not a certification or audit.</p>
<table><thead><tr><th>Gap</th><th>Lost</th><th>Fix</th><th>Owner</th><th>Due</th></tr></thead><tbody>{g.map(c=><tr key={c.id}><td>{c.name}</td><td>{c.lost}</td><td>{c.fix}</td><td>{c.owner}</td><td>{c.due}</td></tr>)}</tbody></table>
<button onClick={()=>window.print()}>Print board report</button></section>}
{tab==='Vault Data'&&<section className="card"><h2>Evidence import / export</h2><p>Import CSV/JSON exports (e.g. from PatchLedger, SurfaceLedger, SeatWarden) — rows matched by control id, preview count shown.</p>
<input type="file" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;const r=parseImport(await f.text(),cs);setCs(r.updated);setMsg(`Imported: ${r.matched} controls matched`)}}/><p>{msg}</p>
<button onClick={()=>download('shieldledger.csv',toCsv(cs))}>Export CSV</button><button onClick={()=>download('shieldledger-backup.json',JSON.stringify({cs,snaps},null,2))}>JSON backup</button>
<button onClick={()=>{setCs(sample());setMsg('Samples loaded (labelled SAMPLE)')}}>Load samples</button></section>}
<footer>Local-first. Score is a transparent self-assessment aid, not compliance certification. Backend: Python FastAPI + PostgreSQL in server/.</footer></div>}
