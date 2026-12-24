export type AssetType='laptop'|'desktop'|'phone'|'tablet'|'monitor'|'server'|'network'|'peripheral'|'other';
export type Status='in-use'|'in-stock'|'in-repair'|'lost'|'retired'|'disposed';
export interface Hist{at:string;recordedAt:string;event:string;actor:string;note:string}
export interface Asset{id:string;tag:string;type:AssetType;make:string;model:string;serial:string;mac:string;assignee:string;department:string;location:string;status:Status;condition:string;purchaseDate:string;costMinor:number|null;currency:string;warrantyEnd:string;expectedReturn:string;notes:string;sample?:boolean;history:Hist[]}
export interface Settings{currency:string;refreshAgeYears:number;lifeMonths:Record<string,number>;salvagePct:number}
export const defaultSettings:Settings={currency:'USD',refreshAgeYears:4,salvagePct:5,lifeMonths:{laptop:36,desktop:36,phone:24,tablet:24,monitor:60,server:72,network:72,peripheral:36,other:36}};
export const uid=()=> (globalThis.crypto?.randomUUID?.()||'id-'+Math.random().toString(36).slice(2)+Date.now().toString(36));
export const todayISO=(d=new Date())=>d.toISOString().slice(0,10);
export function daysBetween(a:string,b:string){return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)}
export function ageYears(purchase:string,today=todayISO()){if(!purchase)return null;return Math.max(0,daysBetween(purchase,today)/365.25)}
export function completedMonths(from:string,to:string){if(!from)return 0;const a=new Date(from+'T00:00:00Z'),b=new Date(to+'T00:00:00Z');let m=(b.getUTCFullYear()-a.getUTCFullYear())*12+b.getUTCMonth()-a.getUTCMonth();if(b.getUTCDate()<a.getUTCDate())m--;return Math.max(0,m)}
export function bookValueMinor(a:Asset,s:Settings,today=todayISO()):number|null{
 if(a.costMinor==null||!a.purchaseDate)return null;
 const life=s.lifeMonths[a.type]||36; const salvage=Math.round(a.costMinor*s.salvagePct/100);
 const dep=(a.costMinor-salvage)/life*completedMonths(a.purchaseDate,today);
 return Math.max(salvage,Math.round(a.costMinor-dep));
}
export function warrantyState(a:Asset,today=todayISO()){if(!a.warrantyEnd)return{state:'unknown' as const,days:null as number|null};const d=daysBetween(today,a.warrantyEnd);return{state:d<0?'expired' as const:d<=90?'expiring' as const:'active' as const,days:d}}
export function refreshReasons(a:Asset,s:Settings,today=todayISO()):string[]{
 if(['retired','disposed','lost'].includes(a.status))return[];const r:string[]=[];const age=ageYears(a.purchaseDate,today);
 if(age!=null&&age>=s.refreshAgeYears)r.push(`age ${age.toFixed(1)}y ≥ ${s.refreshAgeYears}y threshold`);
 if(warrantyState(a,today).state==='expired')r.push('warranty expired');
 if(a.condition.toLowerCase()==='poor')r.push('condition: poor');
 return r;
}
export function isOverdueReturn(a:Asset,today=todayISO()){return a.status==='in-use'&&!!a.expectedReturn&&daysBetween(a.expectedReturn,today)>0}
export const normKey=(v:string)=>v.trim().toUpperCase().replace(/[\s\-_.]/g,'');
const JUNK=new Set(['','NA','NONE','UNKNOWN','00000000','12345678','TOBEFILLEDBYOEM','DEFAULTSTRING','SYSTEMSERIALNUMBER','NOTSPECIFIED','0123456789']);
export const isJunkSerial=(v:string)=>JUNK.has(normKey(v))||/^0+$/.test(normKey(v))||/^X+$/.test(normKey(v));
export function nextTag(assets:Asset[]){let n=assets.length+1;const used=new Set(assets.map(a=>normKey(a.tag)));while(used.has(normKey('KIT-'+String(n).padStart(4,'0'))))n++;return 'KIT-'+String(n).padStart(4,'0')}
export function qrPayload(a:Asset){return 'KITLEDGER:'+a.tag}
export function parseMac(input:string):string|null{const hex=input.trim().toUpperCase().replace(/[^0-9A-F]/g,'');if(hex.length<6||hex.length>12||hex.length%2)return null;return hex.padEnd(12,'0').match(/.{2}/g)!.join(':')}
export function macFlags(mac:string){const first=parseInt(mac.slice(0,2),16);return{multicast:!!(first&1),locallyAdministered:!!(first&2)}}
export function parseManuf(text:string):Map<string,string>{const m=new Map<string,string>();
 for(const line of text.split('\n')){if(!line||line.startsWith('#'))continue;const parts=line.split('\t').map(x=>x.trim()).filter(Boolean);if(parts.length<2)continue;
  const block=parts[0].toUpperCase();const name=parts[parts.length-1];
  const clean=block.replace(/\/\d+$/,'');const hex=clean.replace(/[^0-9A-F]/g,'');
  if(hex.length>=6)m.set(hex,name);}
 return m;}
export function lookupOui(map:Map<string,string>,mac:string):string|null{const hex=mac.replace(/:/g,'');
 for(const len of [9,7,6]){const hit=map.get(hex.slice(0,len));if(hit)return hit;}
 return null;}
export function parseCsv(text:string):Record<string,string>[]{
 const rows:string[][]=[];let row:string[]=[],cur='',q=false;
 for(let i=0;i<text.length;i++){const c=text[i];
  if(q){if(c==='"'){if(text[i+1]==='"'){cur+='"';i++}else q=false}else cur+=c}
  else if(c==='"')q=true;else if(c===','){row.push(cur);cur=''}else if(c==='\n'){row.push(cur);rows.push(row);row=[];cur=''}else if(c!=='\r')cur+=c;}
 if(cur||row.length){row.push(cur);rows.push(row)}
 const clean=rows.filter(r=>r.some(c=>c.trim()));
 if(clean.length<2)return[];
 const head=clean[0].map(h=>h.trim().toLowerCase().replace(/[^a-z0-9]/g,''));
 return clean.slice(1).map(r=>Object.fromEntries(head.map((h,i)=>[h,(r[i]||'').trim()])));
}
const pick=(r:Record<string,string>,...ks:string[])=>{for(const k of ks)if(r[k])return r[k];return''};
export interface ImportResult{assets:Asset[];added:number;updated:number;skipped:{row:number;reason:string}[];warnings:string[]}
export function importAssets(existing:Asset[],text:string,actor='import'):ImportResult{
 const rows=parseCsv(text);const out=existing.map(a=>({...a,history:[...a.history]}));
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
  const costRaw=pick(r,'cost','purchasecost','price');const cost=costRaw?Math.round(parseFloat(costRaw.replace(/[^0-9.]/g,''))*100):null;
  const fields:Partial<Asset>={type:(pick(r,'type','category').toLowerCase()||'other') as AssetType,make:pick(r,'make','manufacturer','brand','vendor'),model:pick(r,'model'),serial,mac:pick(r,'mac','macaddress'),assignee:pick(r,'assignee','assignedto','owner','employee','user'),department:pick(r,'department','dept'),location:pick(r,'location','site','office'),status:(pick(r,'status').toLowerCase().replace(/[\s_]/g,'-')||'in-stock') as Status,condition:pick(r,'condition')||'good',purchaseDate:pick(r,'purchasedate','purchased','buydate'),costMinor:Number.isFinite(cost as number)?cost:null,currency:pick(r,'currency')||'USD',warrantyEnd:pick(r,'warrantyend','warranty','warrantyexpiry'),expectedReturn:pick(r,'expectedreturn','returndate'),notes:pick(r,'notes','note')};
  const target=byTag||bySerial;
  if(target){
   if(['retired','disposed'].includes(target.status))warnings.push(`Row ${rowNo}: ${target.tag} was ${target.status} and reappeared — flagged for review.`);
   let changed=false;const now=new Date().toISOString();
   for(const[k,v]of Object.entries(fields)){if(v===''||v==null)continue;
     if((target as any)[k]!==v){(target as any)[k]=v;changed=true}}
   if(changed){target.history.push({at:todayISO(),recordedAt:now,event:'import-update',actor,note:`Updated by CSV import row ${rowNo}`});updated++}
  }else{
   const a:Asset={id:uid(),tag:tag||nextTag(out),type:fields.type!,make:fields.make||'',model:fields.model||'',serial,mac:fields.mac||'',assignee:fields.assignee||'',department:fields.department||'',location:fields.location||'',status:fields.status!,condition:fields.condition||'good',purchaseDate:fields.purchaseDate||'',costMinor:fields.costMinor??null,currency:fields.currency||'USD',warrantyEnd:fields.warrantyEnd||'',expectedReturn:fields.expectedReturn||'',notes:fields.notes||'',history:[{at:todayISO(),recordedAt:new Date().toISOString(),event:'imported',actor,note:`CSV import row ${rowNo}`}]};
   if(a.assignee&&a.status==='in-stock')a.status='in-use';
   out.push(a);added++;
  }
 });
 return{assets:out,added,updated,skipped,warnings};
}
const esc=(v:string)=>{const s=/^[=+\-@\t]/.test(v)?"'"+v:v;return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s};
export function toCsv(assets:Asset[]){const head=['tag','type','make','model','serial','mac','assignee','department','location','status','condition','purchaseDate','cost','currency','warrantyEnd','expectedReturn','notes'];
 return[head.join(','),...assets.map(a=>[a.tag,a.type,a.make,a.model,a.serial,a.mac,a.assignee,a.department,a.location,a.status,a.condition,a.purchaseDate,a.costMinor==null?'':(a.costMinor/100).toFixed(2),a.currency,a.warrantyEnd,a.expectedReturn,a.notes].map(x=>esc(String(x))).join(','))].join('\n')}
export function money(minor:number|null,currency:string){if(minor==null)return'unknown';try{return new Intl.NumberFormat(undefined,{style:'currency',currency}).format(minor/100)}catch{return currency+' '+(minor/100).toFixed(2)}}
export function samples():Asset[]{const now=new Date().toISOString();const mk=(p:Partial<Asset>):Asset=>({id:uid(),tag:'',type:'laptop',make:'',model:'',serial:'',mac:'',assignee:'',department:'',location:'HQ',status:'in-stock',condition:'good',purchaseDate:'',costMinor:null,currency:'USD',warrantyEnd:'',expectedReturn:'',notes:'',sample:true,history:[{at:todayISO(),recordedAt:now,event:'sample',actor:'KitLedger',note:'Labelled sample — delete anytime'}],...p});
 return[mk({tag:'KIT-0001',make:'Dell',model:'Latitude 5440',serial:'SMPDL5440',assignee:'A. Example',department:'Engineering',status:'in-use',purchaseDate:'2023-03-15',costMinor:115000,warrantyEnd:'2026-03-14'}),
 mk({tag:'KIT-0002',make:'Apple',model:'MacBook Air M2',serial:'SMPMBA221',assignee:'B. Example',department:'Design',status:'in-use',purchaseDate:'2024-06-01',costMinor:119900,warrantyEnd:'2027-05-31',expectedReturn:'2025-01-10'}),
 mk({tag:'KIT-0003',type:'monitor',make:'LG',model:'27UP850',serial:'SMPLG2785',status:'in-stock',purchaseDate:'2022-01-20',costMinor:44900,warrantyEnd:'2025-01-19',condition:'fair'}),
 mk({tag:'KIT-0004',type:'phone',make:'Samsung',model:'Galaxy A54',serial:'SMPGA5401',status:'in-repair',purchaseDate:'2024-11-05',costMinor:37900,warrantyEnd:'2026-11-04'})];}
