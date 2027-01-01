// CredCensus core: credential metadata census + findings. Secret VALUES are refused, never stored.
export type Cred={id:string;name:string;type:string;owner:string;system:string;env:string;scope:string;created:string;expiry:string;lastUsed:string;shared:boolean;status:'active'|'revoked';sample?:boolean;source?:string;importedAt?:string}
export type Finding={credId:string;name:string;rule:string;severity:'high'|'medium'|'low';reason:string}
export const TYPES=['api-key','token','password','cert','ssh-key','service-account']
export const ENVS=['prod','staging','dev','unknown']
export const VERSION='0.2.0'
const uid=()=>Math.random().toString(36).slice(2,10)
export const norm=(s:string)=>(s||'').trim().toLowerCase()

// --- Secret-value refusal -------------------------------------------------
// Two layers, applied to EVERY field (name/scope/owner/…), form, import and API:
//  1. Field NAMES that hold a secret by definition (password, api_key, …) with a
//     non-empty value are refused outright. Metadata lookalikes are NOT refused:
//     password_enabled / password_last_used (AWS IAM report), private_key_id
//     (an identifier, truncated on import) — exact-name match only.
//  2. Values shaped like a secret wherever they appear: known prefixes
//     (sk_live_/sk-/ghp_/AKIA…), hex tokens ≥32 chars, long -/_ segmented
//     tokens, long mixed-case alphanumeric/base64 tokens, JWT/Bearer/PEM.
const SECRET_PATTERNS:[RegExp,string][]=[
 [/-----BEGIN [A-Z ]*PRIVATE KEY-----/,'private key block'],
 [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/,'sk_live_/sk_test_ secret key'],
 [/\bwhsec_[A-Za-z0-9]{8,}/,'webhook signing secret'],
 [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/,'sk- API key'],
 [/\bgh[pousr]_[A-Za-z0-9]{20,}/,'GitHub token'],
 [/\bgithub_pat_[A-Za-z0-9_]{20,}/,'GitHub fine-grained token'],
 [/\bglpat-[A-Za-z0-9_-]{16,}/,'GitLab token'],
 [/\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/,'AWS access key id'],
 [/\bBearer\s+[A-Za-z0-9._-]{16,}/i,'Bearer token'],
 [/\bxox[baprs]-[A-Za-z0-9-]{10,}/,'Slack token'],
 [/\bAIza[0-9A-Za-z_-]{20,}/,'Google API key'],
 [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,'JWT'],
 [/\b(?:password|passwd|api[_-]?key|access[_-]?token|client[_-]?secret|secret[_-]?key)\s*=\s*\S{6,}/i,'secret assignment (name=value)'],
 [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{4,}@/i,'URL with embedded password'],
]
const SECRET_FIELD_NAMES=new Set(['value','secret','secret_value','password','passwd','pwd','password_value',
 'api_key','apikey','api_secret','access_token','refresh_token','id_token','auth_token','session_token','token','token_value',
 'private_key','privatekey','secret_key','client_secret','credential_value','key_value','signing_key','encryption_key',
 'access_key','secret_access_key','aws_secret_access_key','shared_secret'])
const PLACEHOLDER=/^(n\/a|na|none|null|-|false|no|not_supported|no_information)$/i
export function looksLikeSecret(value:string):string|null{
 const v=(value||'').trim(); if(!v)return null
 for(const [re,label] of SECRET_PATTERNS) if(re.test(v)) return label
 for(const rawTok of v.split(/[\s,;]+/)){
  const tok=rawTok.replace(/^["'([{<]+|["')\]}>]+$/g,'')
  if(!tok)continue
  if(/^[0-9a-fA-F]{32,}$/.test(tok))return 'hex token (≥32 chars)'
  if(tok.length>=32&&/^[A-Za-z0-9_-]+$/.test(tok)&&/[-_]/.test(tok)){
   const segs=tok.split(/[-_]+/)
   if(Math.max(...segs.map(s=>s.length))>=16&&(/[0-9]/.test(tok)||/[A-Z]/.test(tok)))
    return 'long token with -/_ segments'
   if(segs.filter(s=>s.length>=12).length>=2&&/[0-9]/.test(tok)&&/[a-zA-Z]/.test(tok))
    return 'long token with -/_ segments'
  }
  if(tok.length>=32&&/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){2,}$/.test(tok)&&tok.split('.').some(s=>s.length>=16))
   return 'long dotted token'
  if(tok.length>=32&&/^[A-Za-z0-9+/=_-]+$/.test(tok)&&/[a-z]/.test(tok)&&/[A-Z]/.test(tok)&&/[0-9]/.test(tok))
   return 'long high-entropy token'
 }
 return null
}
export function secretInFields(fields:Record<string,unknown>):string|null{
 const walk=(obj:unknown,path:string):string|null=>{
  if(obj==null)return null
  if(Array.isArray(obj)){for(const x of obj){const h=walk(x,path);if(h)return h}return null}
  if(typeof obj==='object'){
   for(const [k,v] of Object.entries(obj as Record<string,unknown>)){
    const key=norm(k).replace(/[\s-]+/g,'_')
    // private_key_id is an identifier (truncated on GCP import, never stored as-is)
    if(key==='private_key_id')continue
    if(SECRET_FIELD_NAMES.has(key)){
     const s=typeof v==='string'?v.trim():(v==null?'':String(v))
     if(s&&!PLACEHOLDER.test(s))return `field "${k}" holds a secret value`
     continue
    }
    const h=walk(v,k);if(h)return h
   }
   return null
  }
  if(typeof obj==='string'){const hit=looksLikeSecret(obj);if(hit)return `${hit} in field "${path}"`}
  return null
 }
 return walk(fields,'')
}
const safe=(s:string)=>looksLikeSecret(s||'')?'[redacted: secret-shaped value]':(s||'')

// --- Normalisation --------------------------------------------------------
const ALIASES:Record<string,string[]>={name:['name','credential','credential_name','id','credential_id','key_name','title'],
 type:['type','credential_type','kind'],owner:['owner','owned_by','team','assignee'],
 system:['system','service','system_service','provider','platform','app','application'],
 env:['environment','env'],scope:['scope','permissions','permission','access','role'],
 created:['created','created_date','created_at','issued','issued_date'],
 expiry:['expiry','expires','expiry_date','expiration','expires_at','valid_until'],
 lastUsed:['last_used','last_used_date','last_seen','last_active','lastused'],
 shared:['shared','is_shared'],status:['status','state'],
 sample:['sample','is_sample','data_source'],source:['source','import_source'],importedAt:['imported_at','importedat']}
function pick(raw:Record<string,unknown>,field:string):string{
 const keys=Object.keys(raw)
 for(const a of ALIASES[field]){const k=keys.find(x=>norm(x).replace(/[\s-]+/g,'_')===a);if(k!=null&&String(raw[k]??'').trim())return String(raw[k]).trim()}
 return ''
}
// Impossible ISO dates (2026-02-31) are REJECTED, never rolled over to March.
// Non-date placeholders (N/A, no_information, blank) mean "unknown" -> ''.
export function parseDateField(s:string):{date:string;impossible?:boolean}{
 const m=(s||'').trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
 if(!m)return{date:''}
 const [y,mo,d]=[+m[1],+m[2],+m[3]]
 const dt=new Date(Date.UTC(y,mo-1,d))
 if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)return{date:'',impossible:true}
 return{date:m[0]}
}
const dateOrEmpty=(s:string)=>parseDateField(s).date
export function normalizeType(s:string){const t=norm(s).replace(/[\s_]+/g,'-')
 if(['api-key','apikey','api'].includes(t))return'api-key'
 if(['certificate','cert','tls-cert','x509'].includes(t))return'cert'
 if(['ssh','ssh-key','keypair'].includes(t))return'ssh-key'
 if(['service-account','sa','serviceaccount'].includes(t))return'service-account'
 if(['passwd','pwd'].includes(t))return'password'
 return t||'other'}
export function normalizeEnv(s:string){const e=norm(s)
 if(['prod','production','live'].includes(e))return'prod'
 if(['staging','stage','preprod','pre-prod','uat'].includes(e))return'staging'
 if(['dev','development','test','sandbox'].includes(e))return'dev'
 return e||'unknown'}
export function validateCred(raw:Record<string,unknown>):{cred?:Cred;error?:string;secret?:boolean}{
 const secret=secretInFields(raw)
 if(secret)return{error:`Secret value refused (${secret}) — CredCensus stores metadata only, never the secret itself.`,secret:true}
 const name=pick(raw,'name'); if(!name)return{error:'Missing credential name/id.'}
 for(const f of ['created','expiry','lastUsed'] as const){
  const v=pick(raw,f)
  if(v&&parseDateField(v).impossible)return{error:`Impossible date "${v}" in ${f} — rejected, not rolled over. Fix the date and re-import.`}
 }
 const statusRaw=norm(pick(raw,'status'))
 const sampleRaw=norm(pick(raw,'sample'))
 return{cred:{id:uid(),name,type:normalizeType(pick(raw,'type')),owner:pick(raw,'owner'),system:pick(raw,'system')||'unknown',
  env:normalizeEnv(pick(raw,'env')),scope:pick(raw,'scope'),created:dateOrEmpty(pick(raw,'created')),
  expiry:dateOrEmpty(pick(raw,'expiry')),lastUsed:dateOrEmpty(pick(raw,'lastUsed')),
  shared:/^(yes|true|1|y|shared)$/i.test(pick(raw,'shared')),
  status:/revoked|disabled|deleted|inactive/.test(statusRaw)?'revoked':'active',
  sample:/^(yes|true|1|sample)$/.test(sampleRaw)||undefined,
  source:pick(raw,'source')||undefined,importedAt:dateOrEmpty(pick(raw,'importedAt'))||undefined}}
}

// --- Provider metadata imports (metadata only) -----------------------------
function isIAMReport(rows:Record<string,string>[]):boolean{
 if(!rows.length)return false
 const keys=Object.keys(rows[0]).map(k=>norm(k).replace(/[\s-]+/g,'_'))
 return keys.includes('access_key_1_active')||(keys.includes('password_enabled')&&keys.includes('user_creation_time'))
}
const truthy=(s:string)=>/^(true|yes|1)$/i.test((s||'').trim())
function iamReportToRaw(rows:Record<string,string>[]):{raw:Record<string,unknown>[];skipped:number;errors:string[]}{
 const raw:Record<string,unknown>[]=[];let skipped=0;const errors:string[]=[]
 const get=(r:Record<string,string>,k:string)=>{const key=Object.keys(r).find(x=>norm(x).replace(/[\s-]+/g,'_')===k);return key?String(r[key]??'').trim():''}
 for(const r of rows){
  const user=get(r,'user')||'(unknown user)'
  const isRoot=user==='<root_account>'
  const owner=isRoot?'':user
  const scope=isRoot?'AdministratorAccess (root account)':''
  let made=0
  if(truthy(get(r,'password_enabled'))){
   const mfa=truthy(get(r,'mfa_active'))
   raw.push({name:`${user} console password`,type:'password',owner,system:'AWS IAM',environment:'unknown',
    scope:isRoot?scope:`console password${mfa?', MFA active':', MFA NOT active'}`,
    created:dateOrEmpty(get(r,'user_creation_time')),last_used:dateOrEmpty(get(r,'password_last_used')),
    status:'active',source:'aws-iam-credential-report'});made++
  }
  for(const n of [1,2]){
   const active=get(r,`access_key_${n}_active`),rotated=get(r,`access_key_${n}_last_rotated`)
   const exists=truthy(active)||(rotated&&!PLACEHOLDER.test(rotated))
   if(exists){
    raw.push({name:`${user} access key ${n}`,type:'api-key',owner,system:'AWS IAM',environment:'unknown',
     scope:isRoot?scope:(truthy(active)?'access key (active)':'access key (inactive — can be reactivated)'),
     created:dateOrEmpty(rotated),last_used:dateOrEmpty(get(r,`access_key_${n}_last_used_date`)),
     status:'active',source:'aws-iam-credential-report'});made++
   }
   const certActive=get(r,`cert_${n}_active`),certRotated=get(r,`cert_${n}_last_rotated`)
   if(truthy(certActive)||(certRotated&&!PLACEHOLDER.test(certRotated))){
    raw.push({name:`${user} signing certificate ${n}`,type:'cert',owner,system:'AWS IAM',environment:'unknown',
     scope,created:dateOrEmpty(certRotated),status:'active',source:'aws-iam-credential-report'});made++
   }
  }
  if(!made){skipped++;if(errors.length<8)errors.push(`IAM user "${user}" has no password, access key or certificate in the report — nothing to census.`)}
 }
 return{raw,skipped,errors}
}
function gcpKeyToRaw(item:Record<string,unknown>):Record<string,unknown>|null{
 const name=String(item.name||'')
 const m=name.match(/serviceAccounts\/([^/]+)\/keys\/([A-Za-z0-9]+)/)
 if(m){
  const email=m[1],kid=m[2]
  const kind=[item.keyType,item.keyOrigin].map(x=>String(x||'')).filter(Boolean).join(' ')
  return{name:`${email} key …${kid.slice(-8)}`,type:'service-account',owner:email,system:'GCP IAM',environment:'unknown',
   scope:[kind,String(item.keyAlgorithm||'')].filter(Boolean).join(' '),
   created:dateOrEmpty(String(item.validAfterTime||'')),expiry:dateOrEmpty(String(item.validBeforeTime||'')),
   status:'active',source:'gcp-service-account-keys'}
 }
 const email=String(item.client_email||'')
 if(email&&(item.private_key_id||item.type==='service_account'||item.project_id)){
  const kid=String(item.private_key_id||'')
  return{name:`${email} key${kid?' …'+kid.slice(-8):''}`,type:'service-account',owner:email,system:'GCP IAM',environment:'unknown',
   scope:item.project_id?`project ${item.project_id}`:'',status:'active',source:'gcp-service-account-keys'}
 }
 return null
}

// --- Import ---------------------------------------------------------------
function parseCSV(text:string):Record<string,string>[]{
 const rows:string[][]=[];let cur=[''],q=false
 for(let i=0;i<text.length;i++){const c=text[i]
  if(q){if(c==='"'&&text[i+1]==='"'){cur[cur.length-1]+='"';i++}else if(c==='"')q=false;else cur[cur.length-1]+=c}
  else if(c==='"')q=true
  else if(c===',')cur.push('')
  else if(c==='\n'){rows.push(cur);cur=['']}
  else if(c!=='\r')cur[cur.length-1]+=c}
 if(cur.some(x=>x.trim()))rows.push(cur)
 if(rows.length<2)return[]
 const head=rows[0].map(h=>h.trim())
 return rows.slice(1).filter(r=>r.some(x=>x.trim())).map(r=>Object.fromEntries(head.map((h,i)=>[h,(r[i]||'').trim()])))
}
export type ImportResult={rows:Cred[];skipped:number;secretRejected:number;errors:string[];format:string}
export function parseImport(text:string):ImportResult{
 const out:ImportResult={rows:[],skipped:0,secretRejected:0,errors:[],format:'inventory'}
 const t=text.trim()
 let raw:Record<string,unknown>[]=[]
 let parsed:unknown=null
 try{parsed=JSON.parse(t)}catch{parsed=null}
 if(parsed!=null&&(Array.isArray(parsed)||typeof parsed==='object')){
  const j=parsed as Record<string,unknown>
  const list:unknown[]=Array.isArray(parsed)?parsed:
   Array.isArray(j.keys)?(j.keys as unknown[]):
   Array.isArray(j.credentials)?(j.credentials as unknown[]):
   Array.isArray(j.rows)?(j.rows as unknown[]):[j]
  const items=list.filter(x=>x&&typeof x==='object') as Record<string,unknown>[]
  const gcp=items.map(gcpKeyToRaw)
  if(items.length&&gcp.some(Boolean)){
   out.format='gcp-service-account-keys'
   items.forEach((item,i)=>{
    const secret=secretInFields(item)
    if(secret){out.skipped++;out.secretRejected++;if(out.errors.length<8)out.errors.push(`Secret value refused (${secret}) — import the GCP keys list (metadata), not the downloaded key file.`);return}
    if(gcp[i])raw.push(gcp[i]!)
    else{out.skipped++;if(out.errors.length<8)out.errors.push('Row is not a recognisable GCP service-account key — skipped.')}
   })
  }else raw=items
 }else{
  const csvRows=parseCSV(t)
  if(isIAMReport(csvRows)){
   out.format='aws-iam-credential-report'
   const clean:Record<string,string>[]=[]
   for(const r of csvRows){
    const secret=secretInFields(r)
    if(secret){out.skipped++;out.secretRejected++;if(out.errors.length<8)out.errors.push(`Secret value refused (${secret}) — never stored.`)}
    else clean.push(r)
   }
   const conv=iamReportToRaw(clean)
   raw=conv.raw;out.skipped+=conv.skipped;out.errors.push(...conv.errors.slice(0,Math.max(0,8-out.errors.length)))
  }else raw=csvRows
 }
 for(const r of raw){const v=validateCred(r||{})
  if(v.cred){if(!v.cred.source)v.cred.source=out.format==='inventory'?'import':out.format
   if(!v.cred.importedAt)v.cred.importedAt=todayISO()
   out.rows.push(v.cred)}
  else{out.skipped++;if(v.secret)out.secretRejected++;if(out.errors.length<8)out.errors.push(v.error!)}}
 return out
}

// --- Merge: dedupe/upsert, sample purge ------------------------------------
export const credKey=(c:Pick<Cred,'name'|'system'|'env'>)=>[norm(c.name),norm(c.system),norm(c.env)].join('|')
export function mergeCreds(existing:Cred[],incoming:Cred[]):{creds:Cred[];added:number;updated:number;purgedSample:number;droppedSample:number}{
 const existingReal=existing.filter(c=>!c.sample)
 const existingSample=existing.length-existingReal.length
 const incomingReal=incoming.filter(c=>!c.sample)
 const incomingSample=incoming.length-incomingReal.length
 let base:Cred[],purgedSample=0,droppedSample=0,pool:Cred[]
 if(incomingReal.length){
  base=existingReal;purgedSample=existingSample;droppedSample=incomingSample;pool=incomingReal
 }else{
  base=existingReal.length?existingReal:[];droppedSample=existingReal.length?incomingSample:0
  pool=existingReal.length?[]:incoming
  if(!existingReal.length)purgedSample=existingSample
 }
 const byKey=new Map(base.map(c=>[credKey(c),c]))
 let added=0,updated=0
 for(const c of pool){
  const k=credKey(c),prev=byKey.get(k)
  if(prev){byKey.set(k,{...c,id:prev.id});updated++}
  else{byKey.set(k,c);added++}
 }
 return{creds:[...byKey.values()],added,updated,purgedSample,droppedSample}
}
export function editCred(creds:Cred[],id:string,raw:Record<string,unknown>):{creds?:Cred[];error?:string;secret?:boolean}{
 const prev=creds.find(c=>c.id===id)
 if(!prev)return{error:'That credential no longer exists — nothing edited.'}
 const v=validateCred(raw)
 if(!v.cred)return{error:v.error,secret:v.secret}
 const edited:Cred={...v.cred,id:prev.id,sample:prev.sample,source:prev.source,importedAt:prev.importedAt}
 return{creds:creds.map(c=>c.id===id?edited:c)}
}

// --- Census + findings ----------------------------------------------------
export const daysBetween=(from:string,to:string)=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/864e5)
export const todayISO=()=>new Date().toISOString().slice(0,10)
const countBy=(creds:Cred[],f:(c:Cred)=>string)=>{const m=new Map<string,number>();for(const c of creds)m.set(f(c),(m.get(f(c))||0)+1);return[...m.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))}
export function census(creds:Cred[]){
 const active=creds.filter(c=>c.status==='active'),revoked=creds.filter(c=>c.status==='revoked')
 const owners=[...new Set(active.map(c=>safe(c.owner)||'(ownerless)'))].sort()
 const systems=[...new Set(active.map(c=>safe(c.system)))].sort()
 const matrix=owners.map(o=>({owner:o,cells:systems.map(s=>active.filter(c=>(safe(c.owner)||'(ownerless)')===o&&safe(c.system)===s).length)}))
 return{total:creds.length,active:active.length,revoked:revoked.length,sample:creds.filter(c=>c.sample).length,
  byOwner:countBy(active,c=>safe(c.owner)||'(ownerless)'),bySystem:countBy(active,c=>safe(c.system)),
  byEnv:countBy(active,c=>c.env),byType:countBy(active,c=>c.type),
  unknownLastUsed:active.filter(c=>!c.lastUsed).length,owners,systems,matrix}
}
// Admin/wildcard scope. Bare "*" (or "*:*", or a service wildcard "s3:*") IS
// full wildcard and flags. A resource wildcard ("arn:…:bucket/*") or domain
// wildcard ("*.example.com") does NOT. Negations ("non-admin", "not admin",
// "no admin access") do NOT flag — the phrase is stripped before matching.
export function isAdminScope(scope:string):boolean{
 let s=' '+(scope||'').toLowerCase()+' '
 s=s.replace(/\b(non|not|no|without)[\s-]?(an?\s+)?admin(istrator)?(\s+access)?\b/g,' ')
 s=s.replace(/\badmin(istrator)?\s*[:=]\s*(false|no|none)\b/g,' ')
 if(/administratoraccess|poweruseraccess/.test(s))return true
 if(/\b(admin|administrator|sysadmin|superuser|root)\b/.test(s))return true
 if(/\bfull[\s-]?access\b|\ball[\s-]?access\b/.test(s))return true
 for(const tok of s.split(/[\s,;]+/).filter(Boolean)){
  if(tok==='*'||tok==='*:*')return true
  if(/^[a-z0-9-]+:\*$/.test(tok)||/^\*:[a-z0-9-]+$/.test(tok))return true
 }
 return false
}
export function findings(creds:Cred[],today=todayISO()):Finding[]{
 const active=creds.filter(c=>c.status==='active');const out:Finding[]=[]
 const byName=new Map<string,Cred[]>()
 for(const c of active){const k=norm(c.name);byName.set(k,[...(byName.get(k)||[]),c])}
 for(const c of active){
  const add=(rule:string,severity:Finding['severity'],reason:string)=>out.push({credId:c.id,name:safe(c.name),rule,severity,reason})
  if(!c.owner)add('ownerless','high',`No owner recorded — nobody is accountable for "${safe(c.name)}" (${safe(c.system)}, ${c.env}).`)
  if(c.expiry&&c.expiry<today)add('expired','high',`Expired ${c.expiry} (${daysBetween(c.expiry,today)}d ago) but still marked active.`)
  else if(c.expiry&&daysBetween(today,c.expiry)<=30)add('expiring-soon','medium',`Expires ${c.expiry} (in ${daysBetween(today,c.expiry)}d) — rotation/reissue needs an owner and a date.`)
  if(c.lastUsed&&daysBetween(c.lastUsed,today)>90)add('unused','medium',`Last used ${c.lastUsed} (${daysBetween(c.lastUsed,today)}d ago) — unused >90 days, candidate to revoke.`)
  if(isAdminScope(c.scope))add('admin-scope','high',`Scope "${safe(c.scope)}" grants admin/wildcard access — blast radius is the whole ${safe(c.system)}.`)
  if(c.shared)add('shared','medium',`Marked shared — more than one person/service uses "${safe(c.name)}", so revoking it breaks unknown dependents.`)
  if(c.env==='prod'&&!c.expiry)add('prod-no-expiry','medium',`Production credential with no expiry date — it lives forever unless someone remembers it.`)
  const dupes=byName.get(norm(c.name))||[];const dupSystems=[...new Set(dupes.map(d=>d.system))]
  if(dupSystems.length>1)add('duplicate-name','medium',`Name "${safe(c.name)}" also exists on ${dupSystems.filter(s=>s!==c.system).map(safe).join(', ')} — same name across systems invites mix-ups and missed revocation.`)
  if(!c.created)add('no-created-date','low',`No created date recorded — age of "${safe(c.name)}" is unknown.`)
 }
 const sev={high:0,medium:1,low:2}
 return out.sort((a,b)=>sev[a.severity]-sev[b.severity]||a.name.localeCompare(b.name))
}
// Coverage score scaled by census size: score = 100 − Σ(weight × count/active),
// weights sum to 100. Same proportions score the same at any census size —
// it cannot saturate to 0 just because the census is large.
export const WEIGHTS:Record<string,number>={'expired':20,'admin-scope':15,'ownerless':15,'shared':10,'prod-no-expiry':10,'unused':8,'duplicate-name':8,'expiring-soon':7,'no-created-date':7}
export const DEDUCTIONS=WEIGHTS
export function coverage(creds:Cred[],today=todayISO()){
 const active=creds.filter(c=>c.status==='active')
 if(!active.length)return{score:null as number|null,active:0,deductions:[] as {rule:string;count:number;per:number;share:number;points:number}[]}
 const f=findings(creds,today);const byRule=new Map<string,number>()
 for(const x of f)byRule.set(x.rule,(byRule.get(x.rule)||0)+1)
 const deductions=[...byRule.entries()].map(([rule,count])=>{
  const per=WEIGHTS[rule]||1,share=count/active.length
  return{rule,count,per,share:Math.round(share*1000)/10,points:Math.round(per*share*10)/10}
 }).sort((a,b)=>b.points-a.points)
 const raw=100-[...byRule.entries()].reduce((s,[rule,count])=>s+(WEIGHTS[rule]||1)*count/active.length,0)
 return{score:Math.max(0,Math.round(raw*10)/10),active:active.length,deductions}
}

// --- Sample + export ------------------------------------------------------
// Sample rows carry sample:true in the data itself, so every export labels
// them and re-importing a sample backup never mixes with real data.
const rel=(days:number)=>{const d=new Date();d.setDate(d.getDate()+days);return d.toISOString().slice(0,10)}
export function sample():Cred[]{
 const mk=(name:string,type:string,owner:string,system:string,env:string,scope:string,created:number,expiry:number|null,lastUsed:number|null,shared=false,status:Cred['status']='active'):Cred=>
  ({id:uid(),name,type,owner,system,env,scope,created:rel(created),expiry:expiry==null?'':rel(expiry),lastUsed:lastUsed==null?'':rel(lastUsed),shared,status,sample:true,source:'sample'})
 return[
  mk('payments-api-key','api-key','priya','Stripe','prod','charges:write',-210,45,-2),
  mk('deploy-token','token','devops','GitHub','prod','repo, workflow',-400,null,-1,true),
  mk('legacy-db-password','password','','Postgres','prod','admin',-900,-12,-140),
  mk('staging-s3-key','api-key','arun','AWS','staging','s3:GetObject',-60,12,-5),
  mk('tls-cert-main','cert','devops','Cloudflare','prod','',-300,20,-1),
  mk('ci-runner-ssh','ssh-key','devops','Build server','prod','shell',-500,null,null),
  mk('analytics-sa','service-account','data-team','BigQuery','prod','bigquery.dataViewer',-180,90,-3),
  mk('old-vendor-token','token','priya','VendorX','prod','read',-700,-30,-200,false,'revoked'),
 ]
}
const guard=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s
export function toCSV(creds:Cred[],today=todayISO()){
 const f=findings(creds,today);const rules=new Map<string,string[]>()
 for(const x of f)rules.set(x.credId,[...(rules.get(x.credId)||[]),x.rule])
 const head=['name','type','owner','system','environment','scope','created','expiry','last_used','shared','status','sample','source','findings']
 const esc=(s:string)=>'"'+guard(safe(String(s))).replace(/"/g,'""')+'"'
 return[head.join(','),...creds.map(c=>[c.name,c.type,c.owner,c.system,c.env,c.scope,c.created,c.expiry,c.lastUsed,c.shared?'yes':'no',c.status,c.sample?'SAMPLE':'',c.source||'',(rules.get(c.id)||[]).join(';')].map(esc).join(','))].join('\n')
}
export const toJSON=(creds:Cred[])=>JSON.stringify({app:'CredCensus',version:VERSION,exported:new Date().toISOString(),
 sample:creds.some(c=>c.sample),
 credentials:creds.map(({id,...rest})=>({...rest,name:safe(rest.name),owner:safe(rest.owner),system:safe(rest.system),scope:safe(rest.scope),sample:!!rest.sample}))},null,2)
export function toICS(creds:Cred[],today=todayISO()){
 const esc=(s:string)=>safe(s).replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\n/g,'\\n')
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//CredCensus//EN']
 for(const c of creds.filter(x=>x.status==='active'&&x.expiry)){
  lines.push('BEGIN:VEVENT',`UID:${c.id}@credcensus`,`DTSTAMP:${today.replace(/-/g,'')}T000000Z`,
   `DTSTART;VALUE=DATE:${c.expiry.replace(/-/g,'')}`,
   `SUMMARY:${esc(`${c.sample?'SAMPLE — ':''}Credential expires: ${c.name} (${c.system})`)}`,
   `DESCRIPTION:${esc(`Owner: ${c.owner||'ownerless'} · Env: ${c.env} · Scope: ${c.scope||'unknown'} · Source: ${c.source||'manual'}`)}`,
   'END:VEVENT')
 }
 lines.push('END:VCALENDAR')
 return lines.join('\r\n')
}
