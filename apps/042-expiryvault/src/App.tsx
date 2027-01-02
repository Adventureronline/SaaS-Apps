import { useEffect, useMemo, useState } from 'react';
import { VaultDoc, assess, metrics, costForecast, timeline, parseImport, rowsToDocs, mergeImport, renewDoc, toIcs, toMarkdown, toCsv, backup, restore, sampleDocs, maskNumber, CHECKLIST, CHECK_LABELS, uid, todayLocal } from './lib';

const KEY='expiryvault-v1';
function load():VaultDoc[]{try{const s=localStorage.getItem(KEY);if(s){const j=JSON.parse(s);if(Array.isArray(j))return j}}catch{}return sampleDocs()}
function download(name:string,text:string,type='text/plain'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();URL.revokeObjectURL(a.href)}
const empty={title:'',category:'passport',holder:'',issuer:'',number:'',expiresOn:'',lifetime:false,leadDays:'60',cost:'',currency:'INR'};

export default function App(){
  const [docs,setDocs]=useState<VaultDoc[]>(load);
  const [form,setForm]=useState(empty); const [editId,setEditId]=useState('');
  const [msg,setMsg]=useState(''); const [preview,setPreview]=useState<any>(null);
  const [search,setSearch]=useState('');
  useEffect(()=>{try{localStorage.setItem(KEY,JSON.stringify(docs))}catch{setMsg('Storage full — export a backup now.')}},[docs]);
  const today=todayLocal(); const m=metrics(docs,today); const fc=costForecast(docs,today);
  const real=docs.filter(d=>!d.sample); const shown=(real.length?timeline(docs,today):docs.map(d=>({doc:d,a:assess(d,today)})))
    .filter(({doc:d})=>!search||(d.title+d.holder+d.category).toLowerCase().includes(search.toLowerCase()));

  const submit=()=>{
    if(!form.title.trim()){setMsg('Title required.');return}
    const masked=maskNumber(form.number);
    if(masked.refused){setMsg('Full document/card number refused — enter last 4 only.');return}
    const row={title:form.title,category:form.category,holder:form.holder,issuer:form.issuer,number:masked.last4,
      expiry:form.lifetime?'lifetime':form.expiresOn,lead_days:form.leadDays,cost:form.cost,currency:form.currency};
    const {docs:nd,skipped}=rowsToDocs([row],'manual');
    if(skipped.length){setMsg(skipped[0].reason);return}
    if(editId){setDocs(ds=>ds.map(d=>d.id===editId?{...nd[0],id:d.id,checklist:d.checklist,history:d.history,supersededBy:d.supersededBy}:d));setMsg('Updated.')}
    else setDocs(ds=>mergeImport(ds,nd).docs),setMsg('Added — sample data purged.');
    setForm(empty);setEditId('');
  };
  const onFile=async(f:File)=>{const text=await f.text();
    if(text.includes('"app": "expiryvault"')||text.includes('"app":"expiryvault"')){
      if(!confirm('Restore backup? Replaces current documents.'))return;
      try{setDocs(restore(text));setMsg('Backup restored.')}catch{setMsg('Restore failed — invalid backup.')}return}
    const r=rowsToDocs(parseImport(text),'import:'+f.name);
    setPreview({...r,file:f.name});};
  const applyPreview=()=>{const mrg=mergeImport(docs,preview.docs);setDocs(mrg.docs);
    setMsg(`Imported: ${mrg.added} added, ${mrg.updated} updated, ${preview.skipped.length} skipped, ${preview.refusedNumbers} full numbers refused.`);setPreview(null)};
  const renew=(d:VaultDoc)=>{const nd=prompt('New expiry date (YYYY-MM-DD) for '+d.title);if(!nd)return;
    const {oldDoc,newDoc}=renewDoc(d,nd,null);setDocs(ds=>[...ds.map(x=>x.id===d.id?oldDoc:x),newDoc]);setMsg('Renewed — old copy superseded, never alerts.')};
  const toggleCheck=(d:VaultDoc,k:string)=>setDocs(ds=>ds.map(x=>x.id===d.id?{...x,checklist:{...x.checklist,[k]:!x.checklist[k]}}:x));

  return <main>
    <header><div className="dial" aria-hidden>◉</div><div><h1>ExpiryVault</h1>
      <p>Document expiry &amp; renewal vault — renew-by dates, not expiry surprises. Numbers stored masked (last 4 only).</p></div></header>
    {msg&&<p className="msg" role="status">{msg}</p>}
    <section className="cards">
      <div className="card"><b>{m?m.total:'—'}</b><span>documents{m?'':' (sample only)'}</span></div>
      <div className="card bad"><b>{m?m.counts.overdue:'—'}</b><span>overdue</span></div>
      <div className="card warn"><b>{m?m.counts['renew-now']+m.counts.expiring:'—'}</b><span>renew now / soon</span></div>
      <div className="card"><b>{m?m.counts.unknown:'—'}</b><span>unknown date</span></div>
      <div className="card"><b>{m?m.counts.lifetime:'—'}</b><span>lifetime</span></div>
    </section>
    <section className="panel"><h2>{editId?'Edit document':'Add document'}</h2>
      <div className="grid">
        <input aria-label="Title" placeholder="Title (e.g. Passport)" value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/>
        <select aria-label="Category" value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>
          {['passport','licence','permit','warranty','membership','insurance','certificate','other'].map(c=><option key={c}>{c}</option>)}</select>
        <input aria-label="Holder" placeholder="Holder" value={form.holder} onChange={e=>setForm({...form,holder:e.target.value})}/>
        <input aria-label="Issuer" placeholder="Issuer" value={form.issuer} onChange={e=>setForm({...form,issuer:e.target.value})}/>
        <input aria-label="Last 4 only" placeholder="Last 4 only (never full number)" maxLength={9} value={form.number} onChange={e=>setForm({...form,number:e.target.value})}/>
        <label><input type="checkbox" checked={form.lifetime} onChange={e=>setForm({...form,lifetime:e.target.checked})}/> Lifetime / no expiry</label>
        {!form.lifetime&&<input aria-label="Expiry" type="date" value={form.expiresOn} onChange={e=>setForm({...form,expiresOn:e.target.value})}/>}
        <input aria-label="Lead days" type="number" min="0" placeholder="Renewal lead days" value={form.leadDays} onChange={e=>setForm({...form,leadDays:e.target.value})}/>
        <input aria-label="Renewal cost" type="number" min="0" placeholder="Renewal cost" value={form.cost} onChange={e=>setForm({...form,cost:e.target.value})}/>
        <input aria-label="Currency" placeholder="Currency" value={form.currency} onChange={e=>setForm({...form,currency:e.target.value})}/>
      </div>
      <button onClick={submit}>{editId?'Save':'Add to vault'}</button>
      {editId&&<button onClick={()=>{setEditId('');setForm(empty)}}>Cancel edit</button>}
    </section>
    <section className="panel"><h2>Import / export</h2>
      <label className="file">Import CSV/JSON or restore backup<input type="file" accept=".csv,.json,.ndjson,.txt" onChange={e=>e.target.files?.[0]&&onFile(e.target.files[0])}/></label>
      {preview&&<div className="preview"><p>{preview.file}: {preview.docs.length} ready, {preview.skipped.length} skipped
        {preview.skipped.slice(0,5).map((s:any)=>` · row ${s.row}: ${s.reason}`).join('')}
        {preview.refusedNumbers?` · ${preview.refusedNumbers} full numbers refused`:''}</p>
        <button onClick={applyPreview}>Apply import</button><button onClick={()=>setPreview(null)}>Cancel</button></div>}
      <div className="row">
        <button onClick={()=>{const r=toIcs(docs,today);download('expiryvault-renewals.ics',r.ics,'text/calendar');setMsg(`Calendar: ${r.included} renewals, ${r.excluded} excluded (lifetime/unknown/superseded).`)}}>Calendar .ics</button>
        <button onClick={()=>download('expiryvault-plan.md',toMarkdown(docs,today))}>Renewal plan .md</button>
        <button onClick={()=>download('expiryvault.csv',toCsv(docs,today),'text/csv')}>CSV</button>
        <button onClick={()=>download('expiryvault-backup.json',backup(docs),'application/json')}>Backup</button>
        <button onClick={()=>{if(confirm('Reload SAMPLE data? Replaces current.'))setDocs(sampleDocs())}}>Reload sample</button>
        <button onClick={()=>{if(confirm('Clear all documents?'))setDocs([])}}>Clear</button>
      </div>
      <h3>Cost forecast</h3>
      {fc.rows.length?fc.rows.map(r=><p key={r.period}>{r.period}: <b>{r.total}</b></p>):<p>No dated, priced renewals yet.</p>}
      {fc.unknownCost>0&&<p>Unknown cost: {fc.unknownCost} — excluded, never zeroed.</p>}
      {fc.unknownDate>0&&<p>Unknown expiry: {fc.unknownDate}.</p>}
    </section>
    <section className="panel"><h2>Vault timeline</h2>
      <input aria-label="Search" placeholder="Search title / holder / category" value={search} onChange={e=>setSearch(e.target.value)}/>
      {shown.map(({doc:d,a})=><article key={d.id} className={'doc '+a.state}>
        <div className="dochead"><b>{d.title}</b>{d.sample&&<span className="tag">SAMPLE</span>}
          <span className="state">{a.state}</span></div>
        <p>{d.category}{d.holder?` · ${d.holder}`:''}{d.issuer?` · ${d.issuer}`:''}{d.last4?` · ····${d.last4}`:''}
          {d.lifetime?' · lifetime':d.expiresOn?` · expires ${d.expiresOn}`:' · expiry unknown'}
          {a.renewBy?` · renew by ${a.renewBy}`:''}
          {d.renewalCost!=null?` · ${d.currency||'UNKNOWN'} ${d.renewalCost}`:' · cost unknown'}</p>
        <p className="reasons">{a.reasons.join(' · ')} · source {d.source}</p>
        {!d.sample&&!['superseded','archived','lifetime'].includes(a.state)&&<div className="checks">
          {CHECKLIST.map(k=><label key={k}><input type="checkbox" checked={!!d.checklist[k]} onChange={()=>toggleCheck(d,k)}/> {CHECK_LABELS[k]}</label>)}
        </div>}
        {d.history.length>0&&<p className="reasons">{d.history.slice(-3).map(h=>`${h.action} ${h.at.slice(0,10)}`).join(' · ')}</p>}
        {!d.sample&&<div className="row">
          <button onClick={()=>{setEditId(d.id);setForm({title:d.title,category:d.category,holder:d.holder,issuer:d.issuer,number:d.last4,expiresOn:d.expiresOn??'',lifetime:d.lifetime,leadDays:String(d.leadDays??''),cost:String(d.renewalCost??''),currency:d.currency})}}>Edit</button>
          {!d.supersededBy&&<button onClick={()=>renew(d)}>Renew…</button>}
          <button onClick={()=>{if(confirm('Delete '+d.title+'?'))setDocs(ds=>ds.filter(x=>x.id!==d.id))}}>Delete</button>
        </div>}
      </article>)}
      {!shown.length&&<p>Vault empty — add or import a document.</p>}
    </section>
    <footer>Local-first. Full passport/card numbers are refused; only last 4 stored. Unknown expiry never reads safe.</footer>
  </main>;
}
