export type Doc={id:string;title:string;type:string;system:string;owner:string;approver:string;status:string;framework:string;control:string;evidence:string;expiry:string}
export type Finding={id:string;kind:string;severity:'high'|'medium'|'low';detail:string}
export const TYPES=['AI Policy','DPIA','Model Card','Risk Assessment','Data Processing Record','Incident Plan','Transparency Notice','Human Oversight Plan']
export const REQUIRED=['Model Card','DPIA','Risk Assessment','Transparency Notice','Human Oversight Plan']
export const FRAMEWORKS:Record<string,string[]>={'EU AI Act':['Risk classification','Technical documentation','Record-keeping / logs','Transparency to users','Human oversight','Accuracy & robustness','Data governance'],'NIST AI RMF':['Govern','Map','Measure','Manage'],'ISO 42001':['AI management system','AI policy','Risk & impact assessment','Lifecycle controls','Monitoring & review'],'Internal':['Owner assigned','Approved','Evidence linked','Review date set']}
export const daysTo=(d:string,now=new Date())=>d?Math.ceil((new Date(d+'T00:00:00').getTime()-new Date(now.toDateString()).getTime())/864e5):9999
export function findings(docs:Doc[],now=new Date()):Finding[]{const out:Finding[]=[]
 for(const d of docs){const n=daysTo(d.expiry,now)
  if(n<0)out.push({id:d.id+'-exp',kind:'Expired document',severity:'high',detail:`${d.title} (${d.system}) expired ${-n}d ago — review and re-approve`})
  else if(n<=30)out.push({id:d.id+'-soon',kind:'Expiring ≤30d',severity:'medium',detail:`${d.title} expires in ${n}d (${d.expiry})`})
  if(d.status!=='approved')out.push({id:d.id+'-draft',kind:'Not approved',severity:'medium',detail:`${d.title} is ${d.status} — not evidence until approved`})
  if(!d.owner)out.push({id:d.id+'-owner',kind:'No owner',severity:'high',detail:`${d.title} has no owner`})
  if(!d.approver)out.push({id:d.id+'-appr',kind:'No approver',severity:'medium',detail:`${d.title} has no approver named`})
  if(!d.evidence)out.push({id:d.id+'-ev',kind:'No evidence link',severity:'medium',detail:`${d.title} has no evidence/document link`})}
 const systems=[...new Set(docs.map(d=>d.system).filter(Boolean))]
 for(const s of systems)for(const t of REQUIRED)
  if(!docs.some(d=>d.system===s&&d.type===t&&d.status==='approved'&&daysTo(d.expiry,now)>=0))
   out.push({id:s+'-'+t,kind:'Missing required document',severity:'high',detail:`${s}: no approved, in-date ${t}`})
 return out.sort((a,b)=>({high:0,medium:1,low:2}[a.severity]-{high:0,medium:1,low:2}[b.severity]))}
export function coverage(docs:Doc[],now=new Date()){const systems=[...new Set(docs.map(d=>d.system).filter(Boolean))]
 const total=systems.length*REQUIRED.length
 const have=systems.reduce((n,s)=>n+REQUIRED.filter(t=>docs.some(d=>d.system===s&&d.type===t&&d.status==='approved'&&daysTo(d.expiry,now)>=0)).length,0)
 return{systems:systems.length,have,total,pct:total?Math.round(have/total*100):0}}
export const guard=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s
const split=(l:string)=>l.split(',').map(s=>s.trim())
export function parseCsv(text:string):Doc[]{const lines=text.trim().split(/\r?\n/);if(lines.length<2)return[]
 const h=split(lines[0]).map(s=>s.toLowerCase());const ix=(...n:string[])=>h.findIndex(x=>n.includes(x))
 const ti=ix('title','document','name'),ty=ix('type'),si=ix('system','ai system','model'),oi=ix('owner'),ai=ix('approver'),sti=ix('status'),fi=ix('framework'),ci=ix('control'),ei=ix('evidence','link','url'),exi=ix('expiry','expires','review date')
 return lines.slice(1).filter(Boolean).map((l,i)=>{const c=split(l);return{id:Date.now()+'-'+i,title:c[ti]||'',type:ty>=0?c[ty]:'AI Policy',system:si>=0?c[si]:'',owner:oi>=0?c[oi]:'',approver:ai>=0?c[ai]:'',status:sti>=0?c[sti].toLowerCase():'draft',framework:fi>=0?c[fi]:'EU AI Act',control:ci>=0?c[ci]:'',evidence:ei>=0?c[ei]:'',expiry:exi>=0?c[exi]:''}}).filter(d=>d.title)}
export function docsCsv(docs:Doc[]):string{return['title,type,system,owner,approver,status,framework,control,evidence,expiry',...docs.map(d=>[d.title,d.type,d.system,d.owner,d.approver,d.status,d.framework,d.control,d.evidence,d.expiry].map(v=>guard(String(v))).join(','))].join('\n')}
export const sample:Doc[]=[
 {id:'s1',title:'Support Copilot Model Card v2',type:'Model Card',system:'Support Copilot',owner:'ML Lead',approver:'CTO',status:'approved',framework:'EU AI Act',control:'Technical documentation',evidence:'https://example.com/model-card',expiry:'2027-06-30'},
 {id:'s2',title:'Support Copilot DPIA',type:'DPIA',system:'Support Copilot',owner:'DPO',approver:'',status:'draft',framework:'EU AI Act',control:'Data governance',evidence:'',expiry:'2026-12-20'},
 {id:'s3',title:'Company AI Use Policy',type:'AI Policy',system:'',owner:'',approver:'CEO',status:'approved',framework:'ISO 42001',control:'AI policy',evidence:'https://example.com/ai-policy',expiry:'2027-01-15'},
 {id:'s4',title:'Hiring Screener Risk Assessment',type:'Risk Assessment',system:'Hiring Screener',owner:'HR Lead',approver:'Legal',status:'approved',framework:'EU AI Act',control:'Risk classification',evidence:'https://example.com/risk',expiry:'2026-11-01'}]
