import{useEffect,useMemo,useRef,useState}from'react';
import QRCode from'qrcode';
import{type Asset,type Settings,defaultSettings,samples,uid,todayISO,nextTag,bookValueMinor,warrantyState,refreshReasons,isOverdueReturn,ageYears,importAssets,toCsv,money,parseMac,macFlags,parseManuf,lookupOui,qrPayload,daysBetween}from'./lib';

const KEY='kitledger-v1';
type View='register'|'people'|'labels'|'import'|'vault';
const TYPES=['laptop','desktop','phone','tablet','monitor','server','network','peripheral','other'];
const STATUSES=['in-use','in-stock','in-repair','lost','retired','disposed'];
function load(){try{const r=localStorage.getItem(KEY);if(r)return JSON.parse(r)}catch{}return{assets:[],settings:defaultSettings,actor:''}}
function download(name:string,text:string,type='text/plain'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click()}

export default function App(){
 const init=useMemo(load,[]);
 const[assets,setAssets]=useState<Asset[]>((init.assets&&init.assets.length)?init.assets:(typeof location!=='undefined'&&location.hash.includes('samples')?samples():[]));
 const[settings,setSettings]=useState<Settings>({...defaultSettings,...init.settings});
 const[actor,setActor]=useState(init.actor||'');
 const[view,setView]=useState<View>('register');
 const[query,setQuery]=useState('');const[fStatus,setFStatus]=useState('all');const[fType,setFType]=useState('all');const[sort,setSort]=useState('tag');
 const[editing,setEditing]=useState<Asset|null>(null);
 const[msg,setMsg]=useState('');
 const[macInput,setMacInput]=useState('');const[macResult,setMacResult]=useState('');
 const[csvText,setCsvText]=useState('');const[importPreview,setImportPreview]=useState<any>(null);
 const[person,setPerson]=useState('');
 const[qrUrls,setQrUrls]=useState<Record<string,string>>({});
 useEffect(()=>{localStorage.setItem(KEY,JSON.stringify({assets,settings,actor}))},[assets,settings,actor]);
 useEffect(()=>{assets.forEach(a=>{if(!qrUrls[a.id])QRCode.toDataURL(qrPayload(a),{width:160,margin:1}).then(u=>setQrUrls(p=>({...p,[a.id]:u}))).catch(()=>{})})},[assets]);

 const today=todayISO();
 const stats=useMemo(()=>({
  total:assets.filter(a=>!['retired','disposed'].includes(a.status)).length,
  inUse:assets.filter(a=>a.status==='in-use').length,
  stock:assets.filter(a=>a.status==='in-stock').length,
  warranty90:assets.filter(a=>warrantyState(a,today).state==='expiring').length,
  overdue:assets.filter(a=>isOverdueReturn(a,today)).length,
  refresh:assets.filter(a=>refreshReasons(a,settings,today).length).length,
  lost:assets.filter(a=>a.status==='lost').length,
  book:assets.reduce((s,a)=>s+(bookValueMinor(a,settings,today)||0),0),
 }),[assets,settings,today]);
 const filtered=useMemo(()=>{let l=assets.filter(a=>(fStatus==='all'||a.status===fStatus)&&(fType==='all'||a.type===fType)&&(!query||JSON.stringify(a).toLowerCase().includes(query.toLowerCase())));
  l.sort((a,b)=>sort==='warranty'?(a.warrantyEnd||'9999').localeCompare(b.warrantyEnd||'9999'):sort==='age'?(a.purchaseDate||'9999').localeCompare(b.purchaseDate||'9999'):a.tag.localeCompare(b.tag));return l},[assets,query,fStatus,fType,sort]);
 const people=useMemo(()=>[...new Set(assets.map(a=>a.assignee).filter(Boolean))].sort(),[assets]);

 function saveAsset(a:Asset,event:string,note:string){
  const exists=assets.some(x=>x.id===a.id);
  const withHist={...a,history:[...a.history,{at:today,recordedAt:new Date().toISOString(),event,actor:actor||'self-declared: (unset)',note}]};
  setAssets(exists?assets.map(x=>x.id===a.id?withHist:x):[...assets,withHist]);setEditing(null);setMsg(`${a.tag} saved.`);
 }
 function blank():Asset{return{id:uid(),tag:nextTag(assets),type:'laptop',make:'',model:'',serial:'',mac:'',assignee:'',department:'',location:'',status:'in-stock',condition:'good',purchaseDate:'',costMinor:null,currency:settings.currency,warrantyEnd:'',expectedReturn:'',notes:'',history:[]}}
 async function macLookup(){
  const mac=parseMac(macInput);if(!mac){setMacResult('That does not look like a MAC address. Try AA:BB:CC:DD:EE:FF.');return}
  const flags=macFlags(mac);
  if(flags.locallyAdministered){setMacResult(`${mac} — locally administered / randomized address (phone privacy MAC). The prefix is not registered to a manufacturer; vendor lookup would be meaningless.`);return}
  setMacResult('Fetching IEEE OUI registry (Wireshark manuf, ~3 MB, cached by your browser)…');
  try{
   let text=localStorage.getItem('kitledger-manuf');
   if(!text){const r=await fetch('https://www.wireshark.org/download/automated/data/manuf');if(!r.ok)throw new Error('HTTP '+r.status);text=await r.text();try{localStorage.setItem('kitledger-manuf',text)}catch{}}
   const vendor=lookupOui(parseManuf(text),mac);
   setMacResult(vendor?`${mac} — prefix registered to ${vendor}. (Registry owner of the prefix; the device brand may differ.)`:`${mac} — prefix not found in the IEEE registry snapshot. Unknown stays unknown.`);
   if(vendor&&editing)setEditing({...editing,mac,make:editing.make||vendor.replace(/,? (Inc|Ltd|LLC|Corp|Corporation|GmbH)\.?$/i,'')});
  }catch(e:any){setMacResult('Registry fetch failed ('+e.message+'). Check connection and retry — nothing was guessed.')}
 }
 async function alerts(){
  const due=assets.filter(a=>warrantyState(a,today).state==='expiring'||isOverdueReturn(a,today));
  if(!due.length){setMsg('Nothing due in the next 90 days.');return}
  try{const{LocalNotifications}=await import('@capacitor/local-notifications');
   await LocalNotifications.requestPermissions();
   await LocalNotifications.schedule({notifications:due.slice(0,20).map((a,i)=>({id:1000+i,title:'KitLedger: '+a.tag,body:isOverdueReturn(a,today)?`Return overdue from ${a.assignee||'assignee'}`:`Warranty ends ${a.warrantyEnd}`,schedule:{at:new Date(Date.now()+60000)}}))});
   setMsg(`Scheduled ${Math.min(due.length,20)} alert(s).`);
  }catch{if('Notification'in window){await Notification.requestPermission();new Notification('KitLedger',{body:`${due.length} asset(s) need attention`})}setMsg(`${due.length} asset(s) need attention (web fallback).`)}
 }
 function doImport(apply:boolean){
  const r=importAssets(assets,csvText,actor||'import');
  if(apply){setAssets(r.assets);setImportPreview(null);setMsg(`Import applied: ${r.added} added, ${r.updated} updated, ${r.skipped.length} skipped.`)}
  else setImportPreview(r);
 }
 const printDoc=(title:string,body:string)=>{const w=window.open('','_blank');if(!w)return;w.document.write(`<html><head><title>${title}</title><style>body{font-family:monospace;padding:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:6px;text-align:left}.label{display:inline-block;border:2px dashed #333;padding:10px;margin:6px;text-align:center}</style></head><body>${body}<script>print()<\/script></body></html>`);w.document.close()};

 return<div className="app">
  <header>
   <div className="brand"><div className="taglogo">▣</div><div><h1>KIT<span>LEDGER</span></h1><p>Who has what · warranty · what's due back</p></div></div>
   <nav>{(['register','people','labels','import','vault']as View[]).map(v=><button key={v} className={view===v?'on':''} onClick={()=>setView(v)}>{v==='register'?'REGISTER':v==='people'?'PEOPLE':v==='labels'?'LABELS':v==='import'?'IMPORT':'VAULT'}</button>)}
   <button className="cta" onClick={()=>setEditing(blank())}>+ ASSET</button></nav>
  </header>
  <div className="barcode"/>
  {msg&&<div className="msg" onClick={()=>setMsg('')}>{msg}</div>}

  {view==='register'&&<>
   <section className="stats">
    {[['ACTIVE ASSETS',stats.total],['CHECKED OUT',stats.inUse],['IN STOCK',stats.stock],['WARRANTY ≤90D',stats.warranty90],['RETURN OVERDUE',stats.overdue],['REFRESH REVIEW',stats.refresh],['BOOK VALUE*',money(stats.book,settings.currency)]].map(([k,v])=><div key={k as string} className="stat"><b>{v}</b><span>{k}</span></div>)}
   </section>
   <p className="fine">*Straight-line estimate to {settings.salvagePct}% salvage — not accounting or tax advice. Unknown cost/warranty is shown as unknown, never zero.</p>
   <div className="toolbar">
    <input placeholder="Search tag, serial, person, model…" value={query} onChange={e=>setQuery(e.target.value)}/>
    <select value={fStatus} onChange={e=>setFStatus(e.target.value)}><option value="all">All status</option>{STATUSES.map(s=><option key={s}>{s}</option>)}</select>
    <select value={fType} onChange={e=>setFType(e.target.value)}><option value="all">All types</option>{TYPES.map(s=><option key={s}>{s}</option>)}</select>
    <select value={sort} onChange={e=>setSort(e.target.value)}><option value="tag">Sort: tag</option><option value="warranty">Sort: warranty</option><option value="age">Sort: oldest first</option></select>
    <button onClick={alerts}>ALERT ME</button>
    <button onClick={()=>printDoc('KitLedger register',`<h2>Asset register — ${today}</h2><table><tr><th>Tag</th><th>Asset</th><th>Serial</th><th>Assignee</th><th>Status</th><th>Warranty</th></tr>${assets.map(a=>`<tr><td>${a.tag}</td><td>${a.make} ${a.model}</td><td>${a.serial}</td><td>${a.assignee}</td><td>${a.status}</td><td>${a.warrantyEnd||'unknown'}</td></tr>`).join('')}</table>`)}>PRINT REGISTER</button>
   </div>
   {assets.length===0&&<div className="empty"><h2>EMPTY SHELF</h2><p>Register your first laptop, or import the spreadsheet you already have. Example: an employee leaves Friday — KitLedger lists exactly what must come back.</p>
    <button className="cta" onClick={()=>setEditing(blank())}>+ FIRST ASSET</button>{' '}
    <button onClick={()=>setView('import')}>IMPORT CSV</button>{' '}
    <button onClick={()=>setAssets(samples())}>LOAD LABELLED SAMPLES</button></div>}
   <section className="grid">{filtered.map(a=>{const w=warrantyState(a,today);const rr=refreshReasons(a,settings,today);const age=ageYears(a.purchaseDate,today);
    return<article key={a.id} className="card" onClick={()=>setEditing(a)}>
     <div className="hole"/><div className="cardtop"><span className="tagid">{a.tag}</span>{a.sample&&<span className="sample">SAMPLE</span>}<span className={'status s-'+a.status}>{a.status}</span></div>
     <h3>{a.make} {a.model||a.type}</h3>
     <div className="rows">
      <div><span>TYPE</span><b>{a.type}</b></div>
      <div><span>SERIAL</span><b>{a.serial||'unknown'}</b></div>
      <div><span>WITH</span><b>{a.assignee||'— stock —'}{a.department?' · '+a.department:''}</b></div>
      <div><span>LOCATION</span><b>{a.location||'—'}</b></div>
      <div><span>AGE</span><b>{age==null?'unknown':age.toFixed(1)+' years'}</b></div>
      <div><span>WARRANTY</span><b className={w.state==='expired'?'bad':w.state==='expiring'?'warn':''}>{a.warrantyEnd?`${a.warrantyEnd} (${w.days!>=0?w.days+'d left':Math.abs(w.days!)+'d ago'})`:'unknown'}</b></div>
      <div><span>BOOK VALUE*</span><b>{money(bookValueMinor(a,settings,today),a.currency)}</b></div>
     </div>
     {isOverdueReturn(a,today)&&<p className="flag bad">⚠ RETURN OVERDUE by {daysBetween(a.expectedReturn,today)}d</p>}
     {rr.length>0&&<p className="flag warn">REFRESH REVIEW — {rr.join('; ')}</p>}
     <div className="tear"/>
    </article>})}</section>
  </>}

  {view==='people'&&<section className="panel"><h2>PEOPLE & OFFBOARDING</h2>
   <p>Pick a person to see everything checked out to them — the leaving-day checklist.</p>
   <div className="chips">{people.map(p=><button key={p} className={person===p?'on':''} onClick={()=>setPerson(p)}>{p} ({assets.filter(a=>a.assignee===p&&a.status==='in-use').length})</button>)}{people.length===0&&<p className="fine">No assignees yet. Check an asset out to someone first.</p>}</div>
   {person&&<><table className="tbl"><thead><tr><th>Tag</th><th>Asset</th><th>Serial</th><th>Condition</th><th>Expected return</th><th>Returned / missing / waived</th></tr></thead>
    <tbody>{assets.filter(a=>a.assignee===person).map(a=><tr key={a.id}><td>{a.tag}</td><td>{a.make} {a.model}</td><td>{a.serial}</td><td>{a.condition}</td><td>{a.expectedReturn||'—'}</td><td>☐ returned ☐ missing ☐ waived</td></tr>)}</tbody></table>
    <button className="cta" onClick={()=>printDoc('Offboarding — '+person,`<h2>Offboarding checklist — ${person} — ${today}</h2><table><tr><th>Tag</th><th>Asset</th><th>Serial</th><th>Condition</th><th>Returned / Missing / Waived</th><th>Signature</th></tr>${assets.filter(a=>a.assignee===person).map(a=>`<tr><td>${a.tag}</td><td>${a.make} ${a.model}</td><td>${a.serial}</td><td>${a.condition}</td><td>☐ / ☐ / ☐</td><td></td></tr>`).join('')}</table><p>History in KitLedger is append-only but not tamper-proof; actor names are self-declared.</p>`)}>PRINT OFFBOARDING FORM</button></>}
  </section>}

  {view==='labels'&&<section className="panel"><h2>ASSET LABELS</h2>
   <p>Printable QR labels. The QR encodes only the asset tag — no personal data. Scan with any phone camera, then search the tag here. In-app camera scanning is not in v1; manual tag entry always works.</p>
   <button className="cta" onClick={()=>printDoc('KitLedger labels',assets.map(a=>`<div class="label"><img src="${qrUrls[a.id]||''}" width="110"/><br/><b>${a.tag}</b><br/>${a.make} ${a.model}</div>`).join(''))}>PRINT LABEL SHEET</button>
   <div className="labels">{assets.map(a=><div key={a.id} className="labelcard">{qrUrls[a.id]&&<img src={qrUrls[a.id]} alt={'QR '+a.tag}/>}<b>{a.tag}</b><span>{a.make} {a.model}</span></div>)}</div>
  </section>}

  {view==='import'&&<section className="panel"><h2>IMPORT & MAC LOOKUP</h2>
   <h3>Spreadsheet CSV import</h3>
   <p className="fine">Columns recognised: tag, type, make, model, serial, mac, assignee, department, location, status, condition, purchaseDate, cost, currency, warrantyEnd, expectedReturn, notes. Preview first — conflicts are blocked, placeholder serials never auto-match, blank cells leave existing values unchanged, re-importing the same file adds nothing.</p>
   <input type="file" accept=".csv,text/csv" onChange={async e=>{const f=e.target.files?.[0];if(f)setCsvText(await f.text())}}/>
   <textarea rows={7} placeholder={'tag,type,make,model,serial,assignee,cost,purchaseDate,warrantyEnd\nKIT-1000,laptop,Dell,Latitude 5440,5CD1234ABC,Alice,1150,2024-01-15,2027-01-14'} value={csvText} onChange={e=>setCsvText(e.target.value)}/>
   <div className="row"><button onClick={()=>doImport(false)}>PREVIEW</button><button className="cta" disabled={!importPreview} onClick={()=>doImport(true)}>APPLY IMPORT</button></div>
   {importPreview&&<div className="preview"><p><b>{importPreview.added}</b> to add · <b>{importPreview.updated}</b> to update · <b>{importPreview.skipped.length}</b> skipped</p>
    {importPreview.skipped.map((s:any,i:number)=><p key={i} className="bad">Row {s.row}: {s.reason}</p>)}
    {importPreview.warnings.map((s:string,i:number)=><p key={i} className="warn">{s}</p>)}</div>}
   <h3>MAC vendor lookup</h3>
   <p className="fine">Paste a MAC address from a laptop/phone/network device. Source: Wireshark manuf registry (IEEE OUI), fetched live, no key. Randomized phone MACs are detected and explained.</p>
   <div className="row"><input placeholder="3C:22:FB:00:00:01" value={macInput} onChange={e=>setMacInput(e.target.value)}/><button className="cta" onClick={macLookup}>LOOK UP</button></div>
   {macResult&&<p className="preview">{macResult}</p>}
  </section>}

  {view==='vault'&&<section className="panel"><h2>VAULT & SETTINGS</h2>
   <label>Your name (actor label on history — self-declared, not verified identity)<input value={actor} onChange={e=>setActor(e.target.value)} placeholder="e.g. IT — Sam"/></label>
   <div className="row">
    <label>Currency<input value={settings.currency} onChange={e=>setSettings({...settings,currency:e.target.value.toUpperCase()})}/></label>
    <label>Refresh review age (years)<input type="number" value={settings.refreshAgeYears} onChange={e=>setSettings({...settings,refreshAgeYears:+e.target.value||4})}/></label>
    <label>Salvage %<input type="number" value={settings.salvagePct} onChange={e=>setSettings({...settings,salvagePct:+e.target.value||0})}/></label>
   </div>
   <p className="fine">Depreciation life (months): laptop/desktop 36 · phone/tablet 24 · monitor 60 · server/network 72. Estimate only.</p>
   <div className="row">
    <button onClick={()=>download('kitledger.csv',toCsv(assets),'text/csv')}>EXPORT CSV</button>
    <button onClick={()=>download('kitledger-backup.json',JSON.stringify({assets,settings},null,2),'application/json')}>JSON BACKUP</button>
    <label className="filebtn">RESTORE JSON<input type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];if(!f)return;try{const d=JSON.parse(await f.text());if(Array.isArray(d.assets)){setAssets(d.assets);if(d.settings)setSettings({...defaultSettings,...d.settings});setMsg('Backup restored.')}}catch{setMsg('That file is not a KitLedger backup.')}}}/></label>
    <button onClick={()=>setAssets([...assets,...samples()])}>ADD SAMPLES</button>
    <button className="danger" onClick={()=>{if(confirm('Remove labelled samples only?'))setAssets(assets.filter(a=>!a.sample))}}>REMOVE SAMPLES</button>
    <button className="danger" onClick={()=>{if(confirm('Delete ALL assets on this device? Export a backup first.'))setAssets([])}}>CLEAR EVERYTHING</button>
   </div>
   <p className="fine">Privacy: data lives on this device only. No login, no cloud. MAC lookup sends only the MAC prefix registry fetch (whole registry downloaded, your MAC is matched locally). History is append-only in-app, not tamper-proof.</p>
   <p className="fine">KitLedger v0.1.0 · App #006 of the SaaS 200 campaign · local-first, no login</p>
  </section>}

  {editing&&<Editor a={editing} setA={setEditing} save={saveAsset} macLookup={macLookup} macInput={macInput} setMacInput={setMacInput} macResult={macResult}/>}
  <footer>KitLedger v0.1.0 · App #006 · local-first, no login</footer>
 </div>
}
function Editor({a,setA,save,macLookup,macInput,setMacInput,macResult}:any){
 const f=(k:string,v:any)=>setA({...a,[k]:v});
 return<div className="overlay" onClick={()=>setA(null)}><div className="drawer" onClick={e=>e.stopPropagation()}>
  <h2>{a.tag} — {a.make} {a.model}</h2>
  <div className="form">
   <label>Tag<input value={a.tag} onChange={e=>f('tag',e.target.value)}/></label>
   <label>Type<select value={a.type} onChange={e=>f('type',e.target.value)}>{TYPES.map(t=><option key={t}>{t}</option>)}</select></label>
   <label>Make<input value={a.make} onChange={e=>f('make',e.target.value)}/></label>
   <label>Model<input value={a.model} onChange={e=>f('model',e.target.value)}/></label>
   <label>Serial<input value={a.serial} onChange={e=>f('serial',e.target.value)}/></label>
   <label>MAC<input value={a.mac} onChange={e=>{f('mac',e.target.value);setMacInput(e.target.value)}} placeholder="AA:BB:CC:DD:EE:FF"/></label>
   <label>Status<select value={a.status} onChange={e=>f('status',e.target.value)}>{STATUSES.map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Condition<select value={a.condition} onChange={e=>f('condition',e.target.value)}>{['new','good','fair','poor','damaged'].map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Assignee<input value={a.assignee} onChange={e=>f('assignee',e.target.value)}/></label>
   <label>Department<input value={a.department} onChange={e=>f('department',e.target.value)}/></label>
   <label>Location<input value={a.location} onChange={e=>f('location',e.target.value)}/></label>
   <label>Expected return<input type="date" value={a.expectedReturn} onChange={e=>f('expectedReturn',e.target.value)}/></label>
   <label>Purchase date<input type="date" value={a.purchaseDate} onChange={e=>f('purchaseDate',e.target.value)}/></label>
   <label>Cost ({a.currency})<input type="number" step="0.01" value={a.costMinor==null?'':a.costMinor/100} onChange={e=>f('costMinor',e.target.value===''?null:Math.round(+e.target.value*100))} placeholder="unknown"/></label>
   <label>Warranty end<input type="date" value={a.warrantyEnd} onChange={e=>f('warrantyEnd',e.target.value)}/></label>
   <label>Notes<input value={a.notes} onChange={e=>f('notes',e.target.value)}/></label>
  </div>
  <div className="row"><button onClick={macLookup}>MAC → MANUFACTURER</button>{macResult&&<span className="fine">{macResult}</span>}</div>
  <div className="row wrap">
   <button className="cta" onClick={()=>save(a,a.history.length?'edited':'created','Saved from editor')}>SAVE</button>
   <button onClick={()=>save({...a,status:'in-use'},'check-out',`Checked out to ${a.assignee||'(no assignee set)'} condition ${a.condition}`)}>CHECK OUT</button>
   <button onClick={()=>save({...a,status:'in-stock',assignee:'',expectedReturn:''},'check-in',`Returned, condition ${a.condition}`)}>CHECK IN</button>
   <button onClick={()=>save({...a,status:'in-repair'},'repair','Sent for repair')}>REPAIR</button>
   <button onClick={()=>{const r=prompt('Retire reason (kept in history, never hard-deleted):');if(r)save({...a,status:'retired',assignee:''},'retired',r)}}>RETIRE</button>
   <button onClick={()=>setA(null)}>CLOSE</button>
  </div>
  {a.history.length>0&&<><h3>History (append-only)</h3><ul className="hist">{[...a.history].reverse().map((h:any,i:number)=><li key={i}><b>{h.at}</b> {h.event} — {h.note} <span>({h.actor})</span></li>)}</ul></>}
 </div></div>
}
