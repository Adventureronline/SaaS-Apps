export type Severity = 'high'|'medium'|'low'|'info';
export interface Finding { id:string; domain:string; host?:string; kind:string; severity:Severity; title:string; detail:string; at:string; suppressed?:boolean; sample?:boolean }
export interface Asset { host:string; domain:string; firstSeen:string; lastSeen:string; misses:number; state:'present'|'missing-once'|'gone'; owner:string; status:'new'|'known'|'investigating'|'ignored'; notes:string; a:string[]; cname:string; certNotAfter?:string; issuer?:string; sample?:boolean; ports?:number[]; cves?:string[]; internetDbAt?:string; internetDb?:string }
export interface Snapshot { domain:string; at:string; hosts:string[] }
export interface DomainInfo { root:string; owner:string; attested:boolean; addedAt:string; lastScan?:string; domainExpiry?:string; registrar?:string; spf?:string; dmarc?:string; caa:string[]; ns:string[]; mx:string[]; sourceNote?:string; dnsFailed?:string[]; dkim?:string; mtaSts?:string; tlsRpt?:string; sample?:boolean }
export const uid = () => Math.random().toString(36).slice(2,10);
export function normalizeDomain(input:string):string{
  let s=input.trim().toLowerCase().replace(/^https?:\/\//,'').split('/')[0].split(':')[0].replace(/\.$/,'');
  if(s.startsWith('*.')) s=s.slice(2);
  // www. is NOT stripped: scanning www.example.com scans that host, not the apex.
  return s;
}
export function isValidDomain(s:string):boolean{
  return /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(s) && !s.includes('..');
}
export function cleanTxt(data:string):string{ return data.replace(/^"|"$/g,'').replace(/" "/g,''); }
export function parseSPF(txts:string[]){
  const allRecs=txts.map(cleanTxt).filter(t=>/^v=spf1\b/i.test(t));
  const rec=allRecs[0];
  if(allRecs.length>1) return {present:true,record:rec,all:null as string|null,weak:true,reason:`${allRecs.length} SPF records published — receivers must treat SPF as invalid (permerror). Keep exactly one.`};
  if(!rec) return {present:false,record:'',all:null as string|null,weak:true,reason:'No SPF record — spoofing mail from this domain is easier.'};
  const m=rec.match(/([+\-~?])all\b/); const all=m?m[1]+'all':null;
  const weak = all==='+all'||all==='?all'||all===null;
  return {present:true,record:rec,all,weak,reason: weak?`SPF ends ${all??'with no all mechanism'} — too permissive.`:`SPF ends ${all}.`};
}
export function parseDMARC(txts:string[]){
  const allRecs=txts.map(cleanTxt).filter(t=>/^v=DMARC1\b/i.test(t));
  const rec=allRecs[0];
  if(allRecs.length>1) return {present:true,record:rec,p:null as string|null,sp:null as string|null,pct:null as number|null,weak:true,reason:`${allRecs.length} DMARC records published — receivers ignore DMARC when more than one exists. Keep exactly one.`};
  if(!rec) return {present:false,record:'',p:null as string|null,sp:null as string|null,pct:null as number|null,weak:true,reason:'No DMARC record — spoofed mail has no policy or reporting.'};
  const tag=(k:string)=>{const m=rec.match(new RegExp(`(?:^|;)\\s*${k}=([^;]+)`,'i'));return m?m[1].trim().toLowerCase():null};
  const p=tag('p'), sp=tag('sp'); const pctRaw=tag('pct'); const pct=pctRaw?parseInt(pctRaw,10):100;
  const weak=p==='none'||p===null;
  return {present:true,record:rec,p,sp,pct,weak,reason:weak?'DMARC p=none — monitoring only, spoofed mail still delivered.':`DMARC p=${p}${sp?`, sp=${sp}`:''}, pct=${pct}.`};
}
export const CLOUD_SUFFIXES=['github.io','herokuapp.com','azurewebsites.net','cloudapp.net','s3.amazonaws.com','amazonaws.com','netlify.app','vercel.app','pages.dev','firebaseapp.com','web.app','appspot.com','elasticbeanstalk.com','readthedocs.io','surge.sh','bitbucket.io','gitlab.io','myshopify.com','zendesk.com','freshdesk.com','ghost.io','pantheonsite.io','trafficmanager.net'];
export function danglingRisk(cname:string, targetStatus:number|null, targetHasAddress:boolean){
  const target=cname.replace(/\.$/,'').toLowerCase();
  const suffix=CLOUD_SUFFIXES.find(s=>target===s||target.endsWith('.'+s));
  if(!suffix) return {risk:'none' as const,confidence:'n/a',reason:'CNAME target is not a known claimable cloud suffix.'};
  if(targetStatus===3) return {risk:'high' as const,confidence:'confirmed NXDOMAIN',reason:`CNAME → ${target} (${suffix}) and target returns NXDOMAIN. Classic takeover shape — verify the cloud resource is really unclaimed before acting.`};
  if(!targetHasAddress) return {risk:'medium' as const,confidence:'possible — no address, not NXDOMAIN proof',reason:`CNAME → ${target} (${suffix}) with no A/AAAA answer. Absence alone is not proof; check the provider.`};
  return {risk:'low' as const,confidence:'target resolves',reason:`CNAME → ${target} (${suffix}) and target still resolves.`};
}
export function diffHosts(prev:string[],current:string[]){
  const p=new Set(prev),c=new Set(current);
  return {added:current.filter(h=>!p.has(h)).sort(),removed:prev.filter(h=>!c.has(h)).sort(),kept:current.filter(h=>p.has(h)).sort()};
}
export function nextAssetState(prev:Asset|undefined,present:boolean,now:string,host:string,domain:string):Asset{
  if(present) return {...(prev??{host,domain,firstSeen:now,owner:'',status:'new' as const,notes:'',a:[],cname:''}),host,domain,lastSeen:now,misses:0,state:'present'};
  const misses=(prev?.misses??0)+1;
  return {...(prev??{host,domain,firstSeen:now,lastSeen:now,owner:'',status:'known' as const,notes:'',a:[],cname:''}),misses,state:misses>=2?'gone':'missing-once'};
}
export function daysUntil(iso:string|undefined,now=new Date()):number|null{
  if(!iso) return null; const t=Date.parse(iso); if(isNaN(t)) return null;
  return Math.ceil((t-now.getTime())/86400000);
}
export function expirySeverity(kind:'cert'|'domain',days:number|null):Severity|null{
  if(days===null) return null;
  if(kind==='cert'){ if(days<0||days<=7) return 'high'; if(days<=30) return 'medium'; return null; }
  if(days<=30) return 'high'; if(days<=60) return 'medium'; return null;
}
export const SEV_WEIGHT:Record<Severity,number>={high:25,medium:10,low:3,info:1};
export function riskScore(findings:Finding[]){
  const active=findings.filter(f=>!f.suppressed);
  const score=Math.min(100,active.reduce((s,f)=>s+SEV_WEIGHT[f.severity],0));
  const counts={high:0,medium:0,low:0,info:0} as Record<Severity,number>;
  active.forEach(f=>counts[f.severity]++);
  return {score,counts,formula:'high×25 + medium×10 + low×3 + info×1, capped 100. Suppressed excluded.'};
}
export function extractHosts(issuances:any[],root:string){
  const map=new Map<string,{first:string;last:string;notAfter?:string;issuer?:string;wildcard:boolean}>();
  for(const iss of issuances||[]){
    for(const raw of (iss.dns_names||[]) as string[]){
      const host=raw.toLowerCase().replace(/\.$/,'');
      if(host!==root && !host.endsWith('.'+root)) continue;
      const cur=map.get(host); const nb=iss.not_before||'', na=iss.not_after||'';
      if(!cur) map.set(host,{first:nb,last:nb,notAfter:na,issuer:iss.issuer?.name,wildcard:host.startsWith('*.')});
      else { if(nb&&(!cur.first||nb<cur.first))cur.first=nb; if(nb&&nb>cur.last)cur.last=nb; if(na&&(!cur.notAfter||na>cur.notAfter)){cur.notAfter=na;cur.issuer=iss.issuer?.name;} }
    }
  }
  return [...map.entries()].map(([host,v])=>({host,...v})).sort((a,b)=>a.host.localeCompare(b.host));
}
export function parseDoH(json:any){ return {status:json?.Status??-1,answers:(json?.Answer||[]).map((a:any)=>({name:a.name,type:a.type,ttl:a.TTL,data:String(a.data)}))}; }
export function neutralize(v:string){ return /^[=+\-@\t\r]/.test(v)?"'"+v:v; }
function csvCell(v:string){ const s=neutralize(String(v??'')); return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s; }
export function assetsToCsv(assets:Asset[]){
  const head='host,domain,state,status,owner,first_seen,last_seen,misses,a_records,cname,cert_not_after,issuer,notes,sample,ports,cves';
  return [head,...assets.map(a=>[a.host,a.domain,a.state,a.status,a.owner,a.firstSeen,a.lastSeen,String(a.misses),a.a.join(' '),a.cname,a.certNotAfter||'',a.issuer||'',a.notes,a.sample?'SAMPLE':'',(a.ports||[]).join(' '),(a.cves||[]).join(' ')].map(csvCell).join(','))].join('\n');
}
export function parseCsv(text:string):Record<string,string>[]{
  const rows:string[][]=[]; let row:string[]=[],cell='',q=false;
  for(let i=0;i<text.length;i++){const c=text[i];
    if(q){ if(c==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=c; }
    else if(c==='"') q=true;
    else if(c===','){row.push(cell);cell='';}
    else if(c==='\n'){row.push(cell);rows.push(row);row=[];cell='';}
    else if(c!=='\r') cell+=c;
  }
  if(cell||row.length){row.push(cell);rows.push(row);}
  if(!rows.length) return [];
  const head=rows[0].map(h=>h.trim().toLowerCase());
  return rows.slice(1).filter(r=>r.some(c=>c.trim())).map(r=>Object.fromEntries(head.map((h,i)=>[h,(r[i]||'').trim()])));
}
export function importAssets(text:string,now:string):Asset[]{
  return parseCsv(text).map(r=>{
    const host=(r.host||r.hostname||r.subdomain||'').toLowerCase().replace(/\.$/,'');
    const domain=(r.domain||registrableDomain(host)).toLowerCase();
    return {host,domain,firstSeen:r.first_seen||now,lastSeen:r.last_seen||now,misses:parseInt(r.misses||'0',10)||0,state:(['present','missing-once','gone'].includes(r.state)?r.state:'present') as Asset['state'],owner:r.owner||'',status:(['new','known','investigating','ignored'].includes(r.status)?r.status:'known') as Asset['status'],notes:r.notes||'',a:(r.a_records||'').split(/\s+/).filter(Boolean),cname:r.cname||'',certNotAfter:r.cert_not_after||undefined,issuer:r.issuer||undefined};
  }).filter(a=>isValidDomain(a.host.replace(/^\*\./,'')));
}

/** A domain counts as scanned only after a completed live scan (lastScan set).
 * Before that, SPF/DMARC/CAA/NS/MX/expiry/assets are unknown — never "missing". */
export function isScanned(d:DomainInfo):boolean{ return !!d.lastScan; }
export function isSampleDomain(d:DomainInfo,assets:Asset[]=[]):boolean{
  return (d.sourceNote||'').startsWith('SAMPLE') || assets.some(a=>a.domain===d.root&&a.sample);
}
/** Findings that may count toward risk: only from scanned domains.
 * Unscanned domains have unknown posture, so they contribute nothing. */
export function findingsForRisk(findings:Finding[],domains:DomainInfo[]):Finding[]{
  const scanned=new Set(domains.filter(d=>isScanned(d)&&!d.sample&&!(d.sourceNote||'').startsWith('SAMPLE')).map(d=>d.root));
  return findings.filter(f=>scanned.has(f.domain)&&!f.sample);
}
export const NOT_SCANNED='Not scanned yet';

/** Null MX (RFC 7505): "0 ." means the domain accepts no mail — not 1 mail server. */
export function isNullMx(mx:string[]):boolean{
  return mx.length>0 && mx.every(m=>/^\s*0\s+\.\s*$/.test(m));
}
/** DoH CAA data looks like: 0 issue "letsencrypt.org" — strip quotes for display. */
export function cleanCaa(data:string):string{ return data.replace(/"/g,'').trim(); }

// ---- Advance pass v0.3.0 ----
export const VERSION='0.3.0';
export const SECOND_LEVEL_SUFFIXES=['co.uk','org.uk','ac.uk','gov.uk','co.in','com.in','net.in','org.in','firm.in','ind.in','com.au','net.au','org.au','co.nz','com.br','com.cn','com.tw','com.hk','com.sg','co.jp','co.kr','co.za','com.mx','com.ar','com.co','com.pl','com.tr','com.ua','co.il','com.eg','com.ng','com.pk','com.bd','com.np','com.lk','com.my','com.ph','com.vn','com.id','co.th','co.id'];
export function registrableDomain(host:string):string{
  const h=host.toLowerCase().replace(/^\*\./,'').replace(/\.$/,'');const parts=h.split('.').filter(Boolean);
  if(parts.length<=2)return h;
  const last2=parts.slice(-2).join('.');
  if(SECOND_LEVEL_SUFFIXES.includes(last2)||CLOUD_SUFFIXES.includes(last2))return parts.slice(-3).join('.');
  return last2;
}
export const apexOf=(host:string)=>registrableDomain(host);
export interface MapState{domains:DomainInfo[];assets:Asset[];snapshots:Snapshot[];findings:Finding[]}
export function purgeSamples<T extends MapState>(s:T):T{
  const domains=s.domains.filter(d=>!d.sample&&!(d.sourceNote||'').startsWith('SAMPLE'));
  const roots=new Set(domains.map(d=>d.root));
  return{...s,domains,assets:s.assets.filter(a=>!a.sample&&roots.has(a.domain)),
    snapshots:s.snapshots.filter(x=>roots.has(x.domain)),
    findings:s.findings.filter(f=>!f.sample&&roots.has(f.domain))};
}
export const hasSampleState=(s:MapState)=>s.domains.some(d=>d.sample||(d.sourceNote||'').startsWith('SAMPLE'))||s.assets.some(a=>a.sample)||s.findings.some(f=>f.sample);
export function isValidIpv4(ip:string):boolean{
  const m=/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip.trim());if(!m)return false;
  return m.slice(1).every(p=>!(p.length>1&&p.startsWith('0'))&&Number(p)<=255);
}
export interface InternetDb{state:'known'|'unknown';ports:number[];cves:string[];hostnames:string[];detail:string}
// Failure/404/rate-limit = unknown, never "no open ports / no CVEs".
export function parseInternetDb(status:number,json:any):InternetDb{
  if(status===404)return{state:'unknown',ports:[],cves:[],hostnames:[],detail:'Shodan InternetDB has no data for this IP — unknown, not clean.'};
  if(status!==200||!json||typeof json!=='object')return{state:'unknown',ports:[],cves:[],hostnames:[],detail:`Shodan InternetDB lookup failed (${status||'network'}) — unknown, not clean.`};
  const ports=(Array.isArray(json.ports)?json.ports:[]).filter((x:any)=>Number.isInteger(x)&&x>0&&x<65536);
  const cves=(Array.isArray(json.vulns)?json.vulns:[]).map(String).filter((x:string)=>/^CVE-\d{4}-\d+$/i.test(x));
  return{state:'known',ports,cves,hostnames:(Array.isArray(json.hostnames)?json.hostnames:[]).map(String),
    detail:`Shodan InternetDB: ${ports.length} open port(s)${cves.length?`, ${cves.length} known CVE(s)`:', no CVEs listed'} (passive scan data, may be stale).`};
}
export const RISKY_PORTS=new Set([21,23,445,1433,3306,3389,5432,5900,6379,9200,11211,27017]);
export function internetDbFindings(host:string,ip:string,r:InternetDb,at:string,domain:string):Finding[]{
  if(r.state!=='known')return[];
  const out:Finding[]=[];const risky=r.ports.filter(p=>RISKY_PORTS.has(p));
  if(risky.length)out.push({id:uid(),domain,host,kind:'open-port',severity:'medium',title:`Risky open port(s) ${risky.join(', ')} — ${host}`,detail:`${ip}: ${r.detail} Source: Shodan InternetDB, checked ${at}. Verify exposure is intended.`,at});
  else if(r.ports.length)out.push({id:uid(),domain,host,kind:'open-port',severity:'info',title:`Open ports ${r.ports.join(', ')} — ${host}`,detail:`${ip}: ${r.detail} Source: Shodan InternetDB, checked ${at}.`,at});
  if(r.cves.length)out.push({id:uid(),domain,host,kind:'cve',severity:'high',title:`Known CVE(s) on ${host}: ${r.cves.slice(0,5).join(', ')}`,detail:`${ip} listed by Shodan InternetDB with ${r.cves.join(', ')}. Checked ${at}; verify version/patch state — listing alone is not proof of exploitability.`,at});
  return out;
}
export const DKIM_SELECTORS=['default','google','selector1','selector2','k1','mail','dkim','s1','s2'];
export function parseDkim(txts:string[]):{present:boolean;record:string}{
  const rec=txts.map(cleanTxt).find(t=>/^v=DKIM1\b/i.test(t)||/\bp=[A-Za-z0-9+/=]{20,}/.test(t));
  return{present:!!rec,record:rec||''};
}
export function parseMtaSts(txts:string[]):{present:boolean;id:string}{
  const rec=txts.map(cleanTxt).find(t=>/^v=STSv1\b/i.test(t));
  const m=rec?.match(/id=([^;\s]+)/i);return{present:!!rec,id:m?m[1]:''};
}
export function makeBackup(s:MapState){return{app:'PerimeterMap',version:VERSION,exportedAt:new Date().toISOString(),sample:hasSampleState(s),state:s}}
export function parseBackup(text:string):MapState|null{
  try{const raw=JSON.parse(text);const s=(raw&&raw.state)?raw.state:raw;
   if(!s||!Array.isArray(s.domains)||!Array.isArray(s.assets))return null;
   const seen=new Set<string>();const domains=s.domains.filter((d:DomainInfo)=>d&&isValidDomain(d.root)&&!seen.has(d.root)&&(seen.add(d.root),true));
   const roots=new Set(domains.map((d:DomainInfo)=>d.root));const aSeen=new Set<string>();
   const assets=s.assets.filter((a:Asset)=>a&&isValidDomain(String(a.host||'').replace(/^\*\./,''))&&roots.has(a.domain)&&!aSeen.has(a.domain+'|'+a.host)&&(aSeen.add(a.domain+'|'+a.host),true));
   return{domains,assets,snapshots:(Array.isArray(s.snapshots)?s.snapshots:[]).filter((x:Snapshot)=>roots.has(x.domain)),
     findings:(Array.isArray(s.findings)?s.findings:[]).filter((f:Finding)=>roots.has(f.domain))};
  }catch{return null}
}
