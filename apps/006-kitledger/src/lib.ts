export type AssetType='laptop'|'desktop'|'phone'|'tablet'|'monitor'|'server'|'network'|'peripheral'|'other';
export type Status='in-use'|'in-stock'|'in-repair'|'lost'|'retired'|'disposed';
export const ASSET_TYPES:AssetType[]=['laptop','desktop','phone','tablet','monitor','server','network','peripheral','other'];
export const STATUSES:Status[]=['in-use','in-stock','in-repair','lost','retired','disposed'];
export interface Hist{at:string;recordedAt:string;event:string;actor:string;note:string}
export interface Asset{id:string;tag:string;name:string;type:AssetType;make:string;model:string;serial:string;mac:string;assignee:string;department:string;location:string;status:Status;condition:string;purchaseDate:string;costMinor:number|null;currency:string;warrantyEnd:string;expectedReturn:string;notes:string;sample?:boolean;source:string;checkedAt:string;history:Hist[]}
export interface Settings{currency:string;refreshAgeYears:number;lifeMonths:Record<string,number>;salvagePct:number}
export const defaultSettings:Settings={currency:'USD',refreshAgeYears:4,salvagePct:5,lifeMonths:{laptop:36,desktop:36,phone:24,tablet:24,monitor:60,server:72,network:72,peripheral:36,other:36}};
export const uid=()=> (globalThis.crypto?.randomUUID?.()||'id-'+Math.random().toString(36).slice(2)+Date.now().toString(36));
/** Local (not UTC) calendar date, so "today" is right in every timezone. */
export const todayISO=(d=new Date())=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
export function isISODate(v:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(v||''))return false;const d=new Date(v+'T00:00:00Z');return !isNaN(d.getTime())&&d.toISOString().slice(0,10)===v}
/** Accept ISO and YYYY/MM/DD from spreadsheets; reject anything ambiguous/invalid instead of storing a date that silently breaks warranty math. */
export function normalizeDate(v:string):string{const s=(v||'').trim();if(!s)return'';const m=s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[T ].*)?$/);if(!m)return'';const iso=`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;return isISODate(iso)?iso:''}
export function addDaysISO(base:string,days:number){const d=new Date(base+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10)}
export function addMonthsISO(base:string,months:number){const d=new Date(base+'T00:00:00Z');const day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));return d.toISOString().slice(0,10)}
export function daysBetween(a:string,b:string){if(!isISODate(a)||!isISODate(b))return NaN;return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)}
export function ageYears(purchase:string,today=todayISO()){if(!isISODate(purchase)||!isISODate(today))return null;const d=daysBetween(purchase,today);return d<0?null:d/365.25}
export function completedMonths(from:string,to:string){if(!isISODate(from)||!isISODate(to)||from>to)return 0;const a=new Date(from+'T00:00:00Z'),b=new Date(to+'T00:00:00Z');let m=(b.getUTCFullYear()-a.getUTCFullYear())*12+b.getUTCMonth()-a.getUTCMonth();const anchorDay=Math.min(a.getUTCDate(),new Date(Date.UTC(b.getUTCFullYear(),b.getUTCMonth()+1,0)).getUTCDate());if(b.getUTCDate()<anchorDay)m--;return Math.max(0,m)}
export function bookValueMinor(a:Asset,s:Settings,today=todayISO()):number|null{
 if(a.costMinor==null||!Number.isFinite(a.costMinor)||a.costMinor<0||!isISODate(a.purchaseDate)||a.purchaseDate>today)return null;
 const life=Math.max(1,s.lifeMonths[a.type]||36);const salvagePct=Math.min(100,Math.max(0,s.salvagePct||0));
 const salvage=Math.round(a.costMinor*salvagePct/100);
 const dep=(a.costMinor-salvage)/life*completedMonths(a.purchaseDate,today);
 return Math.max(salvage,Math.min(a.costMinor,Math.round(a.costMinor-dep)));
}
export function warrantyState(a:Asset,today=todayISO()){if(!isISODate(a.warrantyEnd))return{state:'unknown' as const,days:null as number|null};const d=daysBetween(today,a.warrantyEnd);return{state:d<0?'expired' as const:d<=90?'expiring' as const:'active' as const,days:d}}
export function refreshReasons(a:Asset,s:Settings,today=todayISO()):string[]{
 if(['retired','disposed','lost'].includes(a.status))return[];const r:string[]=[];const age=ageYears(a.purchaseDate,today);
 if(age!=null&&age>=s.refreshAgeYears)r.push(`age ${age.toFixed(1)}y ≥ ${s.refreshAgeYears}y threshold`);
 if(warrantyState(a,today).state==='expired')r.push('warranty expired');
 const cond=(a.condition||'').toLowerCase();if(cond==='poor'||cond==='damaged')r.push(`condition: ${cond}`);
 return r;
}
export function isOverdueReturn(a:Asset,today=todayISO()){return a.status==='in-use'&&isISODate(a.expectedReturn)&&daysBetween(a.expectedReturn,today)>0}
export const normKey=(v:string)=>(v||'').trim().toUpperCase().replace(/[\s\-_.]/g,'');
const JUNK=new Set(['','NA','NONE','UNKNOWN','00000000','12345678','TOBEFILLEDBYOEM','DEFAULTSTRING','SYSTEMSERIALNUMBER','NOTSPECIFIED','0123456789']);
export const isJunkSerial=(v:string)=>JUNK.has(normKey(v))||/^0+$/.test(normKey(v))||/^X+$/.test(normKey(v));

/* ---------- samples: never in totals, purged by the first real data ---------- */
export const realAssets=(assets:Asset[])=>assets.filter(a=>!a.sample);
export const sampleAssets=(assets:Asset[])=>assets.filter(a=>a.sample);
/** Remove labelled samples. Used when the first real asset/import/live-check arrives. */
export function purgeSamples(assets:Asset[]){const kept=realAssets(assets);return{assets:kept,removed:assets.length-kept.length}}
/**
 * Fleet book value over REAL assets only. Unknown cost/date never reads as 0:
 * if no asset has a known value the total is null ("unknown"), and a partial
 * total reports how many assets it could not include.
 */
export function fleetBookValueMinor(assets:Asset[],s:Settings,today=todayISO()){
 let total=0,known=0,unknown=0,otherCurrency=0;
 for(const a of realAssets(assets)){
  if(['retired','disposed'].includes(a.status))continue;
  const v=bookValueMinor(a,s,today);
  if(v==null){unknown++;continue}
  if(a.currency!==s.currency){otherCurrency++;continue}
  total+=v;known++;
 }
 return{totalMinor:known?total:null,known,unknown,otherCurrency};
}

/* ---------- tag allocation: a retired/deleted number is never reused ---------- */
export function tagNumber(tag:string):number|null{const m=(tag||'').trim().match(/^KIT-(\d+)$/i);return m?parseInt(m[1],10):null}
export const formatTag=(n:number)=>'KIT-'+String(n).padStart(4,'0');
/**
 * Every tag that has ever been used by a real asset (including retired and
 * since-deleted ones, carried in `prior`), so allocation can skip them
 * forever. Sample tags are not burned: samples were never real labels.
 */
export function collectEverUsedTags(assets:Asset[],prior:string[]=[]):string[]{
 const byKey=new Map<string,string>();
 for(const t of prior){if(typeof t==='string'&&t.trim())byKey.set(normKey(t),t.trim())}
 for(const a of assets){if(!a.sample&&a.tag?.trim())byKey.set(normKey(a.tag),a.tag.trim())}
 return[...byKey.values()].sort((x,y)=>(tagNumber(x)??Number.MAX_SAFE_INTEGER)-(tagNumber(y)??Number.MAX_SAFE_INTEGER)||x.localeCompare(y));
}
/**
 * Next free KIT number: always one past the highest number ever used.
 * Gaps below the maximum are NOT filled — a gap may be a retired or deleted
 * asset whose printed label is still out in the world.
 */
export function nextTag(assets:Asset[],everUsedTags:string[]=[]){
 let max=0;
 for(const a of assets){const n=tagNumber(a.tag);if(n!=null&&n>max)max=n}
 for(const t of everUsedTags){const n=tagNumber(t);if(n!=null&&n>max)max=n}
 return formatTag(max+1);
}
export const tagWasEverUsed=(tag:string,everUsedTags:string[])=>everUsedTags.some(t=>normKey(t)===normKey(tag));
export function qrPayload(a:Asset){return 'KITVAULT:'+a.tag}
/** Accept current KITVAULT: labels and legacy KITLEDGER: labels already printed. Returns the tag, or null. */
export function parseQrPayload(text:string):string|null{const m=(text||'').trim().match(/^KIT(?:VAULT|LEDGER):\s*(.+)$/i);return m?m[1].trim():null}
export function parseMac(input:string):string|null{const raw=(input||'').trim();if(!raw||/[^0-9A-Fa-f:.\-\s]/.test(raw))return null;const hex=raw.toUpperCase().replace(/[^0-9A-F]/g,'');if(hex.length!==6&&hex.length!==12)return null;return hex.padEnd(12,'0').match(/.{2}/g)!.join(':')}
export function macFlags(mac:string){const first=parseInt(mac.slice(0,2),16);return{multicast:!!(first&1),locallyAdministered:!!(first&2)}}
/** What kind of address is this? Only 'global' addresses have a manufacturer prefix worth looking up. */
export function classifyMac(mac:string):'broadcast'|'multicast'|'locally-administered'|'zero'|'global'{
 if(mac==='FF:FF:FF:FF:FF:FF')return'broadcast';
 if(mac==='00:00:00:00:00:00')return'zero';
 const f=macFlags(mac);if(f.multicast)return'multicast';if(f.locallyAdministered)return'locally-administered';return'global'}
export function parseManuf(text:string):Map<string,string>{const m=new Map<string,string>();
 for(const line of text.split('\n')){if(!line||line.startsWith('#'))continue;const parts=line.split('\t').map(x=>x.trim()).filter(Boolean);if(parts.length<2)continue;
  const block=parts[0].toUpperCase();const name=parts[parts.length-1];
  const mask=block.match(/\/(\d+)$/);const clean=block.replace(/\/\d+$/,'');let hex=clean.replace(/[^0-9A-F]/g,'');
  if(mask)hex=hex.slice(0,Math.floor(parseInt(mask[1],10)/4)); // e.g. /36 -> 9 hex digits, /28 -> 7
  if(hex.length>=6)m.set(hex,name);}
 return m;}
export function lookupOui(map:Map<string,string>,mac:string):string|null{const hex=mac.replace(/:/g,'').toUpperCase();
 for(const len of [9,7,6]){const hit=map.get(hex.slice(0,len));if(hit)return hit;}
 return null;}

/* ---------- CSV parsing + Intune / Jamf / Snipe-IT presets ---------- */
export function parseCsvRows(text:string):string[][]{
 const src=(text||'').replace(/^\uFEFF/,'');
 const rows:string[][]=[];let row:string[]=[],cur='',q=false,fieldStart=true;
 for(let i=0;i<src.length;i++){const c=src[i];
  if(q){if(c==='"'){if(src[i+1]==='"'){cur+='"';i++}else q=false}else cur+=c}
  else if(c==='"'&&fieldStart){q=true;fieldStart=false}
  else if(c===','){row.push(cur);cur='';fieldStart=true}
  else if(c==='\n'){row.push(cur);rows.push(row);row=[];cur='';fieldStart=true}
  else if(c!=='\r'){cur+=c;if(c.trim())fieldStart=false}}
 if(cur||row.length){row.push(cur);rows.push(row)}
 return rows.filter(r=>r.some(c=>c.trim()));
}
const normHeader=(h:string)=>h.trim().toLowerCase().replace(/[^a-z0-9]/g,'');
export function csvHeaders(text:string):string[]{const rows=parseCsvRows(text);return rows.length?rows[0].map(normHeader):[]}
export function parseCsv(text:string):Record<string,string>[]{
 const clean=parseCsvRows(text);
 if(clean.length<2)return[];
 const head=clean[0].map(normHeader);
 return clean.slice(1).map(r=>Object.fromEntries(head.map((h,i)=>[h,(r[i]||'').trim()])));
}
export type ImportPreset='intune'|'jamf'|'snipe-it'|'generic';
export const PRESET_LABELS:Record<ImportPreset,string>={intune:'Microsoft Intune export',jamf:'Jamf export','snipe-it':'Snipe-IT export',generic:'CSV import'};
/**
 * Detect which system a CSV came from by its header fingerprint, so the
 * preview can name the source (provenance) and preset defaults can apply.
 * Column mapping itself is universal — an unrecognised file still imports.
 */
export function detectImportPreset(headers:string[]):ImportPreset{
 const h=new Set(headers.map(normHeader));
 const score=(weights:Record<string,number>)=>Object.entries(weights).reduce((s,[k,w])=>s+(h.has(k)?w:0),0);
 const scores:Record<Exclude<ImportPreset,'generic'>,number>={
  intune:score({devicename:2,primaryuserupn:3,manageddeviceid:3,azureaddeviceid:3,compliance:2,compliancestate:2,enrollmentdate:2,wifimac:2,ethernetmac:1,operatingsystem:1,osversion:1,imei:1,user:1,primaryuser:2,userprincipalname:2}),
  jamf:score({computername:3,realname:2,modelidentifier:3,username:1,lastcheckin:1,building:1,room:1,department:1}),
  'snipe-it':score({assettag:2,assignedto:3,statuslabel:3,category:1,warrantyexpires:2,purchasecost:1,company:1}),
 };
 const ranked=(Object.entries(scores)as[Exclude<ImportPreset,'generic'>,number][]).sort((a,b)=>b[1]-a[1]);
 // Need a real fingerprint, and a clear winner — a tie stays generic.
 if(ranked[0][1]>=3&&ranked[0][1]>ranked[1][1])return ranked[0][0];
 return'generic';
}
const pick=(r:Record<string,string>,...ks:string[])=>{for(const k of ks)if(r[k])return r[k];return''};
const has=(r:Record<string,string>,...ks:string[])=>ks.some(k=>k in r&&r[k]!=='');
const TYPE_SYNONYMS:Record<string,AssetType>={laptop:'laptop',laptops:'laptop',notebook:'laptop',notebooks:'laptop',macbook:'laptop',desktop:'desktop',desktops:'desktop',workstation:'desktop',workstations:'desktop',pc:'desktop',phone:'phone',phones:'phone',mobile:'phone','mobile-phone':'phone','mobile-phones':'phone',smartphone:'phone',smartphones:'phone',iphone:'phone',tablet:'tablet',tablets:'tablet',ipad:'tablet',monitor:'monitor',monitors:'monitor',display:'monitor',displays:'monitor',server:'server',servers:'server',network:'network',networking:'network',switch:'network',switches:'network',router:'network',routers:'network',firewall:'network',peripheral:'peripheral',peripherals:'peripheral',keyboard:'peripheral',mouse:'peripheral',headset:'peripheral',dock:'peripheral',printer:'peripheral',other:'other'};
export function mapAssetType(raw:string):AssetType|null{
 const t=(raw||'').trim().toLowerCase().replace(/[\s_]+/g,'-');
 if((ASSET_TYPES as string[]).includes(t))return t as AssetType;
 return TYPE_SYNONYMS[t]||null;
}
const STATUS_SYNONYMS:Record<string,Status>={'in-use':'in-use','in use':'in-use',deployed:'in-use','checked out':'in-use','checked-out':'in-use',assigned:'in-use','in-stock':'in-stock','in stock':'in-stock','ready to deploy':'in-stock','ready-to-deploy':'in-stock',available:'in-stock','in storage':'in-stock','in-repair':'in-repair','in repair':'in-repair','out for repair':'in-repair',broken:'in-repair',repair:'in-repair',lost:'lost','lost/stolen':'lost',stolen:'lost',missing:'lost',retired:'retired',archived:'retired',decommissioned:'retired',disposed:'disposed',disposal:'disposed',scrapped:'disposed'};
export function mapStatus(raw:string):Status|null{
 const s=(raw||'').trim().toLowerCase().replace(/_/g,'-');
 if((STATUSES as string[]).includes(s))return s as Status;
 return STATUS_SYNONYMS[s]||STATUS_SYNONYMS[s.replace(/-/g,' ')]||null;
}
/** Conservative type guess from OS + model keywords; anything unclear stays unknown ('other'). */
export function inferTypeFromOs(os:string,model:string,name=''):AssetType|null{
 const o=(os||'').toLowerCase(),m=`${model} ${name}`.toLowerCase();
 if(/ipad/.test(m))return'tablet';
 if(/iphone/.test(m))return'phone';
 if(/macbook/.test(m))return'laptop';
 if(/\b(imac|mac mini|mac pro|mac studio)\b/.test(m))return'desktop';
 if(/ios/.test(o))return'phone';
 if(/ipados/.test(o))return'tablet';
 if(/android/.test(o))return/\b(tab|pad)\b/.test(m)?'tablet':'phone';
 return null; // Windows/macOS/Linux alone cannot tell laptop from desktop — unknown, not a guess.
}
export interface ImportResult{assets:Asset[];added:number;updated:number;skipped:{row:number;reason:string}[];warnings:string[];preset:ImportPreset;presetLabel:string;source:string;checkedAt:string;samplesPurged:number}
export function importAssets(existing:Asset[],text:string,actor='import',opts:{everUsedTags?:string[];now?:string}={}):ImportResult{
 const preset=detectImportPreset(csvHeaders(text));
 const presetLabel=PRESET_LABELS[preset];
 const checkedAt=opts.now||new Date().toISOString();
 const rows=parseCsv(text);
 const isSampleRow=(r:Record<string,string>)=>/^(sample|yes|true|1)$/i.test(pick(r,'sample'));
 // First real import auto-clears SAMPLE data (only when no real asset exists
 // yet — samples re-added later beside real data stay, labelled and excluded).
 let samplesPurged=0;
 let base=existing;
 if(existing.length&&realAssets(existing).length===0&&rows.some(r=>!isSampleRow(r))){
  const p=purgeSamples(existing);base=p.assets;samplesPurged=p.removed;
 }
 const out=base.map(a=>({...a,history:[...(a.history||[])]}));
 const everUsed=[...(opts.everUsedTags||[])];
 const skipped:{row:number;reason:string}[]=[];const warnings:string[]=[];let added=0,updated=0;
 if(samplesPurged)warnings.push(`First real import: ${samplesPurged} labelled sample asset(s) cleared automatically.`);
 const seenSerial=new Map<string,number>(),seenTag=new Map<string,number>();
 rows.forEach((r,idx)=>{
  const rowNo=idx+2;
  // Preset exports carry their own numeric/GUID "id" — that is not an asset
  // tag. Only a generic sheet may use id/assetid as the tag.
  const tag=preset==='generic'?pick(r,'tag','assettag','id','assetid'):pick(r,'assettag','tag');
  const serial=pick(r,'serial','serialnumber','sn','systemserialnumber');
  const junk=isJunkSerial(serial);
  if(serial&&junk)warnings.push(`Row ${rowNo}: placeholder serial "${serial}" — not used for matching.`);
  if(/^\d+\.?\d*e\+?\d+$/i.test(serial))warnings.push(`Row ${rowNo}: serial looks Excel-mangled (scientific notation).`);
  const name=pick(r,'name','devicename','computername','hostname','displayname');
  const macRaw=pick(r,'mac','macaddress','wifimac','ethernetmac','wlanmac','primarymacaddress');
  const mac=macRaw?parseMac(macRaw):null;
  if(macRaw&&!mac)warnings.push(`Row ${rowNo}: MAC "${macRaw}" not recognised — ignored.`);
  const sKey=junk?'':normKey(serial),tKey=normKey(tag),mKey=mac?normKey(mac):'';
  if(sKey&&seenSerial.has(sKey)){skipped.push({row:rowNo,reason:'duplicate serial in file (first row kept)'});return}
  if(tKey&&seenTag.has(tKey)){skipped.push({row:rowNo,reason:'duplicate tag in file (first row kept)'});return}
  if(sKey)seenSerial.set(sKey,rowNo);if(tKey)seenTag.set(tKey,rowNo);
  const byTag=tKey?out.find(a=>normKey(a.tag)===tKey):undefined;
  const bySerial=sKey?out.find(a=>!isJunkSerial(a.serial)&&normKey(a.serial)===sKey):undefined;
  const byMac=mKey?out.find(a=>a.mac&&normKey(a.mac)===mKey):undefined;
  const matches=[byTag,bySerial,byMac].filter(Boolean)as Asset[];
  if(new Set(matches.map(a=>a.id)).size>1){skipped.push({row:rowNo,reason:'tag, serial and/or MAC point to different assets — conflict, review manually'});return}
  let target=matches[0];
  if(!target&&!tKey&&!sKey&&!mKey&&name){
   // No tag/serial/MAC identity: re-import dedupe falls back to the device
   // name from the same source, and only when it is unambiguous.
   const named=out.filter(a=>a.name&&normKey(a.name)===normKey(name)&&(!a.source||a.source===presetLabel));
   if(named.length===1)target=named[0];
   else if(named.length>1)warnings.push(`Row ${rowNo}: "${name}" has no tag/serial/MAC and matches ${named.length} existing assets by name — added separately, review for duplicates.`);
   else warnings.push(`Row ${rowNo}: "${name}" has no tag/serial/MAC — matched by device name on re-import only.`);
  }
  if(tag&&!byTag&&tagWasEverUsed(tag,everUsed))warnings.push(`Row ${rowNo}: tag ${tag} was used before (retired/deleted) and is reappearing — review before trusting its label history.`);
  // Only fields actually present in the row may change an existing asset:
  // a partial sheet must not reset type/status/condition/currency.
  const fields:Partial<Asset>={};
  let explicitStatus=false;
  if(name)fields.name=name;
  if(has(r,'type','category','assettype','devicetype')){const raw=pick(r,'type','category','assettype','devicetype');const t=mapAssetType(raw);if(t)fields.type=t;else warnings.push(`Row ${rowNo}: unknown type/category "${raw}" ignored.`)}
  else{const inferred=inferTypeFromOs(pick(r,'operatingsystem','os','platform'),pick(r,'model','modelname','devicemodel'),name);if(inferred)fields.type=inferred}
  if(has(r,'make','manufacturer','brand','vendor','manufacturername'))fields.make=pick(r,'make','manufacturer','brand','vendor','manufacturername');
  else if(preset==='jamf')fields.make='Apple'; // Jamf manages Apple devices only
  if(has(r,'model','modelname','devicemodel','hardwaremodel'))fields.model=pick(r,'model','modelname','devicemodel','hardwaremodel');
  if(serial&&!junk)fields.serial=serial;
  if(mac)fields.mac=mac;
  if(has(r,'assignee','assignedto','owner','employee','realname','user','primaryuser','username','primaryuserupn','userprincipalname','upn','emailaddress','email','assigneduser'))
   fields.assignee=pick(r,'assignee','assignedto','owner','employee','realname','user','primaryuser','username','primaryuserupn','userprincipalname','upn','emailaddress','email','assigneduser');
  if(has(r,'department','dept','division'))fields.department=pick(r,'department','dept','division');
  if(has(r,'location','site','office'))fields.location=pick(r,'location','site','office');
  else if(has(r,'building','room'))fields.location=[pick(r,'building'),pick(r,'room')].filter(Boolean).join(' — ');
  if(has(r,'status','statuslabel')){const raw=pick(r,'status','statuslabel');const s=mapStatus(raw);if(s){fields.status=s;explicitStatus=true}else warnings.push(`Row ${rowNo}: unknown status "${raw}" ignored.`)}
  if(has(r,'condition'))fields.condition=pick(r,'condition').toLowerCase();
  for(const [keys,field,label] of [[['purchasedate','purchased','buydate'],'purchaseDate','purchase date'],[['warrantyend','warrantyexpiry','warrantyexpires','warrantyexpiration'],'warrantyEnd','warranty end'],[['expectedreturn','returndate','expectedcheckin','checkindate'],'expectedReturn','expected return']] as const){
   if(has(r,...keys)){const raw=pick(r,...keys);const iso=normalizeDate(raw);if(iso)(fields as any)[field]=iso;else warnings.push(`Row ${rowNo}: ${label} "${raw}" is not a YYYY-MM-DD date — ignored (use ISO dates in the sheet).`)}
  }
  // Snipe-IT "Warranty" is a month count, not a date. Only convert it when a
  // purchase date is known; otherwise warranty stays unknown, never invented.
  if(!fields.warrantyEnd&&has(r,'warrantymonths','warranty')){
   const raw=pick(r,'warrantymonths','warranty');
   const asDate=normalizeDate(raw);
   if(asDate)fields.warrantyEnd=asDate;
   else if(/^\d{1,3}$/.test(raw.trim())){
    const months=parseInt(raw,10);
    const purchase=fields.purchaseDate||target?.purchaseDate||'';
    if(months>0&&months<=240&&isISODate(purchase))fields.warrantyEnd=addDaysISO(addMonthsISO(purchase,months),-1);
    else warnings.push(`Row ${rowNo}: warranty "${raw}" looks like a month count but no purchase date is known — warranty left unknown.`);
   }else warnings.push(`Row ${rowNo}: warranty "${raw}" is not a YYYY-MM-DD date or month count — ignored.`);
  }
  if(has(r,'cost','purchasecost','price','purchaseprice')){const raw=pick(r,'cost','purchasecost','price','purchaseprice');const neg=/^-|^\(.*\)$/.test(raw.trim());const num=parseFloat(raw.replace(/[^0-9.]/g,''));if(Number.isFinite(num)&&!neg)fields.costMinor=Math.round(num*100);else warnings.push(`Row ${rowNo}: cost "${raw}" not understood — left unchanged/unknown.`)}
  if(has(r,'currency'))fields.currency=pick(r,'currency').toUpperCase().slice(0,3);
  if(has(r,'notes','note','comments','comment'))fields.notes=pick(r,'notes','note','comments','comment');
  const rowSample=isSampleRow(r);
  const rowSource=pick(r,'source')||presetLabel;
  if(target){
   if(['retired','disposed'].includes(target.status)&&fields.status&&!['retired','disposed'].includes(fields.status))warnings.push(`Row ${rowNo}: ${target.tag} was ${target.status} and reappeared — flagged for review.`);
   let changed=false;
   for(const[k,v]of Object.entries(fields)){if(v===''||v==null)continue;
     if((target as any)[k]!==v){(target as any)[k]=v;changed=true}}
   if(!explicitStatus&&target.assignee&&target.status==='in-stock'){target.status='in-use';changed=true}
   // Provenance refreshes on every matched import, even an unchanged one:
   // "last seen in this source at this time" is itself the fact.
   target.source=rowSource;target.checkedAt=checkedAt;
   if(changed){target.history.push({at:todayISO(),recordedAt:checkedAt,event:'import-update',actor,note:`Updated by ${presetLabel} row ${rowNo}`});updated++}
  }else{
   const allocated=tag||nextTag(out,everUsed);
   const a:Asset={id:uid(),tag:allocated,name:fields.name||'',type:fields.type||'other',make:fields.make||'',model:fields.model||'',serial:junk?'':serial,mac:fields.mac||'',assignee:fields.assignee||'',department:fields.department||'',location:fields.location||'',status:fields.status||'in-stock',condition:fields.condition||'good',purchaseDate:fields.purchaseDate||'',costMinor:fields.costMinor??null,currency:fields.currency||'USD',warrantyEnd:fields.warrantyEnd||'',expectedReturn:fields.expectedReturn||'',notes:fields.notes||'',sample:rowSample||undefined,source:rowSource,checkedAt,history:[{at:todayISO(),recordedAt:checkedAt,event:'imported',actor,note:`${presetLabel} row ${rowNo}`}]};
   if(!explicitStatus&&a.assignee&&a.status==='in-stock')a.status='in-use';
   out.push(a);added++;
   if(!rowSample)everUsed.push(allocated);
  }
 });
 return{assets:out,added,updated,skipped,warnings,preset,presetLabel,source:presetLabel,checkedAt,samplesPurged};
}
const esc=(v:string)=>{const s=/^\s*[=+\-@\t\r|]/.test(v)?"'"+v:v;return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s};
export function toCsv(assets:Asset[]){const head=['tag','name','type','make','model','serial','mac','assignee','department','location','status','condition','purchaseDate','cost','currency','warrantyEnd','expectedReturn','notes','sample','source','checkedAt'];
 return[head.join(','),...assets.map(a=>[a.tag,a.name||'',a.type,a.make,a.model,a.serial,a.mac,a.assignee,a.department,a.location,a.status,a.condition,a.purchaseDate,a.costMinor==null?'':(a.costMinor/100).toFixed(2),a.currency,a.warrantyEnd,a.expectedReturn,a.notes,a.sample?'SAMPLE':'',a.source||'',a.checkedAt||''].map(x=>esc(String(x??''))).join(','))].join('\n')}
export function money(minor:number|null,currency:string){if(minor==null||!Number.isFinite(minor))return'unknown';try{return new Intl.NumberFormat(undefined,{style:'currency',currency:currency||'USD'}).format(minor/100)}catch{return (currency||'USD')+' '+(minor/100).toFixed(2)}}
/** Coerce anything restored/loaded into a safe Asset so a malformed backup cannot crash the register. */
export function normalizeAsset(raw:any):Asset|null{
 if(!raw||typeof raw!=='object'||typeof raw.tag!=='string'||!raw.tag.trim())return null;
 const s=(v:any)=>typeof v==='string'?v:'';
 const checkedAt=/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(s(raw.checkedAt))?s(raw.checkedAt):'';
 return{id:s(raw.id)||uid(),tag:raw.tag.trim(),name:s(raw.name),type:(ASSET_TYPES as string[]).includes(raw.type)?raw.type:'other',make:s(raw.make),model:s(raw.model),serial:s(raw.serial),mac:s(raw.mac),assignee:s(raw.assignee),department:s(raw.department),location:s(raw.location),status:(STATUSES as string[]).includes(raw.status)?raw.status:'in-stock',condition:s(raw.condition)||'good',purchaseDate:normalizeDate(s(raw.purchaseDate)),costMinor:typeof raw.costMinor==='number'&&Number.isFinite(raw.costMinor)&&raw.costMinor>=0?raw.costMinor:null,currency:(s(raw.currency)||'USD').toUpperCase().slice(0,3),warrantyEnd:normalizeDate(s(raw.warrantyEnd)),expectedReturn:normalizeDate(s(raw.expectedReturn)),notes:s(raw.notes),sample:!!raw.sample,source:s(raw.source),checkedAt,history:Array.isArray(raw.history)?raw.history.filter((h:any)=>h&&typeof h==='object').map((h:any)=>({at:s(h.at),recordedAt:s(h.recordedAt),event:s(h.event)||'event',actor:s(h.actor),note:s(h.note)})):[]};
}

/* ---------- backup export / restore (round-trip, ever-used tags carried) ---------- */
export interface BackupData{assets:Asset[];settings:Settings;everUsedTags:string[];actor:string;exportedAt:string;skipped:number}
export function makeBackup(assets:Asset[],settings:Settings,everUsedTags:string[]=[],actor='',now=new Date().toISOString()){
 return{app:'KitVault',backupVersion:2,exportedAt:now,assets,settings,everUsedTags:collectEverUsedTags(assets,everUsedTags),actor};
}
function normalizeSettings(raw:any):Settings{
 const clamp=(v:any,lo:number,hi:number,fallback:number)=>typeof v==='number'&&Number.isFinite(v)?Math.min(hi,Math.max(lo,v)):fallback;
 const lifeMonths={...defaultSettings.lifeMonths};
 if(raw?.lifeMonths&&typeof raw.lifeMonths==='object')for(const k of Object.keys(lifeMonths))lifeMonths[k]=clamp(raw.lifeMonths[k],1,600,lifeMonths[k]);
 return{currency:(typeof raw?.currency==='string'&&raw.currency?raw.currency:'USD').toUpperCase().replace(/[^A-Z]/g,'').slice(0,3)||'USD',
  refreshAgeYears:clamp(raw?.refreshAgeYears,1,30,defaultSettings.refreshAgeYears),
  salvagePct:clamp(raw?.salvagePct,0,100,defaultSettings.salvagePct),lifeMonths};
}
/**
 * Parse a backup (object or JSON text). Duplicate tags keep the first row,
 * duplicate ids are re-issued, malformed rows are skipped and counted.
 * Ever-used tags only ever grow: prior ∪ backup ∪ restored asset tags, so a
 * restore can never resurrect a retired number for reallocation.
 */
export function parseBackup(input:unknown,priorEverUsedTags:string[]=[]):BackupData|null{
 let d:any=input;
 if(typeof input==='string'){try{d=JSON.parse(input)}catch{return null}}
 if(!d||typeof d!=='object'||!Array.isArray(d.assets))return null;
 const assets:Asset[]=[];const seenTags=new Set<string>(),seenIds=new Set<string>();let skipped=0;
 for(const raw of d.assets){
  const a=normalizeAsset(raw);
  if(!a){skipped++;continue}
  if(seenTags.has(normKey(a.tag))){skipped++;continue}
  seenTags.add(normKey(a.tag));
  if(seenIds.has(a.id))a.id=uid();
  seenIds.add(a.id);
  assets.push(a);
 }
 const backupEverUsed=Array.isArray(d.everUsedTags)?d.everUsedTags.filter((t:any)=>typeof t==='string'):[];
 return{assets,settings:normalizeSettings(d.settings),everUsedTags:collectEverUsedTags(assets,[...priorEverUsedTags,...backupEverUsed]),
  actor:typeof d.actor==='string'?d.actor:'',exportedAt:typeof d.exportedAt==='string'?d.exportedAt:'',skipped};
}

/* ---------- stocktake: scan/enter tags, seen / missing / unexpected ---------- */
export interface StocktakeUnexpected{raw:string;reason:string;at:string}
export interface StocktakeSession{id:string;startedAt:string;finishedAt:string;expectedTags:string[];seenTags:string[];unexpected:StocktakeUnexpected[];duplicateScans:number}
/** Expected = every real asset that should physically exist (not retired/disposed, never a sample). Snapshot at start. */
export function startStocktake(assets:Asset[],now=new Date().toISOString()):StocktakeSession{
 return{id:uid(),startedAt:now,finishedAt:'',expectedTags:realAssets(assets).filter(a=>!['retired','disposed'].includes(a.status)).map(a=>a.tag),seenTags:[],unexpected:[],duplicateScans:0};
}
export function normalizeStocktakeSession(raw:any):StocktakeSession|null{
 if(!raw||typeof raw!=='object'||!Array.isArray(raw.expectedTags))return null;
 const strs=(v:any)=>Array.isArray(v)?v.filter((x:any)=>typeof x==='string'):[];
 return{id:typeof raw.id==='string'&&raw.id?raw.id:uid(),startedAt:typeof raw.startedAt==='string'?raw.startedAt:'',finishedAt:typeof raw.finishedAt==='string'?raw.finishedAt:'',
  expectedTags:strs(raw.expectedTags),seenTags:strs(raw.seenTags),
  unexpected:Array.isArray(raw.unexpected)?raw.unexpected.filter((u:any)=>u&&typeof u==='object').map((u:any)=>({raw:String(u.raw??'').slice(0,200),reason:String(u.reason??''),at:String(u.at??'')})):[],
  duplicateScans:typeof raw.duplicateScans==='number'&&Number.isFinite(raw.duplicateScans)?Math.max(0,Math.floor(raw.duplicateScans)):0};
}
export type ScanOutcome='seen'|'duplicate'|'unexpected'|'empty'|'finished';
/**
 * Record one scanned/typed code. Accepts KITVAULT:/KITLEDGER: label payloads,
 * a bare tag, a serial number, or a MAC. Anything else is unexpected with a
 * reason — never silently dropped, never treated as found.
 */
export function recordStocktakeScan(session:StocktakeSession,assets:Asset[],rawInput:string,now=new Date().toISOString()):{session:StocktakeSession;outcome:ScanOutcome;tag:string;message:string}{
 const s:StocktakeSession={...session,seenTags:[...session.seenTags],unexpected:[...session.unexpected]};
 const raw=(rawInput||'').trim().slice(0,500);
 if(s.finishedAt)return{session:s,outcome:'finished',tag:'',message:'This stocktake is finished — start a new one to scan more.'};
 if(!raw)return{session:s,outcome:'empty',tag:'',message:'Nothing scanned or typed yet.'};
 const payloadTag=parseQrPayload(raw);
 const code=payloadTag||raw;
 const mac=parseMac(code);
 const asset=assets.find(a=>normKey(a.tag)===normKey(code))
  ||assets.find(a=>!isJunkSerial(a.serial)&&normKey(a.serial)===normKey(code))
  ||(mac?assets.find(a=>a.mac&&normKey(a.mac)===normKey(mac)):undefined);
 const unexpected=(reason:string)=>{s.unexpected.push({raw:raw.slice(0,200),reason,at:now});return{session:s,outcome:'unexpected' as const,tag:asset?.tag||'',message:`Unexpected: ${reason}`}};
 if(!asset)return unexpected(`"${code.slice(0,60)}" is not in the register (unknown tag/serial).`);
 if(asset.sample)return unexpected(`${asset.tag} is a SAMPLE asset — samples are excluded from stocktake.`);
 if(['retired','disposed'].includes(asset.status))return unexpected(`${asset.tag} is ${asset.status} — it should not be in circulation. Check why it is here.`);
 if(!s.expectedTags.some(t=>normKey(t)===normKey(asset.tag)))return unexpected(`${asset.tag} is in the register but was not in this stocktake's expected list (added after the start, or status changed).`);
 if(s.seenTags.some(t=>normKey(t)===normKey(asset.tag))){s.duplicateScans++;return{session:s,outcome:'duplicate',tag:asset.tag,message:`${asset.tag} already counted in this stocktake (duplicate scan ignored).`}}
 s.seenTags.push(asset.tag);
 return{session:s,outcome:'seen',tag:asset.tag,message:`Seen: ${asset.tag} ${[asset.make,asset.model].filter(Boolean).join(' ')}${asset.assignee?' — with '+asset.assignee:''}.`};
}
export function stocktakeSummary(session:StocktakeSession,assets:Asset[]){
 const byTag=new Map(assets.map(a=>[normKey(a.tag),a]));
 const seen=session.seenTags.map(t=>byTag.get(normKey(t))).filter(Boolean)as Asset[];
 const seenKeys=new Set(session.seenTags.map(normKey));
 const missing=session.expectedTags.filter(t=>!seenKeys.has(normKey(t))).map(t=>byTag.get(normKey(t))).filter(Boolean)as Asset[];
 const expected=session.expectedTags.length;
 return{expected,seen,missing,unexpected:session.unexpected,duplicateScans:session.duplicateScans,
  // No expected assets = nothing verified, never "100% complete".
  pctSeen:expected?Math.round(seen.length/expected*100):null,
  complete:expected>0&&missing.length===0&&session.unexpected.length===0};
}
/**
 * Finish: stamp provenance + history on seen assets, history-only on missing
 * ones. Missing means "not seen" — status is NOT changed to lost; a human
 * decides that after checking. Idempotent: finishing twice changes nothing.
 */
export function finishStocktake(session:StocktakeSession,assets:Asset[],actor='stocktake',now=new Date().toISOString()){
 if(session.finishedAt)return{session,assets};
 const finished={...session,finishedAt:now};
 const sum=stocktakeSummary(finished,assets);
 const seenKeys=new Set(sum.seen.map(a=>normKey(a.tag))),missingKeys=new Set(sum.missing.map(a=>normKey(a.tag)));
 const out=assets.map(a=>{
  if(seenKeys.has(normKey(a.tag)))return{...a,source:'Stocktake',checkedAt:now,history:[...a.history,{at:todayISO(),recordedAt:now,event:'stocktake-seen',actor,note:`Physically seen in stocktake started ${session.startedAt.slice(0,10)}`}]};
  if(missingKeys.has(normKey(a.tag)))return{...a,history:[...a.history,{at:todayISO(),recordedAt:now,event:'stocktake-missing',actor,note:'Not seen in stocktake — verify location; status not changed automatically'}]};
  return a;
 });
 return{session:finished,assets:out};
}
export function stocktakeCsv(session:StocktakeSession,assets:Asset[]){
 const sum=stocktakeSummary(session,assets);
 const head=['tagOrCode','result','asset','serial','assignee','status','location','sample','note','stocktakeStarted','stocktakeFinished'];
 const rows:string[][]=[];
 for(const a of sum.seen)rows.push([a.tag,'seen',[a.make,a.model].filter(Boolean).join(' '),a.serial,a.assignee,a.status,a.location,a.sample?'SAMPLE':'','Physically seen',session.startedAt,session.finishedAt]);
 for(const a of sum.missing)rows.push([a.tag,session.finishedAt?'missing-not-seen':'not-yet-seen',[a.make,a.model].filter(Boolean).join(' '),a.serial,a.assignee,a.status,a.location,a.sample?'SAMPLE':'','Expected but not scanned — verify, not automatically lost',session.startedAt,session.finishedAt]);
 for(const u of sum.unexpected)rows.push([u.raw,'unexpected','','','','','',u.reason,session.startedAt,session.finishedAt]);
 return[head.join(','),...rows.map(r=>r.map(x=>esc(String(x??''))).join(','))].join('\n');
}

/**
 * Labelled samples with dates relative to today, so the demo always shows a
 * live mix: one overdue return, one warranty expiring soon, one expired +
 * refresh-review laptop, one repair, fresh stock. Never stale fixed dates.
 */
export function samples(today=todayISO()):Asset[]{
 const now=new Date().toISOString();
 const mk=(p:Partial<Asset>):Asset=>({id:uid(),tag:'',name:'',type:'laptop',make:'',model:'',serial:'',mac:'',assignee:'',department:'',location:'HQ — Floor 2',status:'in-stock',condition:'good',purchaseDate:'',costMinor:null,currency:'USD',warrantyEnd:'',expectedReturn:'',notes:'Sample data — cleared automatically by your first real asset or import.',sample:true,source:'KitVault sample',checkedAt:now,history:[{at:today,recordedAt:now,event:'sample',actor:'KitVault',note:'Labelled sample — delete anytime'}],...p});
 const bought=(monthsAgo:number,warrantyMonths:number)=>{const purchaseDate=addMonthsISO(today,-monthsAgo);return{purchaseDate,warrantyEnd:addDaysISO(addMonthsISO(purchaseDate,warrantyMonths),-1)}};
 return[
  mk({tag:'KIT-0001',make:'Dell',model:'Latitude 5440',serial:'SMPDL5440A',mac:'F8:BC:12:4A:10:01',assignee:'Priya Nair (sample)',department:'Engineering',status:'in-use',costMinor:115000,expectedReturn:addDaysISO(today,180),...bought(14,36)}),
  mk({tag:'KIT-0002',make:'Apple',model:'MacBook Air M2',serial:'SMPMBA221B',assignee:'Jordan Lee (sample)',department:'Design',status:'in-use',costMinor:119900,expectedReturn:addDaysISO(today,-12),...bought(9,36)}), // overdue return
  mk({tag:'KIT-0003',make:'HP',model:'EliteBook 840 G8',serial:'SMPHP840C',assignee:'Sam Ortiz (sample)',department:'Support',status:'in-use',condition:'poor',costMinor:129900,expectedReturn:addDaysISO(today,30),...bought(55,36)}), // warranty expired + refresh review
  mk({tag:'KIT-0004',type:'monitor',make:'LG',model:'27UP850-W',serial:'SMPLG2785D',status:'in-stock',location:'HQ — Store room',condition:'fair',costMinor:44900,...bought(22,24)}), // warranty expiring within ~2 months
  mk({tag:'KIT-0005',type:'phone',make:'Samsung',model:'Galaxy A54',serial:'SMPGA5401E',status:'in-repair',location:'Repair bench',costMinor:37900,...bought(5,24)}),
  mk({tag:'KIT-0006',type:'laptop',make:'Lenovo',model:'ThinkPad X1 Carbon Gen 12',serial:'SMPTPX1C6F',status:'in-stock',location:'HQ — Store room',condition:'new',costMinor:164900,...bought(1,36)}),
  mk({tag:'KIT-0007',type:'network',make:'Ubiquiti',model:'UniFi Switch 24 PoE',serial:'SMPUSW24G',mac:'24:5A:4C:2B:20:07',status:'in-use',assignee:'IT rack (sample)',department:'IT',location:'HQ — Server closet',costMinor:39900,...bought(30,72)}),
  mk({tag:'KIT-0008',type:'peripheral',make:'Logitech',model:'MX Master 3S',serial:'',status:'in-stock',location:'HQ — Store room',costMinor:9900,purchaseDate:addMonthsISO(today,-2),warrantyEnd:''}), // unknown warranty stays unknown
 ];
}
