import{useEffect,useMemo,useRef,useState}from'react';
import QRCode from'qrcode';
import{type Asset,type Settings,type StocktakeSession,ASSET_TYPES,STATUSES,defaultSettings,samples,uid,todayISO,nextTag,bookValueMinor,warrantyState,refreshReasons,isOverdueReturn,ageYears,importAssets,toCsv,money,parseMac,classifyMac,parseManuf,lookupOui,qrPayload,parseQrPayload,daysBetween,normKey,isJunkSerial,normalizeAsset,isISODate,realAssets,sampleAssets,purgeSamples,fleetBookValueMinor,collectEverUsedTags,tagWasEverUsed,makeBackup,parseBackup,startStocktake,recordStocktakeScan,stocktakeSummary,finishStocktake,stocktakeCsv,normalizeStocktakeSession}from'./lib';

const KEY='kitvault-v1';
const LEGACY_KEY='kitledger-v1'; // pre-rename storage: migrated once, then removed
type View='register'|'people'|'labels'|'stocktake'|'import'|'vault';
const TYPES=ASSET_TYPES;
function load(){
 try{
  let raw=localStorage.getItem(KEY);
  if(!raw){const legacy=localStorage.getItem(LEGACY_KEY);if(legacy){raw=legacy;localStorage.setItem(KEY,legacy);localStorage.removeItem(LEGACY_KEY)}}
  if(raw){const d=JSON.parse(raw);const assets=(Array.isArray(d.assets)?d.assets:[]).map(normalizeAsset).filter(Boolean)as Asset[];
   return{assets,settings:d.settings||{},actor:typeof d.actor==='string'?d.actor:'',
    everUsedTags:collectEverUsedTags(assets,Array.isArray(d.everUsedTags)?d.everUsedTags:[]),
    stocktake:normalizeStocktakeSession(d.stocktake)}}
 }catch{}
 return{assets:[],settings:{},actor:'',everUsedTags:[]as string[],stocktake:null}
}
function download(name:string,text:string,type='text/plain'){const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
const escHtml=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c] as string));

export default function App(){
 const init=useMemo(load,[]);
 const[assets,setAssets]=useState<Asset[]>((init.assets&&init.assets.length)?init.assets:(typeof location!=='undefined'&&location.hash.includes('samples')?samples():[]));
 const[settings,setSettings]=useState<Settings>({...defaultSettings,...init.settings,lifeMonths:{...defaultSettings.lifeMonths,...(init.settings?.lifeMonths||{})}});
 const[actor,setActor]=useState(init.actor||'');
 const[view,setView]=useState<View>('register');
 const[query,setQuery]=useState('');const[fStatus,setFStatus]=useState('all');const[fType,setFType]=useState('all');const[sort,setSort]=useState('tag');
 const[editing,setEditing]=useState<Asset|null>(null);
 const[msg,setMsg]=useState('');
 const[macInput,setMacInput]=useState('');const[macResult,setMacResult]=useState('');
 const[csvText,setCsvText]=useState('');const[importPreview,setImportPreview]=useState<any>(null);
 const[person,setPerson]=useState('');
 const[everUsedTags,setEverUsedTags]=useState<string[]>(init.everUsedTags||[]);
 const[stocktake,setStocktake]=useState<StocktakeSession|null>(init.stocktake||null);
 const[scanMsg,setScanMsg]=useState('');const[manualTag,setManualTag]=useState('');const[lastSeenTag,setLastSeenTag]=useState('');
 const[qrUrls,setQrUrls]=useState<Record<string,{payload:string,url:string}>>({});
 useEffect(()=>{try{localStorage.setItem(KEY,JSON.stringify({assets,settings,actor,everUsedTags,stocktake}))}catch{setMsg('Storage is full on this device — export a JSON backup from Vault.')} },[assets,settings,actor,everUsedTags,stocktake]);
 // Regenerate a label whenever its tag changes, so a printed QR never encodes a stale tag.
 useEffect(()=>{assets.forEach(a=>{const payload=qrPayload(a);if(qrUrls[a.id]?.payload!==payload)QRCode.toDataURL(payload,{width:160,margin:1}).then(url=>setQrUrls(p=>({...p,[a.id]:{payload,url}}))).catch(()=>{})})},[assets]);

 const today=todayISO();
 const real=realAssets(assets);const sampleCount=sampleAssets(assets).length;
 const active=real.filter(a=>!['retired','disposed'].includes(a.status));
 const stats=useMemo(()=>{const book=fleetBookValueMinor(assets,settings,today);return{
  // Totals count REAL assets only — samples never mix in.
  total:active.length,
  inUse:real.filter(a=>a.status==='in-use').length,
  stock:real.filter(a=>a.status==='in-stock').length,
  warranty90:active.filter(a=>warrantyState(a,today).state==='expiring').length,
  overdue:real.filter(a=>isOverdueReturn(a,today)).length,
  refresh:real.filter(a=>refreshReasons(a,settings,today).length).length,
  lost:real.filter(a=>a.status==='lost').length,
  // Unknown cost/date never reads as 0, and currencies are never added together.
  book:book.totalMinor,bookKnown:book.known,bookUnknown:book.unknown,otherCurrency:book.otherCurrency,
 }},[assets,settings,today]);
 const filtered=useMemo(()=>{
  const qrTag=parseQrPayload(query); // pasted/scanned KITVAULT: or legacy KITLEDGER: label
  const q=(qrTag||query).trim().toLowerCase();
  const l=assets.filter(a=>(fStatus==='all'||a.status===fStatus)&&(fType==='all'||a.type===fType)&&(!q||[a.tag,a.name,a.type,a.make,a.model,a.serial,a.mac,a.assignee,a.department,a.location,a.status,a.condition,a.notes,a.source].join(' ').toLowerCase().includes(q)));
  l.sort((a,b)=>sort==='warranty'?(a.warrantyEnd||'9999').localeCompare(b.warrantyEnd||'9999'):sort==='age'?(a.purchaseDate||'9999').localeCompare(b.purchaseDate||'9999'):a.tag.localeCompare(b.tag,undefined,{numeric:true}));return l},[assets,query,fStatus,fType,sort]);
 const people=useMemo(()=>[...new Set(assets.filter(a=>['in-use','in-repair','lost'].includes(a.status)).map(a=>a.assignee).filter(Boolean))].sort(),[assets]);
 const onlySamples=assets.length>0&&assets.every(a=>a.sample);

 function saveAsset(a:Asset,event:string,note:string):boolean{
  if(!a.tag.trim()){setMsg('Every asset needs a tag (e.g. KIT-0001).');return false}
  const dupTag=assets.find(x=>x.id!==a.id&&normKey(x.tag)===normKey(a.tag));
  if(dupTag){setMsg(`Tag ${a.tag} is already used by ${dupTag.make} ${dupTag.model} — tags must be unique or labels and imports get confused.`);return false}
  if(a.serial&&!isJunkSerial(a.serial)){const dupSerial=assets.find(x=>x.id!==a.id&&!isJunkSerial(x.serial)&&normKey(x.serial)===normKey(a.serial));if(dupSerial){setMsg(`Serial ${a.serial} is already on ${dupSerial.tag} — check for a duplicate record.`);return false}}
  if(a.costMinor!=null&&a.costMinor<0){setMsg('Cost cannot be negative — leave it blank if unknown.');return false}
  if(isISODate(a.purchaseDate)&&isISODate(a.warrantyEnd)&&a.warrantyEnd<a.purchaseDate){setMsg('Warranty end is before the purchase date — check those two dates.');return false}
  if(event==='check-out'&&!a.assignee.trim()){setMsg('Check-out needs a person: fill in Assignee first, so you know who has it.');return false}
  const clean={...a,tag:a.tag.trim(),currency:(a.currency||settings.currency).toUpperCase().slice(0,3)};
  const existing=assets.find(x=>x.id===a.id);
  // A retired/deleted tag number is never reused for a different asset.
  if(!clean.sample&&(!existing||normKey(existing.tag)!==normKey(clean.tag))&&tagWasEverUsed(clean.tag,everUsedTags)){
   setMsg(`Tag ${clean.tag} was used before (retired or deleted) and is never reused — its old printed label may still exist. Next free tag: ${nextTag(real,everUsedTags)}.`);return false}
  const nowIso=new Date().toISOString();
  const withHist={...clean,source:existing?clean.source||'Manual entry':'Manual entry',checkedAt:existing?clean.checkedAt:nowIso,
   history:[...a.history,{at:today,recordedAt:nowIso,event,actor:actor||'self-declared: (unset)',note}]};
  // First real asset auto-clears SAMPLE data.
  const firstReal=!clean.sample&&real.length===0&&sampleCount>0;
  const baseAssets=firstReal?purgeSamples(assets).assets:assets;
  const nextAssets=baseAssets.some(x=>x.id===a.id)?baseAssets.map(x=>x.id===a.id?withHist:x):[...baseAssets,withHist];
  setAssets(nextAssets);
  setEverUsedTags(collectEverUsedTags(nextAssets,everUsedTags));
  setEditing(null);setMsg(`${clean.tag} saved.${firstReal?' Labelled samples cleared — this is your first real asset.':''}`);return true;
 }
 function blank():Asset{return{id:uid(),tag:nextTag(real,everUsedTags),name:'',source:'',checkedAt:'',type:'laptop',make:'',model:'',serial:'',mac:'',assignee:'',department:'',location:'',status:'in-stock',condition:'good',purchaseDate:'',costMinor:null,currency:settings.currency,warrantyEnd:'',expectedReturn:'',notes:'',history:[]}}
 async function macLookup(){
  const mac=parseMac(macInput);if(!mac){setMacResult('That does not look like a MAC address. Try AA:BB:CC:DD:EE:FF (colons, hyphens, Cisco dots, or bare hex all work).');return}
  const kind=classifyMac(mac);
  if(kind==='broadcast'){setMacResult(`${mac} — the broadcast address, not a device. Every device listens to it; it has no manufacturer.`);return}
  if(kind==='zero'){setMacResult(`${mac} — all zeros is a placeholder (unconfigured / not read yet), not a real device address.`);return}
  if(kind==='multicast'){setMacResult(`${mac} — a multicast group address (traffic to many devices), not one device's manufacturer prefix.`);return}
  if(kind==='locally-administered'){setMacResult(`${mac} — locally administered / randomized address (phone privacy MAC). The prefix is not registered to a manufacturer; vendor lookup would be meaningless.`);return}
  setMacResult('Fetching IEEE OUI registry (Wireshark manuf, ~3.2 MB, browser-cached for 4 hours)…');
  try{
   try{localStorage.removeItem('kitledger-manuf');localStorage.removeItem('kitvault-manuf')}catch{} // pre-fix forever-cache: drop it, it went stale
   const r=await fetch('https://www.wireshark.org/download/automated/data/manuf');if(!r.ok)throw new Error('HTTP '+r.status);
   const text=await r.text();const stamp=r.headers.get('last-modified');
   const vendor=lookupOui(parseManuf(text),mac);
   const checkedAt=new Date().toLocaleString();
   const asOf=` Source: Wireshark manuf registry (IEEE OUI)${stamp?', snapshot '+new Date(stamp).toISOString().slice(0,10):''}; checked ${checkedAt}.`;
   // First real live check auto-clears SAMPLE data.
   if(real.length===0&&sampleCount>0){setAssets(purgeSamples(assets).assets);setMsg('Labelled samples cleared — first real live check.')}
   if(vendor&&/^private$/i.test(vendor.trim()))setMacResult(`${mac} — prefix is registered privately; the IEEE does not publish the owner.${asOf}`);
   else setMacResult(vendor?`${mac} — prefix registered to ${vendor}. (Registry owner of the prefix; the device brand may differ — e.g. a Lenovo laptop can carry its ODM maker's prefix.)${asOf}`:`${mac} — prefix not found in the IEEE registry. Unknown stays unknown — check the address was copied correctly.${asOf}`);
   if(vendor&&!/^private$/i.test(vendor.trim()))setEditing(prev=>prev?{...prev,mac,make:prev.make||vendor.replace(/,? (Inc|Ltd|LLC|Corp|Corporation|GmbH)\.?$/i,'')}:prev);
  }catch(e:any){setMacResult('Registry fetch failed ('+e.message+'). Check connection and retry — nothing was guessed.')}
 }
 async function alerts(){
  const due=active.filter(a=>warrantyState(a,today).state==='expiring'||isOverdueReturn(a,today));
  if(!due.length){setMsg('Nothing due in the next 90 days.');return}
  try{const{LocalNotifications}=await import('@capacitor/local-notifications');
   const perm=await LocalNotifications.requestPermissions();
   if(perm.display!=='granted')throw new Error('permission not granted');
   await LocalNotifications.schedule({notifications:due.slice(0,20).map((a,i)=>({id:1000+i,title:'KitVault: '+a.tag,body:isOverdueReturn(a,today)?`Return overdue from ${a.assignee||'assignee'}`:`Warranty ends ${a.warrantyEnd}`,schedule:{at:new Date(Date.now()+60000)}}))});
   setMsg(`Scheduled ${Math.min(due.length,20)} alert(s).`);
  }catch{if('Notification'in window){await Notification.requestPermission();new Notification('KitVault',{body:`${due.length} asset(s) need attention`})}setMsg(`${due.length} asset(s) need attention (web fallback).`)}
 }
 function doImport(apply:boolean){
  const r=importAssets(assets,csvText,actor||'import',{everUsedTags});
  if(apply){setAssets(r.assets);setEverUsedTags(collectEverUsedTags(r.assets,everUsedTags));setImportPreview(null);
   setMsg(`Import applied (${r.presetLabel}): ${r.added} added, ${r.updated} updated, ${r.skipped.length} skipped.${r.samplesPurged?` ${r.samplesPurged} sample(s) cleared — first real import.`:''}`)}
  else setImportPreview(r);
 }
 function recordScan(raw:string){
  if(!stocktake){setScanMsg('Start a stocktake first, then scan or type tags.');return}
  const r=recordStocktakeScan(stocktake,assets,raw);
  setStocktake(r.session);setScanMsg(r.message);if(r.outcome==='seen')setLastSeenTag(r.tag);
 }
 function finishCurrentStocktake(){
  if(!stocktake||stocktake.finishedAt)return;
  const r=finishStocktake(stocktake,assets,actor||'stocktake');
  setStocktake(r.session);setAssets(r.assets);
  const sum=stocktakeSummary(r.session,r.assets);
  setScanMsg(`Stocktake finished: ${sum.seen.length}/${sum.expected} seen, ${sum.missing.length} missing (not seen — status unchanged, verify), ${sum.unexpected.length} unexpected. Export the summary below.`);
 }
 const printDoc=(title:string,body:string)=>{const w=window.open('','_blank');if(!w){setMsg('Pop-up blocked — allow pop-ups to print.');return}w.document.write(`<html><head><title>${escHtml(title)}</title><style>body{font-family:monospace;padding:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:6px;text-align:left}.label{display:inline-block;border:2px dashed #333;padding:10px;margin:6px;text-align:center}</style></head><body>${body}<script>print()<\/script></body></html>`);w.document.close()};

 return<div className="app">
  <header>
   <div className="brand"><div className="taglogo">▣</div><div><h1>KIT<span>VAULT</span></h1><p>Who has what · warranty · what's due back</p></div></div>
   <nav aria-label="Views">{(['register','people','labels','stocktake','import','vault']as View[]).map(v=><button key={v} className={view===v?'on':''} aria-current={view===v} onClick={()=>setView(v)}>{v==='register'?'REGISTER':v==='people'?'PEOPLE':v==='labels'?'LABELS':v==='stocktake'?'STOCKTAKE':v==='import'?'IMPORT':'VAULT'}</button>)}
   <button className="cta" onClick={()=>setEditing(blank())}>+ ASSET</button></nav>
  </header>
  <div className="barcode"/>
  {msg&&<div className="msg" role="status" onClick={()=>setMsg('')}>{msg}</div>}

  {view==='register'&&<>
   {(assets.length===0||onlySamples)&&<section className="onboard" aria-label="Start here">
    <div><h2>START HERE — what KitVault does</h2>
    <p>Your company owns laptops, phones and monitors. KitVault is the register that answers <b>who has what</b>, <b>whose warranty ends soon</b>, and <b>what must come back when someone leaves</b> — on this device, no login.</p>
    <ol>
     <li><b>Try first:</b> {onlySamples?'these are labelled samples — click a card':'load the labelled samples and click a card'} — notice the overdue return and the warranty warnings. Sample dates are relative to today, so they always look live.</li>
     <li>Then check an asset out to a person, and open <b>PEOPLE</b> for their leaving-day checklist.</li>
     <li>Ready for real kit? Just add your first real asset or import in <b>IMPORT</b> (Intune, Jamf and Snipe-IT exports are recognised) — samples clear themselves. Totals never count samples.</li>
    </ol></div>
    <div className="onboard-actions">
     {assets.length===0&&<button className="cta" onClick={()=>setAssets(samples())}>LOAD LABELLED SAMPLES</button>}
     <button onClick={()=>setEditing(blank())}>+ ADD MY FIRST ASSET</button>
     <button onClick={()=>setView('import')}>IMPORT MY CSV</button>
    </div>
   </section>}
   <section className="stats">
    {[['ACTIVE ASSETS',stats.total],['CHECKED OUT',stats.inUse],['IN STOCK',stats.stock],['WARRANTY ≤90D',stats.warranty90],['RETURN OVERDUE',stats.overdue],['REFRESH REVIEW',stats.refresh],['BOOK VALUE*',stats.book==null?'unknown':money(stats.book,settings.currency)]].map(([k,v])=><div key={k as string} className={'stat'+((k==='RETURN OVERDUE'||k==='WARRANTY ≤90D')&&Number(v)>0?' alert':'')}><b>{v}</b><span>{k}</span></div>)}
   </section>
   <p className="fine">*Straight-line estimate to {settings.salvagePct}% salvage — not accounting or tax advice. Unknown cost/warranty is shown as unknown, never zero.{sampleCount>0?` ${sampleCount} labelled SAMPLE asset(s) are excluded from every total above.`:''}{stats.bookUnknown>0?` Book value covers ${stats.bookKnown} asset(s) with known cost/date; ${stats.bookUnknown} unknown, not counted as zero.`:''}{stats.otherCurrency>0?` Book value counts ${settings.currency} assets only (${stats.otherCurrency} in other currencies excluded, not converted).`:''}</p>
   <div className="toolbar">
    <input aria-label="Search assets" placeholder="Search tag, serial, person, model… or paste a QR label (KITVAULT:KIT-0001)" value={query} onChange={e=>setQuery(e.target.value)}/>
    <select aria-label="Filter by status" value={fStatus} onChange={e=>setFStatus(e.target.value)}><option value="all">All status</option>{STATUSES.map(s=><option key={s}>{s}</option>)}</select>
    <select aria-label="Filter by type" value={fType} onChange={e=>setFType(e.target.value)}><option value="all">All types</option>{TYPES.map(s=><option key={s}>{s}</option>)}</select>
    <select aria-label="Sort assets" value={sort} onChange={e=>setSort(e.target.value)}><option value="tag">Sort: tag</option><option value="warranty">Sort: warranty</option><option value="age">Sort: oldest first</option></select>
    <button onClick={alerts}>ALERT ME</button>
    <button onClick={()=>printDoc('KitVault register',`<h2>Asset register — ${escHtml(today)}</h2><table><tr><th>Tag</th><th>Asset</th><th>Serial</th><th>Assignee</th><th>Status</th><th>Warranty</th><th>Sample?</th><th>Source</th></tr>${assets.map(a=>`<tr><td>${escHtml(a.tag)}</td><td>${escHtml(a.make)} ${escHtml(a.model)}</td><td>${escHtml(a.serial)}</td><td>${escHtml(a.assignee)}</td><td>${escHtml(a.status)}</td><td>${escHtml(a.warrantyEnd||'unknown')}</td><td>${a.sample?'SAMPLE':''}</td><td>${escHtml(a.source||'')}</td></tr>`).join('')}</table>`)}>PRINT REGISTER</button>
   </div>
   {assets.length>0&&filtered.length===0&&<div className="empty"><h2>NOTHING MATCHES</h2><p>No asset matches that search/filter. Clear the search, or check the tag on the physical label.</p><button onClick={()=>{setQuery('');setFStatus('all');setFType('all')}}>CLEAR SEARCH & FILTERS</button></div>}
   <section className="grid">{filtered.map(a=>{const w=warrantyState(a,today);const rr=refreshReasons(a,settings,today);const age=ageYears(a.purchaseDate,today);
    return<article key={a.id} className="card" tabIndex={0} role="button" aria-label={`Open ${a.tag} ${a.make} ${a.model}`} onClick={()=>setEditing(a)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setEditing(a)}}}>
     <div className="hole"/><div className="cardtop"><span className="tagid">{a.tag}</span>{a.sample&&<span className="sample">SAMPLE</span>}<span className={'status s-'+a.status}>{a.status}</span></div>
     <h3>{[a.make,a.model].filter(Boolean).join(' ')||a.name||a.type}</h3>
     <div className="rows">
      <div><span>TYPE</span><b>{a.type}</b></div>
      <div><span>SERIAL</span><b>{a.serial||'unknown'}</b></div>
      <div><span>WITH</span><b>{a.assignee||'— stock —'}{a.department?' · '+a.department:''}</b></div>
      <div><span>LOCATION</span><b>{a.location||'—'}</b></div>
      <div><span>AGE</span><b>{age==null?'unknown':age.toFixed(1)+' years'}</b></div>
      <div><span>WARRANTY</span><b className={w.state==='expired'?'bad':w.state==='expiring'?'warn':''}>{a.warrantyEnd?`${a.warrantyEnd} (${w.days!>=0?w.days+'d left':Math.abs(w.days!)+'d ago'})`:'unknown'}</b></div>
      <div><span>BOOK VALUE*</span><b>{money(bookValueMinor(a,settings,today),a.currency)}</b></div>
      {a.name&&<div><span>DEVICE NAME</span><b>{a.name}</b></div>}
      {a.source&&<div><span>SOURCE</span><b>{a.source}{a.checkedAt?' · checked '+a.checkedAt.slice(0,10):''}</b></div>}
     </div>
     {isOverdueReturn(a,today)&&<p className="flag bad">⚠ RETURN OVERDUE by {daysBetween(a.expectedReturn,today)}d — was due {a.expectedReturn}</p>}
     {rr.length>0&&<p className="flag warn">REFRESH REVIEW — {rr.join('; ')}</p>}
     <div className="tear"/>
    </article>})}</section>
  </>}

  {view==='people'&&<section className="panel"><h2>PEOPLE & OFFBOARDING</h2>
   <p>Pick a person to see everything checked out to them — the leaving-day checklist. Print it, tick returned / missing / waived, get a signature.</p>
   <div className="chips">{people.map(p=><button key={p} className={person===p?'on':''} onClick={()=>setPerson(p)}>{p} ({assets.filter(a=>a.assignee===p&&a.status==='in-use').length})</button>)}{people.length===0&&<p className="fine">Nobody has kit checked out yet. Open an asset in REGISTER, set its assignee, and press CHECK OUT — or load the samples to see this work.</p>}</div>
   {person&&<><div className="tblwrap"><table className="tbl"><thead><tr><th>Tag</th><th>Asset</th><th>Serial</th><th>Status</th><th>Condition</th><th>Expected return</th><th>Returned / missing / waived</th></tr></thead>
    <tbody>{assets.filter(a=>a.assignee===person&&['in-use','in-repair','lost'].includes(a.status)).map(a=><tr key={a.id}><td>{a.tag}</td><td>{a.make} {a.model}</td><td>{a.serial||'unknown'}</td><td>{a.status}</td><td>{a.condition}</td><td className={isOverdueReturn(a,today)?'bad':''}>{a.expectedReturn||'—'}{isOverdueReturn(a,today)?' (overdue)':''}</td><td>☐ returned ☐ missing ☐ waived</td></tr>)}</tbody></table></div>
    <button className="cta" onClick={()=>printDoc('Offboarding — '+person,`<h2>Offboarding checklist — ${escHtml(person)} — ${escHtml(today)}</h2><table><tr><th>Tag</th><th>Asset</th><th>Serial</th><th>Condition</th><th>Returned / Missing / Waived</th><th>Signature</th></tr>${assets.filter(a=>a.assignee===person&&['in-use','in-repair','lost'].includes(a.status)).map(a=>`<tr><td>${escHtml(a.tag)}</td><td>${escHtml(a.make)} ${escHtml(a.model)}</td><td>${escHtml(a.serial)}</td><td>${escHtml(a.condition)}</td><td>☐ / ☐ / ☐</td><td></td></tr>`).join('')}</table><p>History in KitVault is append-only but not tamper-proof; actor names are self-declared.</p>`)}>PRINT OFFBOARDING FORM</button></>}
  </section>}

  {view==='labels'&&<section className="panel"><h2>ASSET LABELS</h2>
   <p>Printable QR labels to stick on each device. The QR encodes only the asset tag (<code>KITVAULT:KIT-0001</code>) — no personal data. Older <code>KITLEDGER:</code> labels still work. Scan them in <b>STOCKTAKE</b> with the in-app camera where your device supports it, or type the tag — manual entry always works. Tag numbers are never reused, even after an asset is retired or deleted, so an old label can never point at a different device.</p>
   {assets.length===0?<p className="fine">No assets yet — add one in REGISTER (or load samples) and its label appears here.</p>:<>
   <button className="cta" onClick={()=>printDoc('KitVault labels',real.map(a=>`<div class="label"><img src="${qrUrls[a.id]?.url||''}" width="110"/><br/><b>${escHtml(a.tag)}</b><br/>${escHtml(a.make)} ${escHtml(a.model)}</div>`).join('')||'<p>No real assets yet — sample labels are not printed.</p>')}>PRINT LABEL SHEET (REAL ASSETS)</button>
   {sampleCount>0&&<p className="fine">{sampleCount} sample label(s) shown below for preview, excluded from the print sheet.</p>}
   <div className="labels">{assets.map(a=><div key={a.id} className="labelcard">{qrUrls[a.id]&&<img src={qrUrls[a.id].url} alt={'QR '+a.tag}/>}<b>{a.tag}</b><span>{a.make} {a.model}</span></div>)}</div></>}
  </section>}

  {view==='stocktake'&&<section className="panel"><h2>STOCKTAKE — scan what is physically here</h2>
   <p>Start a session, then scan each asset label with the camera (where supported) or type/paste the tag, serial or MAC. KitVault lists what was <b>seen</b>, what is <b>not yet seen</b>, and anything <b>unexpected</b> (unknown, sample, or retired kit). Finishing stamps the seen assets and exports a summary — missing kit is flagged for you to verify, never auto-marked lost. Samples and retired/disposed assets are never expected.</p>
   {!stocktake&&<div className="row"><button className="cta" disabled={real.filter(a=>!['retired','disposed'].includes(a.status)).length===0} onClick={()=>{setStocktake(startStocktake(assets));setScanMsg('');setLastSeenTag('')}}>START STOCKTAKE ({real.filter(a=>!['retired','disposed'].includes(a.status)).length} EXPECTED)</button>
    {real.filter(a=>!['retired','disposed'].includes(a.status)).length===0&&<span className="fine">No real assets to count yet — add or import real kit first (samples do not count).</span>}</div>}
   {stocktake&&(()=>{const sum=stocktakeSummary(stocktake,assets);return<>
    <p className="fine">Session started {new Date(stocktake.startedAt).toLocaleString()}{stocktake.finishedAt?` · finished ${new Date(stocktake.finishedAt).toLocaleString()}`:' · in progress (saved on this device — you can leave and come back)'} · expected {sum.expected} · seen {sum.seen.length}{sum.pctSeen!=null?` (${sum.pctSeen}%)`:''} · {stocktake.finishedAt?'missing':'not yet seen'} {sum.missing.length} · unexpected {sum.unexpected.length} · duplicate scans {sum.duplicateScans}</p>
    {!stocktake.finishedAt&&<><CameraScanner onCode={recordScan}/>
    <div className="row"><input aria-label="Tag, serial or MAC" placeholder="Type or paste tag / serial / MAC (e.g. KIT-0001 or KITVAULT:KIT-0001)" value={manualTag} onChange={e=>setManualTag(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){recordScan(manualTag);setManualTag('')}}}/>
     <button className="cta" onClick={()=>{recordScan(manualTag);setManualTag('')}}>RECORD</button>
     {lastSeenTag&&assets.some(a=>a.tag===lastSeenTag)&&<button onClick={()=>setEditing(assets.find(a=>a.tag===lastSeenTag)||null)}>OPEN {lastSeenTag}</button>}</div></>}
    {scanMsg&&<p className="preview" role="status">{scanMsg}</p>}
    <div className="stockcols">
     <div><h3>SEEN ({sum.seen.length})</h3>{sum.seen.length===0?<p className="fine">Nothing scanned yet.</p>:<ul className="taglist">{sum.seen.map(a=><li key={a.id}><b>{a.tag}</b> {[a.make,a.model].filter(Boolean).join(' ')}{a.assignee?' — '+a.assignee:''}</li>)}</ul>}</div>
     <div><h3>{stocktake.finishedAt?'MISSING — NOT SEEN':'NOT YET SEEN'} ({sum.missing.length})</h3>{sum.missing.length===0?<p className="fine">{sum.expected?'Everything expected has been seen.':'Nothing was expected.'}</p>:<ul className="taglist">{sum.missing.map(a=><li key={a.id}><b>{a.tag}</b> {[a.make,a.model].filter(Boolean).join(' ')}{a.assignee?' — with '+a.assignee:''}{a.location?' · '+a.location:''}</li>)}</ul>}</div>
     <div><h3>UNEXPECTED ({sum.unexpected.length})</h3>{sum.unexpected.length===0?<p className="fine">Nothing unexpected scanned.</p>:<ul className="taglist">{sum.unexpected.map((u,i)=><li key={i}><b>{u.raw}</b> — {u.reason}</li>)}</ul>}</div>
    </div>
    <div className="row wrap">
     {!stocktake.finishedAt&&<button className="cta" onClick={finishCurrentStocktake}>FINISH STOCKTAKE</button>}
     <button onClick={()=>download('kitvault-stocktake-'+today+'.csv',stocktakeCsv(stocktake,assets),'text/csv')}>EXPORT SUMMARY CSV</button>
     <button onClick={()=>printDoc('KitVault stocktake',`<h2>Stocktake — started ${escHtml(stocktake.startedAt.slice(0,10))}${stocktake.finishedAt?' — finished '+escHtml(stocktake.finishedAt.slice(0,10)):''}</h2><p>Expected ${sum.expected} · seen ${sum.seen.length} · ${stocktake.finishedAt?'missing':'not yet seen'} ${sum.missing.length} · unexpected ${sum.unexpected.length}</p><table><tr><th>Tag/code</th><th>Result</th><th>Asset</th><th>Assignee</th><th>Note</th></tr>${sum.seen.map(a=>`<tr><td>${escHtml(a.tag)}</td><td>seen</td><td>${escHtml(a.make)} ${escHtml(a.model)}</td><td>${escHtml(a.assignee)}</td><td></td></tr>`).join('')}${sum.missing.map(a=>`<tr><td>${escHtml(a.tag)}</td><td>${stocktake.finishedAt?'missing-not-seen':'not-yet-seen'}</td><td>${escHtml(a.make)} ${escHtml(a.model)}</td><td>${escHtml(a.assignee)}</td><td>Verify — not automatically lost</td></tr>`).join('')}${sum.unexpected.map(u=>`<tr><td>${escHtml(u.raw)}</td><td>unexpected</td><td></td><td></td><td>${escHtml(u.reason)}</td></tr>`).join('')}</table>`)}>PRINT SUMMARY</button>
     <button className="danger" onClick={()=>{if(confirm(stocktake.finishedAt?'Clear this finished stocktake?':'Abandon this stocktake session? Scans so far are discarded.')){setStocktake(null);setScanMsg('');setLastSeenTag('')}}}>{stocktake.finishedAt?'CLEAR SESSION':'ABANDON SESSION'}</button>
    </div>
   </>})()}
  </section>}

  {view==='import'&&<section className="panel"><h2>IMPORT & MAC LOOKUP</h2>
   <h3>Spreadsheet CSV import</h3>
   <p className="fine"><b>Presets:</b> Microsoft Intune (Device name, Serial number, User/Primary user UPN, Model, Wi-Fi MAC…), Jamf (Computer Name, Serial Number, Username/Real Name, Asset Tag, Department, Building/Room…) and Snipe-IT (Asset Tag, Name, Serial, Assigned To, Category, Status Label, Purchase Cost, Warranty…) exports are detected from their headers and mapped automatically — the preview names the detected source, and every imported asset records that source + checked-at time. Generic columns also work: tag, name, type, make, model, serial, mac, assignee, department, location, status, condition, purchaseDate, cost, currency, warrantyEnd, expectedReturn, notes. Dates must be YYYY-MM-DD. Preview first — conflicts are blocked, placeholder serials never auto-match or overwrite a real serial, blank cells leave existing values unchanged, re-importing the same file adds nothing (matched by tag, serial, MAC, or device name), and your first real import clears the samples. Enrollment/check-in dates are never treated as purchase dates, and an unknown warranty stays unknown.</p>
   <input type="file" accept=".csv,text/csv" aria-label="Choose CSV file" onChange={async e=>{const f=e.target.files?.[0];if(f){setCsvText(await f.text());setImportPreview(null)}e.target.value=''}}/>
   <textarea rows={7} aria-label="CSV text" placeholder={'tag,type,make,model,serial,assignee,cost,purchaseDate,warrantyEnd\nKIT-1000,laptop,Dell,Latitude 5440,5CD1234ABC,Alice,1150,2024-01-15,2027-01-14'} value={csvText} onChange={e=>{setCsvText(e.target.value);setImportPreview(null)}}/>
   <div className="row"><button onClick={()=>doImport(false)}>PREVIEW</button><button className="cta" disabled={!importPreview} onClick={()=>doImport(true)}>APPLY IMPORT</button>{!importPreview&&<span className="fine">Preview first — Apply unlocks after you see exactly what will change.</span>}</div>
   {importPreview&&<div className="preview"><p>Detected source: <b>{importPreview.presetLabel}</b> · checked {new Date(importPreview.checkedAt).toLocaleString()}</p><p><b>{importPreview.added}</b> to add · <b>{importPreview.updated}</b> to update · <b>{importPreview.skipped.length}</b> skipped{importPreview.samplesPurged?` · ${importPreview.samplesPurged} sample(s) will be cleared (first real import)`:''}</p>
    {importPreview.skipped.map((s:any,i:number)=><p key={i} className="bad">Row {s.row}: {s.reason}</p>)}
    {importPreview.warnings.map((s:string,i:number)=><p key={i} className="warn">{s}</p>)}</div>}
   <h3>MAC vendor lookup</h3>
   <p className="fine">Paste a MAC address from a laptop/phone/network device to see who the prefix is registered to. Source: Wireshark manuf registry (IEEE OUI), fetched live, no key, matched on this device. Randomized phone MACs are detected and explained.</p>
   <div className="row"><input aria-label="MAC address" placeholder="3C:22:FB:00:00:01" value={macInput} onChange={e=>setMacInput(e.target.value)}/><button className="cta" onClick={macLookup}>LOOK UP</button></div>
   {macResult&&<p className="preview">{macResult}</p>}
  </section>}

  {view==='vault'&&<section className="panel"><h2>VAULT & SETTINGS</h2>
   <label>Your name (actor label on history — self-declared, not verified identity)<input value={actor} onChange={e=>setActor(e.target.value)} placeholder="e.g. IT — Sam"/></label>
   <div className="row">
    <label>Currency (3-letter code)<input maxLength={3} value={settings.currency} onChange={e=>setSettings({...settings,currency:e.target.value.toUpperCase().replace(/[^A-Z]/g,'')})}/></label>
    <label>Refresh review age (years)<input type="number" min="1" max="30" value={settings.refreshAgeYears} onChange={e=>setSettings({...settings,refreshAgeYears:Math.min(30,Math.max(1,+e.target.value||4))})}/></label>
    <label>Salvage %<input type="number" min="0" max="100" value={settings.salvagePct} onChange={e=>setSettings({...settings,salvagePct:Math.min(100,Math.max(0,+e.target.value||0))})}/></label>
   </div>
   <p className="fine">Depreciation life (months): laptop/desktop 36 · phone/tablet 24 · monitor 60 · server/network 72. Estimate only.</p>
   <div className="row">
    <button onClick={()=>download('kitvault.csv',toCsv(assets),'text/csv')}>EXPORT CSV</button>
    <button onClick={()=>download('kitvault-backup.json',JSON.stringify(makeBackup(assets,settings,everUsedTags,actor),null,2),'application/json')}>JSON BACKUP</button>
    <label className="filebtn">RESTORE JSON<input type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;const b=parseBackup(await f.text(),everUsedTags);if(!b){setMsg('That file is not a KitVault backup.');return}setAssets(b.assets);setSettings(b.settings);setEverUsedTags(b.everUsedTags);if(b.actor)setActor(b.actor);setMsg(`Backup restored: ${b.assets.length} asset(s)${b.exportedAt?' exported '+b.exportedAt.slice(0,10):''}.${b.skipped?` ${b.skipped} malformed/duplicate row(s) skipped.`:''} Retired tag numbers stay retired.`);}}/></label>
    <button onClick={()=>{const s=samples().filter(x=>!assets.some(a=>normKey(a.tag)===normKey(x.tag)));setAssets([...assets,...s]);setMsg(s.length?`Added ${s.length} labelled sample(s).`:'Samples are already loaded (same tags) — nothing duplicated.')}}>ADD SAMPLES</button>
    <button className="danger" onClick={()=>{if(confirm('Remove labelled samples only?'))setAssets(assets.filter(a=>!a.sample))}}>REMOVE SAMPLES</button>
    <button className="danger" onClick={()=>{if(confirm('Delete ALL assets on this device? Export a backup first. Used tag numbers stay retired and are never reused.'))setAssets([])}}>CLEAR EVERYTHING</button>
   </div>
   <p className="fine">Privacy: data lives on this device only. No login, no cloud. MAC lookup downloads the whole registry and matches your MAC locally — the MAC itself is not sent to a lookup API. History is append-only in-app, not tamper-proof. Data from before the KitVault rename is migrated automatically on first open.</p>
   <p className="fine">Tag numbers ever used: {everUsedTags.length} (retired/deleted numbers are never reused; next free tag {nextTag(real,everUsedTags)}). This list is kept even if you clear everything, and travels inside JSON backups.</p>
   <p className="fine">KitVault v0.3.0 · App #006 of the SaaS 200 campaign · local-first, no login</p>
  </section>}

  {editing&&<Editor a={editing} setA={setEditing} save={saveAsset} macLookup={macLookup} setMacInput={setMacInput} macResult={macResult}/>}
  <footer>KitVault v0.3.0 · App #006 · local-first, no login</footer>
 </div>
}
function Editor({a,setA,save,macLookup,setMacInput,macResult}:any){
 const f=(k:string,v:any)=>setA({...a,[k]:v});
 return<div className="overlay" onClick={()=>setA(null)}><div className="drawer" role="dialog" aria-label={`Edit ${a.tag}`} onClick={e=>e.stopPropagation()}>
  <h2>{a.tag} — {[a.make,a.model].filter(Boolean).join(' ')||'new asset'}</h2>
  <p className="fine">Fill what you know; leave cost/warranty blank if unknown — KitVault shows “unknown”, never a made-up zero.</p>
  <div className="form">
   <label>Tag<input value={a.tag} onChange={e=>f('tag',e.target.value)}/></label>
   <label>Device name<input value={a.name||''} onChange={e=>f('name',e.target.value)} placeholder="Intune/Jamf device name"/></label>
   <label>Type<select value={a.type} onChange={e=>f('type',e.target.value)}>{TYPES.map(t=><option key={t}>{t}</option>)}</select></label>
   <label>Make<input value={a.make} onChange={e=>f('make',e.target.value)} placeholder="Dell, Apple, Lenovo…"/></label>
   <label>Model<input value={a.model} onChange={e=>f('model',e.target.value)}/></label>
   <label>Serial<input value={a.serial} onChange={e=>f('serial',e.target.value)}/></label>
   <label>MAC<input value={a.mac} onChange={e=>{f('mac',e.target.value);setMacInput(e.target.value)}} placeholder="AA:BB:CC:DD:EE:FF"/></label>
   <label>Status<select value={a.status} onChange={e=>f('status',e.target.value)}>{STATUSES.map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Condition<select value={a.condition} onChange={e=>f('condition',e.target.value)}>{['new','good','fair','poor','damaged'].map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Assignee (who has it)<input value={a.assignee} onChange={e=>f('assignee',e.target.value)} placeholder="Required for check-out"/></label>
   <label>Department<input value={a.department} onChange={e=>f('department',e.target.value)}/></label>
   <label>Location<input value={a.location} onChange={e=>f('location',e.target.value)}/></label>
   <label>Expected return<input type="date" value={a.expectedReturn} onChange={e=>f('expectedReturn',e.target.value)}/></label>
   <label>Purchase date<input type="date" value={a.purchaseDate} onChange={e=>f('purchaseDate',e.target.value)}/></label>
   <label>Cost ({a.currency})<input type="number" min="0" step="0.01" value={a.costMinor==null?'':a.costMinor/100} onChange={e=>f('costMinor',e.target.value===''?null:Math.round(+e.target.value*100))} placeholder="unknown"/></label>
   <label>Warranty end<input type="date" value={a.warrantyEnd} onChange={e=>f('warrantyEnd',e.target.value)}/></label>
   <label>Notes<input value={a.notes} onChange={e=>f('notes',e.target.value)}/></label>
   <label className="checkline"><input type="checkbox" checked={!!a.sample} onChange={e=>f('sample',e.target.checked||undefined)}/> Sample data (excluded from totals; uncheck to make it a real asset)</label>
  </div>
  {(a.source||a.checkedAt)&&<p className="fine">Provenance: {a.source||'unknown source'}{a.checkedAt?' · checked '+new Date(a.checkedAt).toLocaleString():''}</p>}
  <div className="row"><button onClick={macLookup}>MAC → MANUFACTURER</button>{macResult&&<span className="fine">{macResult}</span>}</div>
  <div className="row wrap">
   <button className="cta" onClick={()=>save(a,a.history.length?'edited':'created','Saved from editor')}>SAVE</button>
   <button onClick={()=>save({...a,status:'in-use'},'check-out',`Checked out to ${a.assignee||'(no assignee set)'} condition ${a.condition}`)}>CHECK OUT</button>
   <button onClick={()=>save({...a,status:'in-stock',assignee:'',expectedReturn:''},'check-in',`Returned, condition ${a.condition}`)}>CHECK IN</button>
   <button onClick={()=>save({...a,status:'in-repair'},'repair','Sent for repair')}>REPAIR</button>
   <button onClick={()=>{const r=prompt('Retire reason (kept in history, never hard-deleted):');if(r)save({...a,status:'retired',assignee:'',expectedReturn:''},'retired',r)}}>RETIRE</button>
   <button onClick={()=>setA(null)}>CLOSE</button>
  </div>
  {a.history.length>0&&<><h3>History (append-only)</h3><ul className="hist">{[...a.history].reverse().map((h:any,i:number)=><li key={i}><b>{h.at}</b> {h.event} — {h.note} <span>({h.actor})</span></li>)}</ul></>}
 </div></div>
}

/**
 * Camera QR/barcode scanning with zero native dependencies: BarcodeDetector +
 * getUserMedia where the platform offers them (Chrome/Android WebView in many
 * cases), an honest fallback message everywhere else. Manual tag entry in the
 * stocktake view always works regardless.
 */
function CameraScanner({onCode}:{onCode:(code:string)=>void}){
 const videoRef=useRef<HTMLVideoElement|null>(null);
 const streamRef=useRef<MediaStream|null>(null);
 const timerRef=useRef<any>(null);
 const lastRef=useRef<{code:string;at:number}>({code:'',at:0});
 const onCodeRef=useRef(onCode);onCodeRef.current=onCode;
 const[state,setState]=useState<'idle'|'starting'|'running'|'unsupported'|'denied'|'error'>('idle');
 const[note,setNote]=useState('');
 const supported=typeof window!=='undefined'&&'BarcodeDetector'in window&&!!navigator.mediaDevices?.getUserMedia;
 function stop(){
  if(timerRef.current){clearTimeout(timerRef.current);timerRef.current=null}
  streamRef.current?.getTracks().forEach(t=>t.stop());streamRef.current=null;
  if(videoRef.current)videoRef.current.srcObject=null;
  setState(prev=>prev==='running'||prev==='starting'?'idle':prev);
 }
 useEffect(()=>()=>{ // stop the camera when leaving the view
  if(timerRef.current)clearTimeout(timerRef.current);
  streamRef.current?.getTracks().forEach(t=>t.stop());
 },[]);
 async function start(){
  if(!supported){setState('unsupported');setNote('Camera scanning is not supported in this browser/app shell (no BarcodeDetector or camera API). Type or paste the tag below — manual entry always works.');return}
  setState('starting');setNote('');
  try{
   const Detector=(window as any).BarcodeDetector;
   let formats=['qr_code','code_128','code_39','ean_13','ean_8','upc_a','upc_e','data_matrix','pdf417'];
   try{const avail=await Detector.getSupportedFormats?.();if(Array.isArray(avail)&&avail.length)formats=formats.filter(f=>avail.includes(f))}catch{}
   const detector=new Detector(formats.length?{formats}:undefined);
   const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
   streamRef.current=stream;
   const video=videoRef.current;if(!video){stream.getTracks().forEach(t=>t.stop());return}
   video.srcObject=stream;await video.play();
   setState('running');setNote('Point the camera at a KitVault QR label or barcode. Each code is recorded once; duplicates are ignored.');
   const tick=async()=>{
    if(!streamRef.current)return;
    try{
     const codes=await detector.detect(video);
     for(const c of codes||[]){
      const raw=String(c?.rawValue||'').trim();if(!raw)continue;
      const nowMs=Date.now();
      if(lastRef.current.code===raw&&nowMs-lastRef.current.at<2500)continue; // same label still in frame
      lastRef.current={code:raw,at:nowMs};onCodeRef.current(raw);
     }
    }catch{} // a failed frame is not an error — keep scanning
    timerRef.current=setTimeout(tick,250);
   };
   tick();
  }catch(e:any){
   const denied=e?.name==='NotAllowedError'||e?.name==='SecurityError';
   setState(denied?'denied':'error');
   setNote(denied?'Camera permission was denied. Allow camera access for KitVault in your device/browser settings, or type the tag below — manual entry always works.'
    :'Camera could not start ('+(e?.message||e?.name||'unknown error')+'). Type or paste the tag below — manual entry always works.');
   stop();
  }
 }
 return<div className="scanner">
  <video ref={videoRef} className="scanvideo" playsInline muted aria-label="Camera preview for label scanning" style={{display:state==='running'||state==='starting'?'block':'none'}}/>
  <div className="row">
   {state!=='running'&&state!=='starting'
    ?<button className="cta" onClick={start}>📷 SCAN WITH CAMERA</button>
    :<button onClick={stop}>STOP CAMERA</button>}
   {!supported&&state==='idle'&&<span className="fine">Camera scanning is not supported in this browser/app shell — manual tag entry below always works.</span>}
  </div>
  {note&&<p className="fine" role="status">{note}</p>}
 </div>
}
