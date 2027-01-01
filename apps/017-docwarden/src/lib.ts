export type RiskClass='unacceptable'|'high'|'limited'|'minimal'|'unknown'
export type Doc={id:string;title:string;type:string;system:string;owner:string;approver:string;status:string;framework:string;control:string;evidence:string;expiry:string;
 version?:string;supersedesId?:string;riskClass?:RiskClass;
 source?:string;checkedAt?:string;notes?:string;sample?:boolean}
export type Finding={id:string;kind:string;severity:'high'|'medium'|'low';detail:string}
export const TYPES=['AI Policy','DPIA','Model Card','Risk Assessment','Data Processing Record','Incident Plan','Transparency Notice','Human Oversight Plan']
export const RISK_CLASSES:RiskClass[]=['unacceptable','high','limited','minimal','unknown']
export const RISK_LABELS:Record<RiskClass,string>={unacceptable:'Unacceptable (prohibited)',high:'High risk',
 limited:'Limited risk (transparency duties)',minimal:'Minimal risk',unknown:'Unknown \u2014 not classified'}
/**
 * Required documents depend on the system's risk class \u2014 a minimal-risk
 * chatbot is not penalised like a high-risk hiring system. `null` means
 * requirements are NOT known (unknown class) or no document set cures it
 * (unacceptable/prohibited): never read as zero requirements or as met.
 */
export const REQUIRED_BY_RISK:Record<RiskClass,string[]|null>={
 unacceptable:null,
 high:['Model Card','DPIA','Risk Assessment','Transparency Notice','Human Oversight Plan','Incident Plan'],
 limited:['Model Card','Risk Assessment','Transparency Notice'],
 minimal:['Model Card','Transparency Notice'],
 unknown:null}
/** The full (high-risk) required set, kept for back-compat. */
export const REQUIRED=REQUIRED_BY_RISK.high as string[]
export function canonicalRiskClass(raw:unknown):RiskClass{
 const n=String(raw??'').trim().toLowerCase().replace(/[\s_-]+/g,' ')
 if(!n)return'unknown'
 if(n.startsWith('unacceptable')||n.startsWith('prohibited')||n.startsWith('banned'))return'unacceptable'
 if(n.startsWith('high'))return'high'
 if(n.startsWith('limited')||n.startsWith('transparency'))return'limited'
 if(n.startsWith('minimal')||n.startsWith('low'))return'minimal'
 return'unknown'}
export const FRAMEWORKS:Record<string,string[]>={
 'EU AI Act':[
  'Art. 6 — Risk classification (high-risk determination)',
  'Art. 9 — Risk management system',
  'Art. 10 — Data and data governance',
  'Art. 11 — Technical documentation',
  'Art. 12 — Record-keeping (automatic logs)',
  'Art. 13 — Transparency & instructions for deployers',
  'Art. 14 — Human oversight',
  'Art. 15 — Accuracy, robustness & cybersecurity',
  'Art. 26 — Deployer obligations',
  'Art. 27 — Fundamental rights impact assessment (where applicable)',
  'Art. 50 — Transparency to users (AI disclosure)',
  'Art. 72/73 — Post-market monitoring & serious-incident reporting'],
 'GDPR':[
  'Art. 5 — Processing principles & accountability',
  'Art. 6 — Lawful basis for processing',
  'Art. 25 — Data protection by design & default',
  'Art. 30 — Records of processing activities',
  'Art. 32 — Security of processing',
  'Art. 35 — Data protection impact assessment (DPIA)',
  'Art. 36 — Prior consultation (where required)'],
 'NIST AI RMF':[
  'GOVERN 1–6 — Policies, accountability & culture',
  'MAP 1–5 — Context, categorisation & impacts',
  'MEASURE 1–4 — Methods, evaluation & tracking',
  'MANAGE 1–4 — Prioritised response, monitoring & incidents'],
 'ISO 42001':[
  'Clause 5.2 / A.2 — AI policy',
  'Clause 6.1.2 — AI risk assessment',
  'Clause 6.1.4 / A.5 — AI system impact assessment',
  'A.6 — AI system life cycle',
  'A.7 — Data for AI systems',
  'A.8 — Information for interested parties',
  'A.9 — Use of AI systems',
  'A.10 — Third-party & customer relationships',
  'Clause 9 — Monitoring, measurement & review',
  'Clause 10 — Continual improvement'],
 'Internal':['Owner assigned','Approved','Evidence linked','Review date set']}
/** What each checklist is — and is not. Applicability is never automatic. */
export const FRAMEWORK_NOTES:Record<string,string>={
 'EU AI Act':'Regulation (EU) 2024/1689. Arts. 9–15 are the high-risk requirements (Chapter III, Section 2); which articles apply, and from when, depends on the system classification (Art. 6) and your role (provider vs deployer). A DPIA is a GDPR duty, not an AI Act article.',
 'GDPR':'Regulation (EU) 2016/679. Art. 35 DPIAs are required only where processing is likely to result in high risk to individuals — not for every AI system.',
 'NIST AI RMF':'NIST AI 100-1, AI RMF 1.0 — a voluntary framework: 4 functions, 19 categories, 72 subcategories. GOVERN is cross-cutting; MAP / MEASURE / MANAGE repeat per system across its life cycle.',
 'ISO 42001':'ISO/IEC 42001:2023 AI management system. Clauses 4–10 are the management-system requirements; Annex A (A.2–A.10, 38 controls) is a reference set applied or excluded via risk assessment and the Statement of Applicability — not a mandatory checklist.',
 'Internal':'Your own register hygiene checks. No external authority.'}
const CONTROL_ALIASES:Record<string,string>={
 'risk classification':'Art. 6 — Risk classification (high-risk determination)',
 'technical documentation':'Art. 11 — Technical documentation',
 'record-keeping / logs':'Art. 12 — Record-keeping (automatic logs)',
 'record-keeping':'Art. 12 — Record-keeping (automatic logs)',
 'transparency to users':'Art. 50 — Transparency to users (AI disclosure)',
 'human oversight':'Art. 14 — Human oversight',
 'accuracy & robustness':'Art. 15 — Accuracy, robustness & cybersecurity',
 'data governance':'Art. 10 — Data and data governance',
 'govern':'GOVERN 1–6 — Policies, accountability & culture',
 'map':'MAP 1–5 — Context, categorisation & impacts',
 'measure':'MEASURE 1–4 — Methods, evaluation & tracking',
 'manage':'MANAGE 1–4 — Prioritised response, monitoring & incidents',
 'ai policy':'Clause 5.2 / A.2 — AI policy',
 'ai management system':'Clause 9 — Monitoring, measurement & review',
 'risk & impact assessment':'Clause 6.1.4 / A.5 — AI system impact assessment',
 'lifecycle controls':'A.6 — AI system life cycle',
 'monitoring & review':'Clause 9 — Monitoring, measurement & review'}
const normKey=(s:string)=>s.trim().toLowerCase().replace(/\s+/g,' ')
/** Map a typed/imported control label to the canonical checklist label when known. */
export function canonicalControl(framework:string,control:string):string{
 const c=control.trim();if(!c)return c
 const list=FRAMEWORKS[framework]||[]
 const exact=list.find(x=>normKey(x)===normKey(c));if(exact)return exact
 const alias=CONTROL_ALIASES[normKey(c)]
 if(alias&&list.includes(alias))return alias
 // Accept a bare article/function reference, e.g. "Art. 14" or "A.6".
 const byRef=list.find(x=>normKey(x).startsWith(normKey(c)+' ')||normKey(x).startsWith(normKey(c)+' —'))
 return byRef||c}
export function canonicalFramework(name:string):string{
 const n=normKey(name)
 if(!n)return'EU AI Act'
 if(n.includes('gdpr')||n.includes('general data protection'))return'GDPR'
 if(n.includes('nist'))return'NIST AI RMF'
 if(n.includes('42001')||n.startsWith('iso'))return'ISO 42001'
 if(n.includes('internal'))return'Internal'
 if(n.includes('ai act')||n==='eu')return'EU AI Act'
 return name.trim()}
const TYPE_ALIASES:Record<string,string>={'policy':'AI Policy','ai policy':'AI Policy',
 'dpia':'DPIA','data protection impact assessment':'DPIA','privacy impact assessment':'DPIA',
 'model card':'Model Card','risk assessment':'Risk Assessment','ai risk assessment':'Risk Assessment',
 'data processing record':'Data Processing Record','record of processing':'Data Processing Record',
 'records of processing':'Data Processing Record','ropa':'Data Processing Record',
 'incident plan':'Incident Plan','incident response plan':'Incident Plan',
 'transparency notice':'Transparency Notice','user transparency notice':'Transparency Notice',
 'human oversight plan':'Human Oversight Plan','human oversight':'Human Oversight Plan',
 'oversight plan':'Human Oversight Plan'}
/** Canonical document type: case/alias variants count toward required coverage. */
export function canonicalType(name:string):string{
 const n=normKey(name);if(!n)return'AI Policy'
 return TYPES.find(t=>normKey(t)===n)||TYPE_ALIASES[n]||name.trim()}
/**
 * Import date normalization: ISO passes through; YYYY/MM/DD and
 * 31-Dec-2027 convert; slash dates convert ONLY when unambiguous
 * (one part >12) — 05/06/2027 could be 5 June or May 6, so it is
 * rejected rather than guessed. Returns '' when unusable.
 */
export function normalizeExpiryInput(raw:string):string{
 const v=(raw||'').trim();if(!v)return''
 if(isValidDate(v))return v
 const iso=(y:number,m:number,d:number)=>{
  const out=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`
  return isValidDate(out)?out:''}
 let m=/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(v)
 if(m)return iso(+m[1],+m[2],+m[3])
 m=/^(\d{1,2})[- ](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[- ](\d{4})$/i.exec(v)
 if(m)return iso(+m[3],'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[2].toLowerCase())/3+1,+m[1])
 m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
 if(m){const a=+m[1],b=+m[2]
  if(a>12&&b<=12)return iso(+m[3],b,a)   // 31/12/2027 — only DMY possible
  if(b>12&&a<=12)return iso(+m[3],a,b)}  // 12/31/2027 — only MDY possible
 return''}
/** Approved, in-date, gate-complete documents covering one framework control. */
export function frameworkCoverage(docs:Doc[],framework:string,control:string,now=new Date()):number{
 return currentRealDocs(docs).filter(d=>canonicalFramework(d.framework)===framework&&
  canonicalControl(framework,d.control)===control&&d.status==='approved'&&canApprove(d,now)).length}

/** Strict YYYY-MM-DD calendar-date check (rejects 2026-02-31, 26/12/2026, blanks). */
export function isValidDate(d:string):boolean{
 const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec((d||'').trim());if(!m)return false
 const y=+m[1],mo=+m[2],da=+m[3];if(mo<1||mo>12||da<1||da>31)return false
 const dt=new Date(Date.UTC(y,mo-1,da))
 return dt.getUTCFullYear()===y&&dt.getUTCMonth()===mo-1&&dt.getUTCDate()===da}
/** Days until expiry. NaN for missing/invalid — never silently "far future". */
export const daysTo=(d:string,now=new Date()):number=>{
 if(!isValidDate(d))return NaN
 const [y,mo,da]=d.trim().split('-').map(Number)
 const start=Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())
 return Math.round((Date.UTC(y,mo-1,da)-start)/864e5)}
export const isInDate=(d:Doc,now=new Date())=>isValidDate(d.expiry)&&daysTo(d.expiry,now)>=0
export const isSample=(d:Doc)=>d.sample===true||d.id.startsWith('sample-')||/^sample\b/i.test(d.title.trim())
export function expiryLabel(d:Doc,now=new Date()):string{
 if(!d.expiry.trim())return'No expiry / review date set'
 if(!isValidDate(d.expiry))return`Invalid expiry date "${d.expiry}" — use YYYY-MM-DD`
 const n=daysTo(d.expiry,now)
 return n<0?`Expired ${-n}d ago (${d.expiry})`:n===0?`Expires today (${d.expiry})`:`Expires in ${n}d (${d.expiry})`}

export type EvidenceCheck={ok:boolean;reason?:string;warning?:string}
/**
 * Evidence-link validation. Checks the link is a well-formed http(s) URL
 * with a real host and no embedded credentials. It does NOT fetch the link:
 * a valid URL proves a link was recorded, not that the document behind it
 * exists, is current, or says what the register claims.
 */
export function validateEvidence(raw:string):EvidenceCheck{
 const s=(raw||'').trim()
 if(!s)return{ok:false,reason:'an evidence link'}
 if(/\s/.test(s))return{ok:false,reason:'an evidence link without spaces'}
 let u:URL;try{u=new URL(s)}catch{return{ok:false,reason:'a valid evidence URL (https://…)'}}
 if(u.protocol!=='http:'&&u.protocol!=='https:')
  return{ok:false,reason:'an http(s) evidence link (other schemes are not accepted)'}
 if(!u.hostname)return{ok:false,reason:'an evidence link with a host name'}
 if(u.username||u.password)
  return{ok:false,reason:'an evidence link without embedded credentials (user:password@…)'}
 const host=u.hostname.toLowerCase()
 if(host==='example.com'||host.endsWith('.example.com')||host==='example.org'||host==='example.net'||
    /\.(invalid|test|example)$/.test(host))
  return{ok:true,warning:'placeholder/reserved domain — replace with the real document link'}
 if(host==='localhost'||host==='127.0.0.1'||host==='::1')
  return{ok:true,warning:'localhost link — only reachable on this device'}
 if(u.protocol==='http:')return{ok:true,warning:'plain http link — prefer https for evidence'}
 return{ok:true}}
const isUrl=(s:string)=>validateEvidence(s).ok
/** Approval gate: every reason a document may not be approved right now. Empty = may approve. */
export function approvalBlockers(d:Doc,now=new Date()):string[]{
 const out:string[]=[]
 if(!d.title.trim())out.push('a title')
 if(!d.system.trim())out.push('an AI system')
 if(!d.owner.trim())out.push('a named owner')
 if(!d.approver.trim())out.push('a named approver')
 else if(d.owner.trim()&&normKey(d.owner)===normKey(d.approver))
  out.push('an approver different from the owner (no self-approval)')
 const ev=validateEvidence(d.evidence);if(!ev.ok&&ev.reason)out.push(ev.reason)
 if(!d.expiry.trim())out.push('an expiry / review date')
 else if(!isValidDate(d.expiry))out.push('a valid expiry date (YYYY-MM-DD)')
 else if(daysTo(d.expiry,now)<0)out.push('an in-date expiry (this document is expired — review it first)')
 return out}
export const canApprove=(d:Doc,now=new Date())=>approvalBlockers(d,now).length===0

/** Ids that another document supersedes \u2014 history, not current coverage. */
export function supersededIds(docs:Doc[]):Set<string>{
 const ids=new Set(docs.map(d=>d.id));const out=new Set<string>()
 for(const d of docs)if(d.supersedesId&&d.supersedesId!==d.id&&ids.has(d.supersedesId))out.add(d.supersedesId)
 return out}
export const isSuperseded=(docs:Doc[],d:Doc)=>supersededIds(docs).has(d.id)
export function currentDocs(docs:Doc[]):Doc[]{const sup=supersededIds(docs);return docs.filter(d=>!sup.has(d.id))}
/** Current, non-SAMPLE documents \u2014 the only ones totals/coverage/exports may use. */
export const currentRealDocs=(docs:Doc[])=>currentDocs(docs).filter(d=>!isSample(d))
/** Why a supersedes link is invalid: self, unknown target, or cycle. Null = allowed. */
export function supersedesError(docs:Doc[],docId:string,supersedesId:string):string|null{
 if(!supersedesId)return null
 if(supersedesId===docId)return'a document cannot supersede itself'
 const byId=new Map(docs.map(d=>[d.id,d]))
 if(!byId.has(supersedesId))return'the superseded document is not in the register'
 const seen=new Set<string>([docId]);let cur:string|undefined=supersedesId
 while(cur){if(seen.has(cur))return'that would create a version-chain cycle'
  seen.add(cur);cur=byId.get(cur)?.supersedesId}
 return null}
/** Risk class a system's current real docs agree on; conflict or silence = unknown. */
export function systemRisk(docs:Doc[],system:string):{risk:RiskClass;conflict:boolean}{
 const classes=new Set(currentRealDocs(docs)
  .filter(d=>normKey(d.system)===normKey(system))
  .map(d=>canonicalRiskClass(d.riskClass)).filter(r=>r!=='unknown'))
 if(classes.size===1)return{risk:[...classes][0],conflict:false}
 return{risk:'unknown',conflict:classes.size>1}}
export type SystemSummary={system:string;risk:RiskClass;conflict:boolean;
 required:string[]|null;have:number;total:number|null;pct:number|null;missing:string[]}
export function systemSummaries(docs:Doc[],now=new Date()):SystemSummary[]{
 const real=currentRealDocs(docs)
 return systemNames(real).map(system=>{
  const{risk,conflict}=systemRisk(docs,system)
  const required=conflict?null:REQUIRED_BY_RISK[risk]
  if(!required)return{system,risk,conflict,required:null,have:0,total:null,pct:null,missing:[]}
  const missing=required.filter(t=>!real.some(d=>normKey(d.system)===normKey(system)&&
   canonicalType(d.type)===t&&d.status==='approved'&&canApprove(d,now)))
  const have=required.length-missing.length
  return{system,risk,conflict,required,have,total:required.length,
   pct:Math.round(have/required.length*100),missing}})}
export function findings(docs:Doc[],now=new Date()):Finding[]{const out:Finding[]=[]
 const real=currentRealDocs(docs)
 for(const d of real){const n=daysTo(d.expiry,now)
  if(!d.expiry.trim())out.push({id:d.id+'-noexp',kind:'No expiry date',severity:'medium',detail:`${d.title} has no expiry / review date \u2014 it can never be shown to be in date`})
  else if(!isValidDate(d.expiry))out.push({id:d.id+'-badexp',kind:'Invalid expiry date',severity:'high',detail:`${d.title} has an unreadable expiry "${d.expiry}" \u2014 fix it to YYYY-MM-DD`})
  else if(n<0)out.push({id:d.id+'-exp',kind:'Expired document',severity:'high',detail:`${d.title} (${d.system||'no system'}) expired ${-n}d ago \u2014 review and re-approve`})
  else if(n<=30)out.push({id:d.id+'-soon',kind:'Expiring \u226430d',severity:'medium',detail:`${d.title} expires in ${n}d (${d.expiry})`})
  else if(n>1826)out.push({id:d.id+'-far',kind:'Review date unusually far',severity:'low',detail:`${d.title} is not due for review until ${d.expiry} (${n}d) \u2014 check the date is not a typo`})
  if(d.status!=='approved')out.push({id:d.id+'-draft',kind:'Not approved',severity:'medium',detail:`${d.title} is ${d.status} \u2014 not evidence until approved`})
  else{const b=approvalBlockers(d,now).filter(x=>!x.startsWith('an in-date expiry'));if(b.length)out.push({id:d.id+'-gate',kind:'Approved but incomplete',severity:'high',detail:`${d.title} is marked approved but is missing ${b.join(', ')}`})}
  if(!d.owner.trim())out.push({id:d.id+'-owner',kind:'No owner',severity:'high',detail:`${d.title} has no owner`})
  if(!d.approver.trim())out.push({id:d.id+'-appr',kind:'No approver',severity:'medium',detail:`${d.title} has no approver named`})
  if(!d.evidence.trim())out.push({id:d.id+'-ev',kind:'No evidence link',severity:'medium',detail:`${d.title} has no evidence/document link`})
  else{const ev=validateEvidence(d.evidence)
   if(!ev.ok)out.push({id:d.id+'-evbad',kind:'Evidence link invalid',severity:'medium',detail:`${d.title} needs ${ev.reason}`})
   else if(ev.warning)out.push({id:d.id+'-evwarn',kind:'Evidence link warning',severity:'low',detail:`${d.title}: ${ev.warning}`})}}
 for(const s of systemSummaries(docs,now)){
  if(s.conflict)out.push({id:s.system+'-riskconflict',kind:'Conflicting risk classification',severity:'high',
   detail:`${s.system}: documents disagree on the risk class \u2014 requirements are unknown until this is resolved, not assumed`})
  else if(s.risk==='unacceptable')out.push({id:s.system+'-unacceptable',kind:'Unacceptable risk \u2014 prohibited',severity:'high',
   detail:`${s.system} is classified unacceptable/prohibited \u2014 no document set makes a prohibited practice compliant; stop and get legal advice`})
  else if(s.risk==='unknown')out.push({id:s.system+'-riskunknown',kind:'Risk classification unknown',severity:'medium',
   detail:`${s.system} has no risk classification \u2014 its required documents are unknown (not zero, not the full high-risk set) until classified`})
  else for(const t of s.missing)
   out.push({id:s.system+'-'+t,kind:'Missing required document',severity:'high',
    detail:`${s.system} (${RISK_LABELS[s.risk]}): no approved, in-date ${t}`})}
 return out.sort((a,b)=>({high:0,medium:1,low:2}[a.severity]-{high:0,medium:1,low:2}[b.severity]))}
/** Distinct AI systems, case/space-insensitive ("Copilot" = " copilot "). */
export function systemNames(docs:Doc[]):string[]{
 const seen=new Map<string,string>()
 for(const d of docs){const v=d.system.trim();if(v&&!seen.has(normKey(v)))seen.set(normKey(v),v)}
 return[...seen.values()]}
export type Coverage={systems:number;assessedSystems:number;unknownSystems:number;
 unacceptableSystems:number;have:number;total:number;pct:number|null}
/**
 * Coverage over current, non-SAMPLE documents, per applicable (risk-driven)
 * requirements. No assessed systems = pct null ("not assessed") \u2014 absence
 * is never 0% failure and never 100% pass.
 */
export function coverage(docs:Doc[],now=new Date()):Coverage{
 const sums=systemSummaries(docs,now)
 const assessed=sums.filter(s=>s.total!==null)
 const have=assessed.reduce((n,s)=>n+s.have,0)
 const total=assessed.reduce((n,s)=>n+(s.total??0),0)
 return{systems:sums.length,assessedSystems:assessed.length,
  unknownSystems:sums.filter(s=>s.risk==='unknown').length,
  unacceptableSystems:sums.filter(s=>s.risk==='unacceptable').length,
  have,total,pct:total?Math.round(have/total*100):null}}
const unSample=(docs:Doc[])=>docs.filter(isSample).map(d=>({...d,sample:false,
 title:d.title.replace(/^sample\b\s*[\u2014-]?\s*/i,''),id:d.id.replace(/^sample-/,'preview-'),
 supersedesId:d.supersedesId?.replace(/^sample-/,'preview-')}))
/** SAMPLE-only preview, always labelled by the caller \u2014 never mixed into real totals. */
export const sampleCoverage=(docs:Doc[],now=new Date()):Coverage=>coverage(unSample(docs),now)
export const sampleFindings=(docs:Doc[],now=new Date()):Finding[]=>findings(unSample(docs),now)
/** First real data auto-clears SAMPLE so example data never mixes into totals/exports. */
export function mergeReal(existing:Doc[],incoming:Doc[]):{docs:Doc[];clearedSample:number}{
 const real=incoming.filter(d=>!isSample(d))
 if(!real.length)return{docs:existing,clearedSample:0}
 const kept=existing.filter(d=>!isSample(d))
 return{docs:[...real,...kept],clearedSample:existing.length-kept.length}}

export type DocFilter={q?:string;system?:string;status?:string;type?:string;framework?:string;sort?:string}
export function filterDocs(docs:Doc[],f:DocFilter,now=new Date()):Doc[]{
 const q=(f.q||'').trim().toLowerCase()
 const out=docs.filter(d=>
  (!q||[d.title,d.type,d.system,d.owner,d.approver,d.framework,d.control,d.status,d.version||'',d.riskClass||'',d.notes||'',d.source||''].join(' ').toLowerCase().includes(q))&&
  (!f.system||d.system===f.system)&&(!f.type||d.type===f.type)&&(!f.framework||d.framework===f.framework)&&
  (!f.status||(f.status==='expired'?isValidDate(d.expiry)&&daysTo(d.expiry,now)<0:
    f.status==='expiring'?isValidDate(d.expiry)&&daysTo(d.expiry,now)>=0&&daysTo(d.expiry,now)<=30:
    f.status==='invalid-date'?!isValidDate(d.expiry):
    f.status==='superseded'?supersededIds(docs).has(d.id):
    f.status==='current'?!supersededIds(docs).has(d.id):d.status===f.status)))
 const byExpiry=(a:Doc,b:Doc)=>{const x=daysTo(a.expiry,now),y=daysTo(b.expiry,now)
  return (Number.isNaN(x)?Infinity:x)-(Number.isNaN(y)?Infinity:y)}
 return [...out].sort(f.sort==='title'?(a,b)=>a.title.localeCompare(b.title):
  f.sort==='system'?(a,b)=>a.system.localeCompare(b.system)||a.title.localeCompare(b.title):byExpiry)}

export const guard=(s:string)=>/^\s*[=+\-@|\t\r]/.test(s)?"'"+s:s
const csvCell=(v:string)=>{const s=guard(String(v??''));return/[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}
/** Delimiter from the header line: comma, semicolon (EU Excel) or tab. */
export function detectDelimiter(text:string):string{
 const first=(text.replace(/^\uFEFF/,'').split(/\r?\n/)[0]||'')
 let best=',',bestN=-1
 for(const d of [',',';','\t']){let n=0,q=false
  for(const c of first){if(c==='"')q=!q;else if(c===d&&!q)n++}
  if(n>bestN){bestN=n;best=d}}
 return best}
/** RFC-4180-style rows: quoted delimiters, "" escapes, newlines inside quotes, BOM, CRLF. */
export function parseCsvRows(text:string,delimiter?:string):string[][]{
 const delim=delimiter||detectDelimiter(text)
 const src=text.replace(/^\uFEFF/,'');const rows:string[][]=[];let row:string[]=[],cell='',quoted=false
 for(let i=0;i<src.length;i++){const c=src[i]
  if(quoted){if(c==='"'){if(src[i+1]==='"'){cell+='"';i++}else quoted=false}else cell+=c}
  else if(c==='"'&&cell==='')quoted=true
  else if(c===delim){row.push(cell);cell=''}
  else if(c==='\n'||c==='\r'){if(c==='\r'&&src[i+1]==='\n')i++;row.push(cell);cell='';rows.push(row);row=[]}
  else cell+=c}
 if(cell!==''||row.length){row.push(cell);rows.push(row)}
 return rows.filter(r=>r.some(c=>c.trim()!==''))}
export const docKey=(d:Pick<Doc,'title'|'type'|'system'|'version'>)=>
 [d.title,canonicalType(d.type),d.system,d.version||''].map(s=>String(s).trim().toLowerCase().replace(/\s+/g,' ')).join('|')
export type ImportReport={docs:Doc[];duplicates:number;invalidExpiry:number;downgraded:number;skipped:number;unsafeLinks:number;brokenChains:number;clearedSample:number}
const clean=(v:unknown)=>typeof v==='string'?v.trim():v==null?'':String(v).trim()
/** Normalize one raw record; approved-but-incomplete rows are downgraded to draft, never trusted. */
export type NormalizeOpts={preserveStatus?:boolean;preserveExpiry?:boolean}
const APPROVED_WORDS=new Set(['approved','signed off','signed-off','authorised','authorized','approval granted'])
const UNSAFE_SCHEME=/^\s*(javascript|data|vbscript|file|blob)\s*:/i
/** Unsafe evidence schemes are stripped on the way in, never stored/rendered/exported. */
export const stripUnsafeLink=(s:string)=>UNSAFE_SCHEME.test(s||'')?'':(s||'').trim()
export function normalizeDoc(raw:Partial<Doc>,now=new Date(),fallbackId='',opts:NormalizeOpts={}): {doc:Doc;invalidExpiry:boolean;downgraded:boolean;unsafeLink:boolean}|null{
 const title=clean(raw.title);if(!title)return null
 const rawExpiry=clean(raw.expiry)
 const converted=opts.preserveExpiry?rawExpiry:normalizeExpiryInput(rawExpiry)
 const invalidExpiry=rawExpiry!==''&&!isValidDate(converted)
 const doc:Doc={id:clean(raw.id)||fallbackId||'doc-'+Math.random().toString(36).slice(2,10),
  title,type:canonicalType(clean(raw.type)),
  system:clean(raw.system),owner:clean(raw.owner),approver:clean(raw.approver),
  status:APPROVED_WORDS.has(normKey(clean(raw.status)))?'approved':'draft',
  framework:canonicalFramework(clean(raw.framework)),control:canonicalControl(canonicalFramework(clean(raw.framework)),clean(raw.control)),
  evidence:stripUnsafeLink(clean(raw.evidence)),expiry:invalidExpiry&&!opts.preserveExpiry?'':converted,
  version:clean(raw.version),supersedesId:clean(raw.supersedesId)||undefined,
  riskClass:canonicalRiskClass(raw.riskClass),
  source:clean(raw.source)||undefined,checkedAt:clean(raw.checkedAt)||undefined,
  notes:clean(raw.notes)||undefined,sample:raw.sample===true||undefined}
 const unsafeLink=clean(raw.evidence)!==''&&doc.evidence===''
 let downgraded=false
 // Imports/restores: approved-but-incomplete is downgraded, never trusted.
 // Loading your own saved register (preserveStatus) must NOT rewrite
 // history: an approved doc that expired while the app was closed stays
 // "approved & expired" so the gap list tells the truth.
 if(!opts.preserveStatus&&doc.status==='approved'&&!canApprove(doc,now)){doc.status='draft';downgraded=true}
 return{doc,invalidExpiry,downgraded,unsafeLink}}
/** Drop self/cyclic/dangling supersedes links; returns how many were broken. */
export function sanitizeChains(docs:Doc[],context:Doc[]=[]):number{
 let broken=0;const all=[...context,...docs]
 for(const d of docs)if(d.supersedesId&&supersedesError(all,d.id,d.supersedesId)){
  d.supersedesId=undefined;broken++}
 return broken}
export function importCsv(text:string,existing:Doc[]=[],now=new Date()):ImportReport{
 const rows=parseCsvRows(text);const rep:ImportReport={docs:[],duplicates:0,invalidExpiry:0,downgraded:0,skipped:0,unsafeLinks:0,brokenChains:0,clearedSample:0}
 if(rows.length<2)return rep
 const h=rows[0].map(s=>s.trim().toLowerCase().replace(/[^a-z0-9]+/g,''))
 const ix=(...n:string[])=>h.findIndex(x=>n.includes(x))
 const col={title:ix('title','document','name','documenttitle','documentname','policyname'),
  type:ix('type','documenttype','doctype','category'),
  system:ix('system','aisystem','model','systemname','aisystemname','application'),
  owner:ix('owner','ownername','documentowner','responsible'),
  approver:ix('approver','approvername','approvedby','signedoffby'),
  status:ix('status','approvalstatus','state'),framework:ix('framework','frameworkname','standard'),
  control:ix('control','clause','controlclause','requirement','article'),
  evidence:ix('evidence','link','url','evidenceurl','evidencelink','documentlink','documenturl'),
  expiry:ix('expiry','expires','reviewdate','review','expirydate','expireson','validuntil','nextreview','reviewby'),
  id:ix('id','docid','documentid'),version:ix('version','docversion','documentversion'),
  supersedesId:ix('supersedesid','supersedes','replacesid','replaces'),
  riskClass:ix('riskclass','risk','riskclassification','classification'),
  source:ix('source','provenance'),checkedAt:ix('checkedat','checked','lastchecked'),
  notes:ix('notes','note')}
 if(col.title<0){rep.skipped=rows.length-1;return rep}
 const seen=new Set(existing.map(docKey))
 rows.slice(1).forEach((c,i)=>{
  const get=(k:keyof typeof col)=>col[k]>=0?(c[col[k]]??'').trim():''
  const n=normalizeDoc({id:get('id'),title:get('title'),type:get('type'),system:get('system'),owner:get('owner'),
   approver:get('approver'),status:get('status'),framework:get('framework'),control:get('control'),
   evidence:get('evidence'),expiry:get('expiry'),version:get('version'),
   supersedesId:get('supersedesId'),riskClass:get('riskClass') as RiskClass,
   source:get('source'),checkedAt:get('checkedAt'),notes:get('notes')},now,`import-${Date.now()}-${i}`)
  if(!n){rep.skipped++;return}
  if(n.invalidExpiry)rep.invalidExpiry++
  if(n.unsafeLink)rep.unsafeLinks++
  const key=docKey(n.doc)
  if(seen.has(key)){rep.duplicates++;return}
  seen.add(key);if(n.downgraded)rep.downgraded++;rep.docs.push(n.doc)})
 rep.brokenChains=sanitizeChains(rep.docs,existing.filter(d=>!isSample(d)))
 return rep}
export const parseCsv=(text:string,now=new Date()):Doc[]=>importCsv(text,[],now).docs
/** Sanitize a JSON backup the same way as CSV: dedupe + approval gate + date check. */
export function normalizeDocs(raw:unknown,now=new Date(),opts:NormalizeOpts={}):ImportReport{
 const rep:ImportReport={docs:[],duplicates:0,invalidExpiry:0,downgraded:0,skipped:0,unsafeLinks:0,brokenChains:0,clearedSample:0}
 const list=Array.isArray(raw)?raw:
  (raw&&typeof raw==='object'&&Array.isArray((raw as {docs?:unknown}).docs)
   ?(raw as {docs:unknown[]}).docs:null)
 if(!list)return rep
 const seen=new Set<string>()
 list.forEach((r,i)=>{const n=normalizeDoc((r??{})as Partial<Doc>,now,`import-${Date.now()}-${i}`,opts)
  if(!n){rep.skipped++;return}
  if(n.invalidExpiry)rep.invalidExpiry++
  if(n.unsafeLink)rep.unsafeLinks++
  const key=docKey(n.doc);if(seen.has(key)){rep.duplicates++;return}
  seen.add(key);if(n.downgraded)rep.downgraded++;rep.docs.push(n.doc)})
 if(rep.docs.some(d=>!isSample(d))){
  const before=rep.docs.length
  rep.docs=rep.docs.filter(d=>!isSample(d));rep.clearedSample=before-rep.docs.length}
 rep.brokenChains=sanitizeChains(rep.docs)
 return rep}
/** Edit-in-place: patch one document, keeping id/chain position. Approved edited into incompleteness returns to draft. */
export function updateDoc(docs:Doc[],id:string,patch:Partial<Doc>,now=new Date()):
 {docs:Doc[];error?:string;downgraded?:boolean}{
 const cur=docs.find(d=>d.id===id);if(!cur)return{docs,error:'document not found'}
 const next:Doc={...cur,...patch,id:cur.id,
  title:(patch.title??cur.title).trim(),type:canonicalType(patch.type??cur.type),
  system:(patch.system??cur.system).trim(),
  evidence:stripUnsafeLink(patch.evidence??cur.evidence),
  riskClass:canonicalRiskClass(patch.riskClass??cur.riskClass),
  supersedesId:(patch.supersedesId??cur.supersedesId)||undefined}
 if(!next.title)return{docs,error:'a title is required'}
 if(next.expiry&&!isValidDate(next.expiry))return{docs,error:'expiry must be a real date (YYYY-MM-DD)'}
 const chainErr=supersedesError(docs,id,next.supersedesId||'')
 if(chainErr)return{docs,error:chainErr}
 if(docs.some(d=>d.id!==id&&docKey(d)===docKey(next)))
  return{docs,error:'another document already has that title, type, system and version'}
 let downgraded=false
 if(next.status==='approved'&&!canApprove(next,now)){next.status='draft';downgraded=true}
 return{docs:docs.map(d=>d.id===id?next:d),downgraded}}
/** JSON backup: real documents only, labelled app/version/time. Restores via normalizeDocs. */
export function makeBackup(docs:Doc[],now=new Date()):string{
 const real=docs.filter(d=>!isSample(d))
 return JSON.stringify({app:'docwarden',version:'0.3.0',exportedAt:now.toISOString(),
  containsSample:false,sampleExcluded:docs.length-real.length,docs:real},null,2)}
/** CSV export: SAMPLE rows excluded, unsafe evidence schemes stripped, formulas guarded. */
export function docsCsv(docs:Doc[]):string{
 const real=docs.filter(d=>!isSample(d))
 return['id,title,type,system,owner,approver,status,framework,control,evidence,expiry,version,supersedesId,riskClass,source,checkedAt,notes',
  ...real.map(d=>[d.id,d.title,d.type,d.system,d.owner,d.approver,d.status,d.framework,d.control,
   stripUnsafeLink(d.evidence),d.expiry,d.version||'',d.supersedesId||'',d.riskClass||'unknown',
   d.source||'',d.checkedAt||'',d.notes||''].map(csvCell).join(','))].join('\n')}

const rel=(now:Date,offset:number)=>{const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset)
 return`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
/**
 * SAMPLE register, regenerated relative to `now` on every load/restore so it
 * always shows the same realistic mix — expired, expiring soon, healthy,
 * draft, missing evidence/approver — instead of rotting into all-expired.
 * 13 documents across 3 AI systems (limited-risk copilot, two high-risk
 * systems, one superseded model-card version); every title is labelled SAMPLE.
 */
export function sampleDocs(now=new Date()):Doc[]{
 const ev=(slug:string)=>`https://example.com/sample/${slug}`
 const rows:[string,string,string,string,string,string,string,string,string,number][]=[
 // title, type, system, owner, approver, status, framework, control, evidence, expiry offset days
 ['SAMPLE — Support Copilot Model Card v2.3','Model Card','Support Copilot','ML Lead','CTO','approved','EU AI Act','Art. 11 — Technical documentation',ev('support-model-card'),180],
 ['SAMPLE — Support Copilot DPIA (chat transcripts)','DPIA','Support Copilot','Data Protection Officer','','draft','GDPR','Art. 35 — Data protection impact assessment (DPIA)','',21],
 ['SAMPLE — Support Copilot Risk Assessment','Risk Assessment','Support Copilot','Trust & Safety Lead','General Counsel','approved','NIST AI RMF','MAP 1–5 — Context, categorisation & impacts',ev('support-risk'),92],
 ['SAMPLE — Support Copilot Transparency Notice','Transparency Notice','Support Copilot','Product Manager','Head of Product','approved','EU AI Act','Art. 50 — Transparency to users (AI disclosure)',ev('support-transparency'),14],
 ['SAMPLE — Support Copilot Human Oversight Plan','Human Oversight Plan','Support Copilot','Support Operations Manager','VP Customer Experience','approved','EU AI Act','Art. 14 — Human oversight',ev('support-oversight'),-9],
 ['SAMPLE — Hiring Screener Model Card','Model Card','Hiring Screener','People Analytics Lead','Chief People Officer','approved','ISO 42001','A.6 — AI system life cycle',ev('hiring-model-card'),240],
 ['SAMPLE — Hiring Screener DPIA (candidate data)','DPIA','Hiring Screener','Data Protection Officer','General Counsel','approved','GDPR','Art. 35 — Data protection impact assessment (DPIA)',ev('hiring-dpia'),46],
 ['SAMPLE — Hiring Screener Bias Risk Assessment','Risk Assessment','Hiring Screener','HR Lead','Legal','draft','EU AI Act','Art. 6 — Risk classification (high-risk determination)',ev('hiring-risk'),-34],
 ['SAMPLE — Hiring Screener Candidate Transparency Notice','Transparency Notice','Hiring Screener','Talent Acquisition Manager','','draft','EU AI Act','Art. 50 — Transparency to users (AI disclosure)','',75],
 ['SAMPLE — Claims Triage Model Card','Model Card','Claims Triage Assistant','ML Lead','','draft','NIST AI RMF','MEASURE 1–4 — Methods, evaluation & tracking',ev('claims-model-card'),63],
 ['SAMPLE — Claims Triage DPIA (medical attachments)','DPIA','Claims Triage Assistant','Privacy Counsel','Chief Compliance Officer','approved','GDPR','Art. 35 — Data protection impact assessment (DPIA)',ev('claims-dpia'),310],
 ['SAMPLE — Claims Triage Risk Assessment','Risk Assessment','Claims Triage Assistant','Claims Director','Chief Risk Officer','approved','NIST AI RMF','MANAGE 1–4 — Prioritised response, monitoring & incidents',ev('claims-risk'),18],
 ['SAMPLE — Support Copilot Model Card v2.2 (superseded)','Model Card','Support Copilot','ML Lead','CTO','approved','EU AI Act','Art. 11 — Technical documentation',ev('support-model-card-v22'),-60],
 ]
 const risk:Record<string,RiskClass>={'Support Copilot':'limited','Hiring Screener':'high','Claims Triage Assistant':'high'}
 return rows.map((r,i)=>({id:`sample-${i+1}`,title:r[0],type:r[1],system:r[2],owner:r[3],approver:r[4],
  status:r[5],framework:r[6],control:r[7],evidence:r[8],expiry:rel(now,r[9]),sample:true,
  riskClass:risk[r[2]]||'unknown',version:i===0?'2.3':i===12?'2.2':'1.0',
  supersedesId:i===0?'sample-13':undefined}))}
/** Back-compat snapshot; prefer sampleDocs() so dates stay relative. */
export const sample:Doc[]=sampleDocs()

/**
 * EU AI Act application timeline. Dates are the phased application dates of
 * Regulation (EU) 2024/1689 as amended by the Digital Omnibus on AI
 * (Regulation (EU) 2026/1744), which deferred the high-risk duties.
 * Verify against the official source (EUR-Lex consolidated text) before
 * relying on any date — this panel is a planning aid, not legal advice.
 */
export type Milestone={date:string;label:string;detail:string}
export const EU_AI_ACT_TIMELINE:Milestone[]=[
 {date:'2024-08-01',label:'AI Act enters into force',
  detail:'Regulation (EU) 2024/1689 enters into force; phased application begins.'},
 {date:'2025-02-02',label:'Prohibited practices & AI literacy apply',
  detail:'Art. 5 bans on unacceptable-risk practices and the Art. 4 AI-literacy duty apply.'},
 {date:'2025-08-02',label:'General-purpose AI (GPAI) model duties apply',
  detail:'Chapter V GPAI obligations (documentation, transparency, copyright policy; extra duties for systemic-risk models).'},
 {date:'2026-08-02',label:'General application & Art. 50 transparency',
  detail:'The Regulation generally applies, including Art. 50 transparency duties (disclose AI interaction, mark synthetic content).'},
 {date:'2027-12-02',label:'Annex III high-risk duties apply',
  detail:'High-risk obligations for Annex III systems (e.g. recruitment, creditworthiness, education), deferred by the Digital Omnibus (Regulation (EU) 2026/1744).'},
 {date:'2028-08-02',label:'Annex I high-risk duties apply',
  detail:'High-risk obligations for AI that is a safety component of, or itself, a regulated product (Annex I), also deferred by the Digital Omnibus.'}]
export type MilestoneStatus=Milestone&{days:number;state:'past'|'today'|'upcoming'}
export function timelineStatus(now=new Date()):MilestoneStatus[]{
 return EU_AI_ACT_TIMELINE.map(m=>{const days=daysTo(m.date,now)
  return{...m,days,state:days<0?'past':days===0?'today':'upcoming'}})}

/**
 * Hugging Face model-card pull (public API, no key). The model id is
 * validated segment-by-segment and URL-encoded, so schemes, ".." traversal
 * and query/fragment injection can never reach the request URL.
 * A failed/unknown lookup returns unknown — a model card is never fabricated.
 */
export function validateHfModelId(raw:string):{ok:true;id:string}|{ok:false;error:string}{
 const id=(raw||'').trim()
 if(!id)return{ok:false,error:'enter a Hugging Face model id, e.g. openai-community/gpt2'}
 if(/^[a-z][a-z0-9+.-]*:/i.test(id)||id.includes('\\')||/\s/.test(id)||id.includes('?')||id.includes('#'))
  return{ok:false,error:'that looks like a URL — enter just the model id (owner/name)'}
 const parts=id.split('/')
 if(parts.length>2||parts.some(part=>!part))
  return{ok:false,error:'model id must be "name" or "owner/name"'}
 for(const part of parts){
  if(part==='.'||part==='..'||part.includes('..'))
   return{ok:false,error:'model id segments cannot contain ".."'}
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part))
   return{ok:false,error:`invalid characters in model id segment "${part}"`}}
 return{ok:true,id}}
export const hfApiUrl=(id:string)=>
 'https://huggingface.co/api/models/'+id.split('/').map(encodeURIComponent).join('/')
export type HfMeta={id:string;author:string;pipelineTag:string;licence:string;
 tags:string[];lastModified:string;gated:string;source:string;checkedAt:string}
export function parseHfModel(json:unknown,checkedAt:string):HfMeta|null{
 if(!json||typeof json!=='object')return null
 const j=json as Record<string,unknown>
 const id=typeof j.id==='string'?j.id:typeof j.modelId==='string'?j.modelId:''
 if(!id)return null
 const card=(j.cardData&&typeof j.cardData==='object')?j.cardData as Record<string,unknown>:{}
 const tags=Array.isArray(j.tags)?j.tags.filter((t):t is string=>typeof t==='string'):[]
 const licenceTag=tags.find(t=>t.startsWith('license:'))
 const licence=typeof card.license==='string'&&card.license?card.license:
  licenceTag?licenceTag.slice('license:'.length):'unknown (not stated on the model card)'
 const str=(v:unknown)=>typeof v==='string'&&v?v:'unknown'
 return{id,author:str(j.author),pipelineTag:str(j.pipeline_tag),licence,
  tags:tags.filter(t=>!t.startsWith('license:')).slice(0,20),
  lastModified:str(j.lastModified),
  gated:j.gated===true?'gated':j.private===true?'private':'public',
  source:hfApiUrl(id),checkedAt}}
/** Draft register entry from a pulled model card — provenance attached, approval still gated. */
export function hfDoc(meta:HfMeta,system=''):Doc{
 return{id:'hf-'+meta.id.replace(/[^A-Za-z0-9]+/g,'-').toLowerCase()+'-'+Date.now().toString(36),
  title:`Model card (Hugging Face) — ${meta.id}`,type:'Model Card',
  system:system.trim()||meta.id,owner:'',approver:'',status:'draft',
  framework:'EU AI Act',control:'Art. 11 — Technical documentation',
  evidence:'https://huggingface.co/'+meta.id.split('/').map(encodeURIComponent).join('/'),
  expiry:'',version:'',riskClass:'unknown',source:meta.source,checkedAt:meta.checkedAt,
  notes:`Licence: ${meta.licence} · Task: ${meta.pipelineTag} · Author: ${meta.author} · `+
   `Access: ${meta.gated} · Last modified: ${meta.lastModified}`+
   (meta.tags.length?` · Tags: ${meta.tags.join(', ')}`:'')}}
export type HfResult={ok:true;meta:HfMeta;doc:Doc}|{ok:false;unknown:true;error:string}
export async function fetchHfModel(rawId:string,system='',
 fetchFn:typeof fetch=fetch,now=new Date()):Promise<HfResult>{
 const v=validateHfModelId(rawId)
 if(!v.ok)return{ok:false,unknown:true,error:v.error}
 const checkedAt=now.toISOString()
 let res:Response
 try{res=await fetchFn(hfApiUrl(v.id),{headers:{Accept:'application/json'}})}
 catch{return{ok:false,unknown:true,
  error:`could not reach Hugging Face — "${v.id}" is unknown, not registered`}}
 if(res.status===404)return{ok:false,unknown:true,
  error:`Hugging Face has no public model "${v.id}" (404) — unknown, nothing registered`}
 if(!res.ok)return{ok:false,unknown:true,
  error:`Hugging Face lookup failed (HTTP ${res.status}) — "${v.id}" is unknown, nothing registered`}
 let json:unknown
 try{json=await res.json()}catch{return{ok:false,unknown:true,
  error:'Hugging Face returned unreadable data — unknown, nothing registered'}}
 const meta=parseHfModel(json,checkedAt)
 if(!meta)return{ok:false,unknown:true,
  error:'Hugging Face response had no model id — unknown, nothing registered'}
 return{ok:true,meta,doc:hfDoc(meta,system)}}
