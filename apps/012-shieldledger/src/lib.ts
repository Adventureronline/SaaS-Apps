export type Status='yes'|'partial'|'no'|'unknown';
export interface Control{id:string;name:string;category:string;weight:number;status:Status;evidence:string;owner:string;due:string;fix:string;source:string}
export const CONTROLS:Omit<Control,'status'|'evidence'|'owner'|'due'|'source'>[]=[
{id:'mfa',name:'MFA on email & admin accounts',category:'Identity',weight:15,fix:'Enforce MFA for all staff, admins first'},
{id:'backup',name:'Backups tested (restore drill)',category:'Recovery',weight:15,fix:'Run a restore drill and record date'},
{id:'patch',name:'Patching within policy',category:'Devices',weight:12,fix:'Patch overdue devices (see PatchLedger)'},
{id:'edr',name:'EDR/antivirus on every device',category:'Devices',weight:10,fix:'Install EDR on uncovered devices'},
{id:'dmarc',name:'Email DMARC/SPF enforced',category:'Email',weight:10,fix:'Move DMARC to quarantine/reject'},
{id:'passwords',name:'Password manager in use',category:'Identity',weight:8,fix:'Roll out password manager'},
{id:'training',name:'Staff phishing training',category:'People',weight:7,fix:'Run training + simulation'},
{id:'access',name:'Leaver access removed promptly',category:'Identity',weight:8,fix:'Offboarding checklist within 24h'},
{id:'encryption',name:'Disk encryption on laptops',category:'Devices',weight:7,fix:'Enable BitLocker/FileVault'},
{id:'incident',name:'Incident response plan',category:'Governance',weight:8,fix:'Write 1-page IR plan with contacts'}];
export const sample=():Control[]=>CONTROLS.map((c,i)=>({...c,status:(['yes','partial','partial','yes','no','partial','no','yes','unknown','no'] as Status[])[i],evidence:i%3?'SAMPLE evidence note':'',owner:'IT Lead',due:'2027-01-15',source:'SAMPLE'}));
const pts=(s:Status)=>s==='yes'?1:s==='partial'?0.5:0;
export function score(cs:Control[]){const max=cs.reduce((a,c)=>a+c.weight,0);const got=cs.reduce((a,c)=>a+c.weight*pts(c.status),0);return max?Math.round(got/max*100):0}
export function gaps(cs:Control[]){return cs.filter(c=>c.status!=='yes').map(c=>({...c,lost:+(c.weight*(1-pts(c.status))).toFixed(1)})).sort((a,b)=>b.lost-a.lost)}
export function grade(s:number){return s>=85?'Strong':s>=65?'Fair':s>=45?'At risk':'Exposed'}
export function parseImport(text:string,cs:Control[]){let rows:any[]=[];try{const j=JSON.parse(text);rows=Array.isArray(j)?j:j.controls||j.findings||[]}catch{const lines=text.trim().split(/\r?\n/);const head=lines[0].split(',').map(h=>h.trim().toLowerCase());rows=lines.slice(1).map(l=>{const v=l.split(',');const o:any={};head.forEach((h,i)=>o[h]=v[i]?.trim());return o})}let matched=0;const updated=cs.map(c=>{const r=rows.find((r:any)=>JSON.stringify(r).toLowerCase().includes('"'+c.id+'"')||String(r.control||r.name||'').toLowerCase().includes(c.id));if(!r)return c;matched++;const raw=String(r.status||r.state||r.result||'').toLowerCase();const status:Status=/yes|pass|compliant|done/.test(raw)?'yes':/partial|warn/.test(raw)?'partial':/no|fail|overdue/.test(raw)?'no':c.status;return{...c,status,evidence:String(r.evidence||r.note||c.evidence),source:'imported'}});return{updated,matched}}
export const csvEscape=(v:string)=>/^[=+\-@]/.test(v)?"'"+v:v.includes(',')?'"'+v.replace(/"/g,'""')+'"':v;
export function toCsv(cs:Control[]){return 'id,control,category,weight,status,evidence,owner,due,fix\n'+cs.map(c=>[c.id,c.name,c.category,c.weight,c.status,c.evidence,c.owner,c.due,c.fix].map(x=>csvEscape(String(x))).join(',')).join('\n')}
export function dmarcVerdict(txt:string[]){const d=txt.find(t=>t.includes('v=DMARC1'));if(!d)return{status:'no' as Status,detail:'No DMARC record'};const p=/p=(\w+)/.exec(d)?.[1];return{status:p==='reject'||p==='quarantine'?'yes' as Status:'partial' as Status,detail:d}}
