// CredCensus core: credential metadata census + findings. Secret VALUES are refused, never stored.
export type Cred={id:string;name:string;type:string;owner:string;system:string;env:string;scope:string;created:string;expiry:string;lastUsed:string;shared:boolean;status:'active'|'revoked'}
export type Finding={credId:string;name:string;rule:string;severity:'high'|'medium'|'low';reason:string}
export const TYPES=['api-key','token','password','cert','ssh-key','service-account']
export const ENVS=['prod','staging','dev']
const uid=()=>Math.random().toString(36).slice(2,10)
export const norm=(s:string)=>(s||'').trim().toLowerCase()

// --- Secret-value refusal -------------------------------------------------
const SECRET_PATTERNS:[RegExp,string][]=[
 [/-----BEGIN [A-Z ]*PRIVATE KEY-----/,'private key block'],
 [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/,'sk- API key'],
 [/\bgh[pousr]_[A-Za-z0-9]{20,}/,'GitHub token'],
 [/\bgithub_pat_[A-Za-z0-9_]{20,}/,'GitHub fine-grained token'],
 [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,'AWS access key id'],
 [/\bBearer\s+[A-Za-z0-9._-]{16,}/i,'Bearer token'],
 [/\bxox[baprs]-[A-Za-z0-9-]{10,}/,'Slack token'],
 [/\bAIza[0-9A-Za-z_-]{20,}/,'Google API key'],
 [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,'JWT'],
]
export function looksLikeSecret(value:string):string|null{
 const v=(value||'').trim(); if(!v)return null
 for(const [re,label] of SECRET_PATTERNS) if(re.test(v)) return label
 for(const tok of v.split(/\s+/)){
  if(tok.length>=40&&/^[A-Za-z0-9+/=]+$/.test(tok)&&/[a-z]/.test(tok)&&/[A-Z]/.test(tok)&&/[0-9]/.test(tok))
   return 'long high-entropy token'
 }
 return null
}
export function secretInFields(fields:Record<string,unknown>):string|null{
 for(const [k,v] of Object.entries(fields)){
  const s=String(v??'').trim(); if(!s)continue
  if(/^(value|secret|secret_value|password_value|token_value|private_key)$/i.test(k.trim()))
   return `field "${k}" holds a secret value`
  const hit=looksLikeSecret(s); if(hit) return `${hit} in field "${k}"`
 }
 return null
}

// --- Normalisation --------------------------------------------------------
const ALIASES:Record<string,string[]>={name:['name','credential','credential_name','id','credential_id','key_name','title'],
 type:['type','credential_type','kind'],owner:['owner','owned_by','team','assignee'],
 system:['system','service','system_service','provider','platform','app','application'],
 env:['environment','env'],scope:['scope','permissions','permission','access','role'],
 created:['created','created_date','created_at','issued','issued_date'],
 expiry:['expiry','expires','expiry_date','expiration','expires_at','valid_until'],
 lastUsed:['last_used','last_used_date','last_seen','last_active','lastused'],
 shared:['shared','is_shared'],status:['status','state']}
function pick(raw:Record<string,unknown>,field:string):string{
 const keys=Object.keys(raw)
 for(const a of ALIASES[field]){const k=keys.find(x=>norm(x).replace(/[\s-]+/g,'_')===a);if(k!=null&&String(raw[k]??'').trim())return String(raw[k]).trim()}
 return ''
}
const dateOrEmpty=(s:string)=>{const m=s.match(/^(\d{4}-\d{2}-\d{2})/);if(!m)return '';const d=new Date(m[1]+'T00:00:00Z');return isNaN(d.getTime())?'':m[1]}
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
 const statusRaw=norm(pick(raw,'status'))
 return{cred:{id:uid(),name,type:normalizeType(pick(raw,'type')),owner:pick(raw,'owner'),system:pick(raw,'system')||'unknown',
  env:normalizeEnv(pick(raw,'env')),scope:pick(raw,'scope'),created:dateOrEmpty(pick(raw,'created')),
  expiry:dateOrEmpty(pick(raw,'expiry')),lastUsed:dateOrEmpty(pick(raw,'lastUsed')),
  shared:/^(yes|true|1|y|shared)$/i.test(pick(raw,'shared')),
  status:/revoked|disabled|deleted|inactive/.test(statusRaw)?'revoked':'active'}}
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
export type ImportResult={rows:Cred[];skipped:number;secretRejected:number;errors:string[]}
export function parseImport(text:string):ImportResult{
 let raw:Record<string,unknown>[]=[]
 const t=text.trim()
 try{const j=JSON.parse(t);raw=Array.isArray(j)?j:(j.credentials||j.rows||[])}catch{raw=parseCSV(t)}
 const out:ImportResult={rows:[],skipped:0,secretRejected:0,errors:[]}
 for(const r of raw){const v=validateCred(r||{})
  if(v.cred)out.rows.push(v.cred)
  else{out.skipped++;if(v.secret)out.secretRejected++;if(out.errors.length<8)out.errors.push(v.error!)}}
 return out
}

// --- Census + findings ----------------------------------------------------
export const daysBetween=(from:string,to:string)=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/864e5)
export const todayISO=()=>new Date().toISOString().slice(0,10)
const countBy=(creds:Cred[],f:(c:Cred)=>string)=>{const m=new Map<string,number>();for(const c of creds)m.set(f(c),(m.get(f(c))||0)+1);return[...m.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))}
export function census(creds:Cred[]){
 const active=creds.filter(c=>c.status==='active'),revoked=creds.filter(c=>c.status==='revoked')
 const owners=[...new Set(active.map(c=>c.owner||'(ownerless)'))].sort()
 const systems=[...new Set(active.map(c=>c.system))].sort()
 const matrix=owners.map(o=>({owner:o,cells:systems.map(s=>active.filter(c=>(c.owner||'(ownerless)')===o&&c.system===s).length)}))
 return{total:creds.length,active:active.length,revoked:revoked.length,
  byOwner:countBy(active,c=>c.owner||'(ownerless)'),bySystem:countBy(active,c=>c.system),
  byEnv:countBy(active,c=>c.env),byType:countBy(active,c=>c.type),
  unknownLastUsed:active.filter(c=>!c.lastUsed).length,owners,systems,matrix}
}
const ADMIN_RE=/administratoraccess|\badmin(istrator)?\b|\broot\b|full[\s-]?access|\*/i
export function findings(creds:Cred[],today=todayISO()):Finding[]{
 const active=creds.filter(c=>c.status==='active');const out:Finding[]=[]
 const byName=new Map<string,Cred[]>()
 for(const c of active){const k=norm(c.name);byName.set(k,[...(byName.get(k)||[]),c])}
 for(const c of active){
  const add=(rule:string,severity:Finding['severity'],reason:string)=>out.push({credId:c.id,name:c.name,rule,severity,reason})
  if(!c.owner)add('ownerless','high',`No owner recorded — nobody is accountable for "${c.name}" (${c.system}, ${c.env}).`)
  if(c.expiry&&c.expiry<today)add('expired','high',`Expired ${c.expiry} (${daysBetween(c.expiry,today)}d ago) but still marked active.`)
  else if(c.expiry&&daysBetween(today,c.expiry)<=30)add('expiring-soon','medium',`Expires ${c.expiry} (in ${daysBetween(today,c.expiry)}d) — rotation/reissue needs an owner and a date.`)
  if(c.lastUsed&&daysBetween(c.lastUsed,today)>90)add('unused','medium',`Last used ${c.lastUsed} (${daysBetween(c.lastUsed,today)}d ago) — unused >90 days, candidate to revoke.`)
  if(ADMIN_RE.test(c.scope))add('admin-scope','high',`Scope "${c.scope}" grants admin/wildcard access — blast radius is the whole ${c.system}.`)
  if(c.shared)add('shared','medium',`Marked shared — more than one person/service uses "${c.name}", so revoking it breaks unknown dependents.`)
  if(c.env==='prod'&&!c.expiry)add('prod-no-expiry','medium',`Production credential with no expiry date — it lives forever unless someone remembers it.`)
  const dupes=byName.get(norm(c.name))||[];const dupSystems=[...new Set(dupes.map(d=>d.system))]
  if(dupSystems.length>1)add('duplicate-name','medium',`Name "${c.name}" also exists on ${dupSystems.filter(s=>s!==c.system).join(', ')} — same name across systems invites mix-ups and missed revocation.`)
  if(!c.created)add('no-created-date','low',`No created date recorded — age of "${c.name}" is unknown.`)
 }
 const sev={high:0,medium:1,low:2}
 return out.sort((a,b)=>sev[a.severity]-sev[b.severity]||a.name.localeCompare(b.name))
}
export const DEDUCTIONS:Record<string,number>={'expired':8,'admin-scope':6,'ownerless':6,'shared':4,'prod-no-expiry':4,'unused':3,'duplicate-name':3,'expiring-soon':2,'no-created-date':1}
export function coverage(creds:Cred[],today=todayISO()){
 const active=creds.filter(c=>c.status==='active')
 if(!active.length)return{score:null as number|null,deductions:[] as {rule:string;count:number;per:number;points:number}[]}
 const f=findings(creds,today);const byRule=new Map<string,number>()
 for(const x of f)byRule.set(x.rule,(byRule.get(x.rule)||0)+1)
 const deductions=[...byRule.entries()].map(([rule,count])=>({rule,count,per:DEDUCTIONS[rule]||1,points:count*(DEDUCTIONS[rule]||1)}))
  .sort((a,b)=>b.points-a.points)
 return{score:Math.max(0,100-deductions.reduce((s,d)=>s+d.points,0)),deductions}
}

// --- Sample + export ------------------------------------------------------
const rel=(days:number)=>{const d=new Date();d.setDate(d.getDate()+days);return d.toISOString().slice(0,10)}
export function sample():Cred[]{
 const mk=(name:string,type:string,owner:string,system:string,env:string,scope:string,created:number,expiry:number|null,lastUsed:number|null,shared=false,status:Cred['status']='active'):Cred=>
  ({id:uid(),name,type,owner,system,env,scope,created:rel(created),expiry:expiry==null?'':rel(expiry),lastUsed:lastUsed==null?'':rel(lastUsed),shared,status})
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
 const head=['name','type','owner','system','environment','scope','created','expiry','last_used','shared','status','findings']
 const esc=(s:string)=>'"'+guard(String(s)).replace(/"/g,'""')+'"'
 return[head.join(','),...creds.map(c=>[c.name,c.type,c.owner,c.system,c.env,c.scope,c.created,c.expiry,c.lastUsed,c.shared?'yes':'no',c.status,(rules.get(c.id)||[]).join(';')].map(esc).join(','))].join('\n')
}
export const toJSON=(creds:Cred[])=>JSON.stringify({app:'CredCensus',exported:new Date().toISOString(),credentials:creds.map(({id,...rest})=>rest)},null,2)
