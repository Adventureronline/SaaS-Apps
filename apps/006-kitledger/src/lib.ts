export type AssetType='laptop'|'desktop'|'phone'|'tablet'|'monitor'|'server'|'network'|'peripheral'|'other';
export type Status='in-use'|'in-stock'|'in-repair'|'lost'|'retired'|'disposed';
export const ASSET_TYPES:AssetType[]=['laptop','desktop','phone','tablet','monitor','server','network','peripheral','other'];
export const STATUSES:Status[]=['in-use','in-stock','in-repair','lost','retired','disposed'];
export interface Hist{at:string;recordedAt:string;event:string;actor:string;note:string}
export interface Asset{id:string;tag:string;type:AssetType;make:string;model:string;serial:string;mac:string;assignee:string;department:string;location:string;status:Status;condition:string;purchaseDate:string;costMinor:number|null;currency:string;warrantyEnd:string;expectedReturn:string;notes:string;sample?:boolean;history:Hist[]}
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
export function nextTag(assets:Asset[]){let n=1;const used=new Set(assets.map(a=>normKey(a.tag)));while(used.has(normKey('KIT-'+String(n).padStart(4,'0'))))n++;return 'KIT-'+String(n).padStart(4,'0')}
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
export function parseCsv(text:string):Record<string,string>[]{
 const src=(text||'').replace(/^\uFEFF/,'');
 const rows:string[][]=[];let row:string[]=[],cur='',q=false,fieldStart=true;
 for(let i=0;i<src.length;i++){const c=src[i];
  if(q){if(c==='"'){if(src[i+1]==='"'){cur+='"';i++}else q=false}else cur+=c}
  else if(c==='"'&&fieldStart){q=true;fieldStart=false}
  else if(c===','){row.push(cur);cur='';fieldStart=true}
  else if(c==='\n'){row.push(cur);rows.push(row);row=[];cur='';fieldStart=true}
  else if(c!=='\r'){cur+=c;if(c.trim())fieldStart=false}}
 if(cur||row.length){row.push(cur);rows.push(row)}
 const clean=rows.filter(r=>r.some(c=>c.trim()));
 if(clean.length<2)return[];
 const head=clean[0].map(h=>h.trim().toLowerCase().replace(/[^a-z0-9]/g,''));
 return clean.slice(1).map(r=>Object.fromEntries(head.map((h,i)=>[h,(r[i]||'').trim()])));
}
const pick=(r:Record<string,string>,...ks:string[])=>{for(const k of ks)if(r[k])return r[k];return''};
const has=(r:Record<string,string>,...ks:string[])=>ks.some(k=>k in r&&r[k]!=='');
export interface ImportResult{assets:Asset[];added:number;updated:number;skipped:{row:number;reason:string}[];warnings:string[]}
export function importAssets(existing:Asset[],text:string,actor='import'):ImportResult{
 const rows=parseCsv(text);const out=existing.map(a=>({...a,history:[...(a.history||[])]}));
 const skipped:{row:number;reason:string}[]=[];const warnings:string[]=[];let added=0,updated=0;
 const seenSerial=new Map<string,number>(),seenTag=new Map<string,number>();
 rows.forEach((r,idx)=>{
  const rowNo=idx+2;
  const tag=pick(r,'tag','assettag','id','assetid');const serial=pick(r,'serial','serialnumber','sn');
  const junk=isJunkSerial(serial);
  if(serial&&junk)warnings.push(`Row ${rowNo}: placeholder serial "${serial}" — not used for matching.`);
  if(/^\d+\.?\d*e\+?\d+$/i.test(serial))warnings.push(`Row ${rowNo}: serial looks Excel-mangled (scientific notation).`);
  const sKey=junk?'':normKey(serial),tKey=normKey(tag);
  if(sKey&&seenSerial.has(sKey)){skipped.push({row:rowNo,reason:'duplicate serial in file (first row kept)'});return}
  if(tKey&&seenTag.has(tKey)){skipped.push({row:rowNo,reason:'duplicate tag in file (first row kept)'});return}
  if(sKey)seenSerial.set(sKey,rowNo);if(tKey)seenTag.set(tKey,rowNo);
  const byTag=tKey?out.find(a=>normKey(a.tag)===tKey):undefined;
  const bySerial=sKey?out.find(a=>!isJunkSerial(a.serial)&&normKey(a.serial)===sKey):undefined;
  if(byTag&&bySerial&&byTag.id!==bySerial.id){skipped.push({row:rowNo,reason:'tag and serial point to different assets — conflict, review manually'});return}
  // Only fields actually present in the row may change an existing asset:
  // a partial CSV (tag,make) must not reset type/status/condition/currency.
  const fields:Partial<Asset>={};
  if(has(r,'type','category')){const t=pick(r,'type','category').toLowerCase().replace(/[\s_]/g,'-');if((ASSET_TYPES as string[]).includes(t))fields.type=t as AssetType;else warnings.push(`Row ${rowNo}: unknown type "${t}" ignored.`)}
  if(has(r,'make','manufacturer','brand','vendor'))fields.make=pick(r,'make','manufacturer','brand','vendor');
  if(has(r,'model'))fields.model=pick(r,'model');
  if(serial&&!junk)fields.serial=serial;
  if(has(r,'mac','macaddress')){const mac=parseMac(pick(r,'mac','macaddress'));if(mac)fields.mac=mac;else warnings.push(`Row ${rowNo}: MAC "${pick(r,'mac','macaddress')}" not recognised — ignored.`)}
  if(has(r,'assignee','assignedto','owner','employee','user'))fields.assignee=pick(r,'assignee','assignedto','owner','employee','user');
  if(has(r,'department','dept'))fields.department=pick(r,'department','dept');
  if(has(r,'location','site','office'))fields.location=pick(r,'location','site','office');
  if(has(r,'status')){const s=pick(r,'status').toLowerCase().replace(/[\s_]/g,'-');if((STATUSES as string[]).includes(s))fields.status=s as Status;else warnings.push(`Row ${rowNo}: unknown status "${s}" ignored.`)}
  if(has(r,'condition'))fields.condition=pick(r,'condition').toLowerCase();
  for(const [keys,field,label] of [[['purchasedate','purchased','buydate'],'purchaseDate','purchase date'],[['warrantyend','warranty','warrantyexpiry'],'warrantyEnd','warranty end'],[['expectedreturn','returndate'],'expectedReturn','expected return']] as const){
   if(has(r,...keys)){const raw=pick(r,...keys);const iso=normalizeDate(raw);if(iso)(fields as any)[field]=iso;else warnings.push(`Row ${rowNo}: ${label} "${raw}" is not a YYYY-MM-DD date — ignored (use ISO dates in the sheet).`)}
  }
  if(has(r,'cost','purchasecost','price')){const raw=pick(r,'cost','purchasecost','price');const neg=/^-|^\(.*\)$/.test(raw.trim());const num=parseFloat(raw.replace(/[^0-9.]/g,''));if(Number.isFinite(num)&&!neg)fields.costMinor=Math.round(num*100);else warnings.push(`Row ${rowNo}: cost "${raw}" not understood — left unchanged/unknown.`)}
  if(has(r,'currency'))fields.currency=pick(r,'currency').toUpperCase().slice(0,3);
  if(has(r,'notes','note'))fields.notes=pick(r,'notes','note');
  const target=byTag||bySerial;
  if(target){
   if(['retired','disposed'].includes(target.status)&&fields.status&&!['retired','disposed'].includes(fields.status))warnings.push(`Row ${rowNo}: ${target.tag} was ${target.status} and reappeared — flagged for review.`);
   let changed=false;const now=new Date().toISOString();
   for(const[k,v]of Object.entries(fields)){if(v===''||v==null)continue;
     if((target as any)[k]!==v){(target as any)[k]=v;changed=true}}
   if(target.assignee&&target.status==='in-stock'){target.status='in-use';changed=true}
   if(changed){target.history.push({at:todayISO(),recordedAt:now,event:'import-update',actor,note:`Updated by CSV import row ${rowNo}`});updated++}
  }else{
   const a:Asset={id:uid(),tag:tag||nextTag(out),type:fields.type||'other',make:fields.make||'',model:fields.model||'',serial:junk?'':serial,mac:fields.mac||'',assignee:fields.assignee||'',department:fields.department||'',location:fields.location||'',status:fields.status||'in-stock',condition:fields.condition||'good',purchaseDate:fields.purchaseDate||'',costMinor:fields.costMinor??null,currency:fields.currency||'USD',warrantyEnd:fields.warrantyEnd||'',expectedReturn:fields.expectedReturn||'',notes:fields.notes||'',history:[{at:todayISO(),recordedAt:new Date().toISOString(),event:'imported',actor,note:`CSV import row ${rowNo}`}]};
   if(a.assignee&&a.status==='in-stock')a.status='in-use';
   out.push(a);added++;
  }
 });
 return{assets:out,added,updated,skipped,warnings};
}
const esc=(v:string)=>{const s=/^\s*[=+\-@\t\r|]/.test(v)?"'"+v:v;return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s};
export function toCsv(assets:Asset[]){const head=['tag','type','make','model','serial','mac','assignee','department','location','status','condition','purchaseDate','cost','currency','warrantyEnd','expectedReturn','notes'];
 return[head.join(','),...assets.map(a=>[a.tag,a.type,a.make,a.model,a.serial,a.mac,a.assignee,a.department,a.location,a.status,a.condition,a.purchaseDate,a.costMinor==null?'':(a.costMinor/100).toFixed(2),a.currency,a.warrantyEnd,a.expectedReturn,a.notes].map(x=>esc(String(x??''))).join(','))].join('\n')}
export function money(minor:number|null,currency:string){if(minor==null||!Number.isFinite(minor))return'unknown';try{return new Intl.NumberFormat(undefined,{style:'currency',currency:currency||'USD'}).format(minor/100)}catch{return (currency||'USD')+' '+(minor/100).toFixed(2)}}
/** Coerce anything restored/loaded into a safe Asset so a malformed backup cannot crash the register. */
export function normalizeAsset(raw:any):Asset|null{
 if(!raw||typeof raw!=='object'||typeof raw.tag!=='string'||!raw.tag.trim())return null;
 const s=(v:any)=>typeof v==='string'?v:'';
 return{id:s(raw.id)||uid(),tag:raw.tag.trim(),type:(ASSET_TYPES as string[]).includes(raw.type)?raw.type:'other',make:s(raw.make),model:s(raw.model),serial:s(raw.serial),mac:s(raw.mac),assignee:s(raw.assignee),department:s(raw.department),location:s(raw.location),status:(STATUSES as string[]).includes(raw.status)?raw.status:'in-stock',condition:s(raw.condition)||'good',purchaseDate:normalizeDate(s(raw.purchaseDate)),costMinor:typeof raw.costMinor==='number'&&Number.isFinite(raw.costMinor)&&raw.costMinor>=0?raw.costMinor:null,currency:(s(raw.currency)||'USD').toUpperCase().slice(0,3),warrantyEnd:normalizeDate(s(raw.warrantyEnd)),expectedReturn:normalizeDate(s(raw.expectedReturn)),notes:s(raw.notes),sample:!!raw.sample,history:Array.isArray(raw.history)?raw.history.filter((h:any)=>h&&typeof h==='object').map((h:any)=>({at:s(h.at),recordedAt:s(h.recordedAt),event:s(h.event)||'event',actor:s(h.actor),note:s(h.note)})):[]};
}
/**
 * Labelled samples with dates relative to today, so the demo always shows a
 * live mix: one overdue return, one warranty expiring soon, one expired +
 * refresh-review laptop, one repair, fresh stock. Never stale fixed dates.
 */
export function samples(today=todayISO()):Asset[]{
 const now=new Date().toISOString();
 const mk=(p:Partial<Asset>):Asset=>({id:uid(),tag:'',type:'laptop',make:'',model:'',serial:'',mac:'',assignee:'',department:'',location:'HQ — Floor 2',status:'in-stock',condition:'good',purchaseDate:'',costMinor:null,currency:'USD',warrantyEnd:'',expectedReturn:'',notes:'Sample data — delete anytime from Vault.',sample:true,history:[{at:today,recordedAt:now,event:'sample',actor:'KitVault',note:'Labelled sample — delete anytime'}],...p});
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
