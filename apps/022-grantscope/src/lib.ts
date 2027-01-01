// GrantScope v0.2.0 — cloud IAM change auditor core.
// Rules: removals (detach/remove/revoke/delete) are NEVER grants/escalations;
// SAMPLE data is labelled and excluded from totals/exports; unknown is never
// pass/fail/0; secrets in imports are stripped and never exported.
export const VERSION='0.2.0';
export type Provider='AWS'|'GCP'|'Azure'|'CSV';
export type ReviewStatus='open'|'acknowledged'|'resolved';
export interface IamEvent{id:string;provider:Provider;time:string;actor:string;action:string;target:string;detail:string;
  sample?:boolean;source?:string;importedAt?:string;note?:string;status?:ReviewStatus}
export interface Finding{severity:'HIGH'|'MEDIUM'|'LOW';title:string;eventId:string;why:string;sample?:boolean}
export interface Grant{id:string;principal:string;role:string;lastActive?:string;
  sample?:boolean;source?:string;importedAt?:string;note?:string;status?:ReviewStatus;kind?:string}
export interface ParseReport<T>{items:T[];skipped:number;errors:string[];total:number}
export interface FindingState{status:ReviewStatus;note:string}
export interface ImportInfo{source:string;importedAt:string;imported:number;duplicates:number;skipped:number;errors:string[]}
export interface AuditState{events:IamEvent[];before:Grant[];after:Grant[];hasReal:boolean;
  findingState:Record<string,FindingState>;lastImport?:ImportInfo}

const s=(v:any)=>v==null?'':String(v);
export function hashId(prefix:string,key:string){let h=0x811c9dc5;for(let i=0;i<key.length;i++){h^=key.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0}return prefix+h.toString(16).padStart(8,'0')}
const SECRET_KEY=/secret|password|passwd|private[_-]?key|access[_-]?key[_-]?(id|secret)?$|session[_-]?token|auth[_-]?token|credential|api[_-]?key/i;
export function stripSecrets(v:any):any{
  if(Array.isArray(v))return v.map(stripSecrets);
  if(v&&typeof v==='object'){const o:any={};for(const[k,val]of Object.entries(v)){if(SECRET_KEY.test(k)&&!/access[_-]?key[_-]?active|last|rotated/i.test(k))continue;o[k]=stripSecrets(val)}return o}
  return v;
}
export function redactText(t:string){return s(t)
  .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,'[redacted-key-id]')
  .replace(/((?:secret|password|token|api[_-]?key)\s*[:=]\s*)[^\s"',}]+/gi,'$1[redacted]')}
const detailOf=(v:any)=>redactText(JSON.stringify(stripSecrets(v??{})));

export function splitCsv(line:string){const out:string[]=[];let cur='',q=false;for(let i=0;i<line.length;i++){const ch=line[i];if(ch==='"'){if(q&&line[i+1]==='"'){cur+='"';i++}else q=!q}else if(ch===','&&!q){out.push(cur);cur=''}else cur+=ch}out.push(cur);return out}
// Split CSV text into rows honouring quoted newlines.
export function csvRows(text:string):string[][]{const rows:string[][]=[];let row:string[]=[],cur='',q=false;
  for(let i=0;i<text.length;i++){const ch=text[i];
    if(ch==='"'){if(q&&text[i+1]==='"'){cur+='"';i++}else q=!q}
    else if(ch===','&&!q){row.push(cur);cur=''}
    else if((ch==='\n'||ch==='\r')&&!q){if(ch==='\r'&&text[i+1]==='\n')i++;row.push(cur);cur='';if(row.some(c=>c.trim()!==''))rows.push(row);row=[]}
    else cur+=ch}
  row.push(cur);if(row.some(c=>c.trim()!==''))rows.push(row);return rows}

export interface ImportOpts{source?:string;importedAt?:string;sample?:boolean}
const prov=(opts:ImportOpts)=>({sample:!!opts.sample||undefined,source:opts.source||(opts.sample?'SAMPLE':'paste'),importedAt:opts.importedAt||new Date().toISOString()});
function mkEvent(p:Provider,time:string,actor:string,action:string,target:string,detail:string,opts:ImportOpts):IamEvent{
  const e:IamEvent={id:'',provider:p,time,actor,action,target,detail:redactText(detail),...prov(opts)};
  e.id=hashId('e',eventKey(e));return e}
export function eventKey(e:Pick<IamEvent,'provider'|'time'|'actor'|'action'|'target'|'detail'>){
  return [e.provider,e.time,e.actor,e.action,e.target,e.detail].map(x=>s(x).trim().toLowerCase()).join('|')}
export function dedupeEvents(existing:IamEvent[],incoming:IamEvent[]){
  const seen=new Set(existing.map(eventKey));const fresh:IamEvent[]=[];let duplicates=0;
  for(const e of incoming){const k=eventKey(e);if(seen.has(k)){duplicates++}else{seen.add(k);fresh.push(e)}}
  return{events:[...existing,...fresh],added:fresh.length,duplicates}}

export function parseLogsReport(text:string,opts:ImportOpts={}):ParseReport<IamEvent>{
  const t=text.trim();const errors:string[]=[];let skipped=0;const items:IamEvent[]=[];
  if(!t)return{items,skipped:0,errors:['Empty import — nothing to parse.'],total:0};
  let j:any;let isJson=false;
  if(/^[[{]/.test(t)){try{j=JSON.parse(t);isJson=true}catch(err:any){
    return{items,skipped:1,errors:[`Invalid JSON (not parsed as CSV): ${err?.message||'parse error'}`],total:1}}}
  if(isJson){
    const push=(i:number,ev:IamEvent|null,why:string)=>{if(ev&&ev.action)items.push(ev);else{skipped++;errors.push(`Row ${i+1} skipped: ${why}`)}};
    if(Array.isArray(j?.Records)){
      j.Records.forEach((r:any,i:number)=>{if(!r||typeof r!=='object')return push(i,null,'not an object');
        push(i,mkEvent('AWS',s(r.eventTime),s(r.userIdentity?.arn||r.userIdentity?.userName||r.userIdentity?.type),s(r.eventName),
          s(r.requestParameters?.userName||r.requestParameters?.roleName||r.requestParameters?.groupName||r.requestParameters?.policyArn||r.resources?.[0]?.ARN),
          detailOf(r.requestParameters||{}),opts),'missing eventName')});
      return{items,skipped,errors,total:j.Records.length};
    }
    const arr=Array.isArray(j)?j:(j.entries||j.value||null);
    if(!Array.isArray(arr))return{items,skipped:1,errors:['JSON shape not recognised (expected CloudTrail Records, GCP entries, Azure value, or an array).'],total:1};
    arr.forEach((r:any,i:number)=>{
      if(!r||typeof r!=='object')return push(i,null,'not an object');
      if(r.protoPayload){const p=r.protoPayload;return push(i,mkEvent('GCP',s(r.timestamp),s(p.authenticationInfo?.principalEmail),s(p.methodName),s(p.resourceName),detailOf(p.request||p.serviceData||{}),opts),'missing protoPayload.methodName')}
      if(r.operationName||r.caller)return push(i,mkEvent('Azure',s(r.eventTimestamp||r.time),s(r.caller),s(r.operationName?.value||r.operationName),s(r.resourceId||r.properties?.target||''),detailOf(r.properties||r.authorization||{}),opts),'missing operationName');
      push(i,mkEvent('CSV',s(r.time||r.timestamp||r.eventTime),s(r.actor||r.caller||r.principal),s(r.action||r.eventName||r.method),s(r.target||r.resource),detailOf(r),opts),'missing action/eventName');
    });
    return{items,skipped,errors,total:arr.length};
  }
  const rows=csvRows(t);if(rows.length<2)return{items,skipped:rows.length,errors:['CSV needs a header row plus at least one data row.'],total:Math.max(0,rows.length-1)};
  const head=rows[0].map(h=>h.trim().toLowerCase());
  const idx=(names:string[])=>head.findIndex(h=>names.includes(h));
  const ti=idx(['time','timestamp','eventtime','event_time']),ai=idx(['actor','caller','principal','user','arn']),
    ac=idx(['action','eventname','event_name','method','operation']),ta=idx(['target','resource','resourceid']),pr=idx(['provider','cloud']);
  const data=rows.slice(1);
  if(ac<0)return{items,skipped:data.length,errors:[`CSV header has no action/eventName column (found: ${head.join(', ')||'none'}); ${data.length} row(s) skipped.`],total:data.length};
  data.forEach((c,i)=>{
    const action=(c[ac]||'').trim();
    if(!action){skipped++;errors.push(`Row ${i+2} skipped: empty action`);return}
    if(c.length<head.length&&ta>=c.length&&ai>=c.length){/* short row still usable if action present */}
    const provider=(pr>=0&&/gcp|google/i.test(c[pr]||'')?'GCP':pr>=0&&/azure/i.test(c[pr]||'')?'Azure':pr>=0&&/aws/i.test(c[pr]||'')?'AWS':'CSV') as Provider;
    // detail rebuilt from non-secret columns only
    const detail=head.map((h,k)=>SECRET_KEY.test(h)?null:`${h}=${c[k]??''}`).filter(Boolean).join(' ');
    items.push(mkEvent(provider,ti>=0?c[ti]:'',ai>=0?c[ai]:'',action,ta>=0?c[ta]:'',detail,opts));
  });
  return{items,skipped,errors,total:data.length};
}
export function parseLogs(text:string,opts:ImportOpts={}):IamEvent[]{return parseLogsReport(text,opts).items}

const ADMIN=/AdministratorAccess|roles\/owner|"Owner"|\bOwner\b|Global Administrator|PowerUserAccess|\bAdministrators\b|full-admin|root \(full account access\)/i;
const ESCALATE=/AttachUserPolicy|AttachRolePolicy|AttachGroupPolicy|AddUserToGroup|PutUserPolicy|PutRolePolicy|PutGroupPolicy|CreatePolicyVersion|SetDefaultPolicyVersion|PassRole|CreateAccessKey|UpdateAssumeRolePolicy|CreateLoginProfile|iam\.serviceAccounts\.actAs|setIamPolicy|roleAssignments\/write|CreateUser|CreateRole/i;
const PUBLIC=/Principal\\?"\s*:\s*\\?"\*|allUsers|allAuthenticatedUsers/i;
// A removal action can never be a grant/escalation/public exposure, whatever
// admin role/policy it names. Covers Detach*, Remove*, Revoke*, Delete*
// (incl. Azure roleAssignments/delete, Owner-role delete), GCP binding
// removals (policyDelta REMOVE with no ADD), Deactivate/Disable.
export function isRemoval(action:string,detail=''){
  const a=s(action);
  if(/detach|remove|revoke|delete|deactivate|disable|unassign/i.test(a))return true;
  if(/setiampolicy/i.test(a)&&/"action"\s*:\s*"REMOVE"/i.test(detail)&&!/"action"\s*:\s*"ADD"/i.test(detail))return true;
  return false;
}
export function findings(events:IamEvent[]):Finding[]{
  const out:Finding[]=[];
  for(const e of events){const blob=`${e.action} ${e.target} ${e.detail}`;const sample=e.sample||undefined;
    if(isRemoval(e.action,e.detail)){
      out.push({severity:'LOW',title:`Access removed: ${e.action}`,eventId:e.id,sample,
        why:`${e.actor||'Unknown actor'} removed access${ADMIN.test(blob)?' (admin-level — removal, not a grant)':''} on ${e.target||'unknown target'} — confirm planned, not covering tracks.`});
      continue;
    }
    if(ADMIN.test(blob))out.push({severity:'HIGH',title:`Admin-level grant: ${e.action}`,eventId:e.id,sample,why:`${e.actor||'Unknown actor'} touched admin-level access on ${e.target||'unknown target'} — verify ticket + expiry.`});
    else if(ESCALATE.test(e.action))out.push({severity:'HIGH',title:`Privilege-escalation path: ${e.action}`,eventId:e.id,sample,why:'This action can gain broader permissions than the actor holds.'});
    if(PUBLIC.test(blob))out.push({severity:'HIGH',title:'Public principal in policy',eventId:e.id,sample,why:'Policy grants to * / allUsers — anyone may qualify.'});
    if(/CreateAccessKey/i.test(e.action)&&e.target&&e.actor&&!e.actor.includes(e.target))out.push({severity:'MEDIUM',title:'Access key created for another principal',eventId:e.id,sample,why:'Credential creation for someone else is a persistence risk.'});
  }
  const rank={HIGH:0,MEDIUM:1,LOW:2};return out.sort((a,b)=>rank[a.severity]-rank[b.severity]);
}
// Real totals only — sample findings never counted.
export function realFindings(events:IamEvent[]):Finding[]{return findings(events.filter(e=>!e.sample))}
export function sampleFindings(events:IamEvent[]):Finding[]{return findings(events.filter(e=>e.sample))}

// ---------- Snapshot grants ----------
function mkGrant(principal:string,role:string,lastActive:string|undefined,opts:ImportOpts,kind?:string,note?:string):Grant{
  const g:Grant={id:'',principal:principal.trim(),role:role.trim(),lastActive:lastActive||undefined,kind,note,...prov(opts)};
  g.id=hashId('g',`${g.principal.toLowerCase()}|${g.role.toLowerCase()}`);return g}
const UNKNOWN_DATE=/^(n\/a|no_information|not_supported|none|unknown|-)?$/i;
export function knownDate(v:any):string|undefined{const t=s(v).trim();if(UNKNOWN_DATE.test(t))return undefined;
  const d=Date.parse(t);return isNaN(d)?undefined:new Date(d).toISOString()}
function latestDate(vals:any[]):string|undefined{const ds=vals.map(knownDate).filter(Boolean) as string[];
  return ds.length?ds.sort().slice(-1)[0]:undefined}
function policyDocAdmin(doc:any):boolean{
  let d=doc;if(typeof d==='string'){try{d=JSON.parse(decodeURIComponent(d))}catch{try{d=JSON.parse(d)}catch{return false}}}
  const stmts=Array.isArray(d?.Statement)?d.Statement:d?.Statement?[d.Statement]:[];
  return stmts.some((st:any)=>/allow/i.test(s(st.Effect))&&
    [st.Action].flat().some((a:any)=>s(a)==='*'||s(a)==='*:*')&&
    [st.Resource].flat().some((r:any)=>s(r)==='*'));
}
export function parseGrantsReport(text:string,opts:ImportOpts={}):ParseReport<Grant>{
  const t=text.trim();const errors:string[]=[];let skipped=0;const items:Grant[]=[];
  if(!t)return{items,skipped:0,errors:['Empty import — nothing to parse.'],total:0};
  if(/^[[{]/.test(t)){
    let j:any;try{j=JSON.parse(t)}catch(err:any){return{items,skipped:1,errors:[`Invalid JSON: ${err?.message||'parse error'}`],total:1}}
    // AWS get-account-authorization-details
    if(j&&(j.UserDetailList||j.GroupDetailList||j.RoleDetailList||j.Policies)){
      let total=0;
      const attached=(owner:string,kind:string,list:any[])=>{(list||[]).forEach((p:any)=>{total++;
        const name=s(p?.PolicyName||p?.PolicyArn);if(!name){skipped++;errors.push(`${owner}: attached policy with no name/ARN skipped`);return}
        items.push(mkGrant(owner,name,undefined,opts,kind))})};
      const inline=(owner:string,kind:string,list:any[])=>{(list||[]).forEach((p:any)=>{total++;
        const name=s(p?.PolicyName);if(!name){skipped++;errors.push(`${owner}: inline policy with no name skipped`);return}
        const admin=policyDocAdmin(p?.PolicyDocument);
        items.push(mkGrant(owner,`inline:${name}${admin?' (full-admin: Action * on *)':''}`,undefined,opts,kind,
          admin?'Inline policy allows * on *':'Inline policy — document not admin-checked beyond */*'))})};
      for(const u of j.UserDetailList||[]){const name=s(u?.UserName||u?.Arn);if(!name){skipped++;total++;errors.push('UserDetailList entry with no UserName/Arn skipped');continue}
        attached(name,'user',u.AttachedManagedPolicies);inline(name,'user',u.UserPolicyList);
        for(const g of u.GroupList||[]){total++;items.push(mkGrant(name,`group:${s(g)}`,undefined,opts,'user'))}
        if(!u.AttachedManagedPolicies?.length&&!u.UserPolicyList?.length&&!u.GroupList?.length){total++;
          items.push(mkGrant(name,'(no policies or groups — role unknown)',undefined,opts,'user'))}}
      for(const g of j.GroupDetailList||[]){const name=`group:${s(g?.GroupName)}`;if(!g?.GroupName){skipped++;total++;errors.push('GroupDetailList entry with no GroupName skipped');continue}
        attached(name,'group',g.AttachedManagedPolicies);inline(name,'group',g.GroupPolicyList)}
      for(const r of j.RoleDetailList||[]){const name=`role:${s(r?.RoleName)}`;if(!r?.RoleName){skipped++;total++;errors.push('RoleDetailList entry with no RoleName skipped');continue}
        attached(name,'role',r.AttachedManagedPolicies);inline(name,'role',r.RolePolicyList)}
      for(const p of j.Policies||[]){total++;const name=s(p?.PolicyName||p?.Arn);
        if(!name){skipped++;errors.push('Policies entry with no PolicyName/Arn skipped');continue}
        const vers=p.PolicyVersionList||[];const def=vers.find((v:any)=>v?.IsDefaultVersion)||vers[0];
        const admin=policyDocAdmin(def?.Document);
        items.push(mkGrant(`policy:${name}`,admin?'full-admin policy (Action * on *)':'managed policy (document checked: not */*)',
          undefined,opts,'policy',`attachments: ${p.AttachmentCount??'unknown'}`))}
      return{items:dedupeGrants(items),skipped,errors,total};
    }
    const arr=Array.isArray(j)?j:(j.grants||null);
    if(!Array.isArray(arr))return{items,skipped:1,errors:['JSON shape not recognised (expected grants array or get-account-authorization-details).'],total:1};
    arr.forEach((r:any,i:number)=>{const principal=s(r?.principal||r?.user||r?.email),role=s(r?.role||r?.policy||r?.access);
      if(!principal||!role){skipped++;errors.push(`Row ${i+1} skipped: missing principal or role`);return}
      items.push(mkGrant(principal,role,knownDate(r.lastActive||r.last_active||r.lastLogin),opts))});
    return{items:dedupeGrants(items),skipped,errors,total:arr.length};
  }
  const rows=csvRows(t);if(rows.length<2)return{items,skipped:rows.length,errors:['CSV needs a header row plus at least one data row.'],total:Math.max(0,rows.length-1)};
  const head=rows[0].map(h=>h.trim().toLowerCase());const data=rows.slice(1);
  // AWS IAM credential report
  if(head.includes('user')&&head.some(h=>h.startsWith('access_key_1'))){
    const col=(n:string)=>head.indexOf(n);
    data.forEach((c,i)=>{const user=(c[col('user')]||'').trim();
      if(!user){skipped++;errors.push(`Row ${i+2} skipped: empty user`);return}
      const last=latestDate([c[col('password_last_used')],c[col('access_key_1_last_used_date')],c[col('access_key_2_last_used_date')]]);
      const isRoot=/<root_account>/i.test(user);
      const note=[`password_enabled=${c[col('password_enabled')]??'unknown'}`,`mfa_active=${c[col('mfa_active')]??'unknown'}`,
        `key1_active=${c[col('access_key_1_active')]??'unknown'}`,`key2_active=${c[col('access_key_2_active')]??'unknown'}`,
        last?'':'last activity unknown (no usable dates — not counted dormant)'].filter(Boolean).join(' · ');
      items.push(mkGrant(user,isRoot?'root (full account access)':'(role unknown — credential report has no role data)',last,opts,'user',note));
    });
    return{items:dedupeGrants(items),skipped,errors,total:data.length};
  }
  const pi=head.findIndex(h=>['principal','user','email'].includes(h)),ri=head.findIndex(h=>['role','policy','access'].includes(h)),
    li=head.findIndex(h=>['lastactive','last_active','lastlogin','last_login'].includes(h));
  if(pi<0||ri<0)return{items,skipped:data.length,errors:[`CSV header needs principal/user and role/policy columns (found: ${head.join(', ')||'none'}); ${data.length} row(s) skipped.`],total:data.length};
  data.forEach((c,i)=>{const principal=(c[pi]||'').trim(),role=(c[ri]||'').trim();
    if(!principal||!role){skipped++;errors.push(`Row ${i+2} skipped: missing principal or role`);return}
    items.push(mkGrant(principal,role,li>=0?knownDate(c[li]):undefined,opts))});
  return{items:dedupeGrants(items),skipped,errors,total:data.length};
}
export function parseGrants(text:string,opts:ImportOpts={}):Grant[]{return parseGrantsReport(text,opts).items}
export function dedupeGrants(grants:Grant[]):Grant[]{const seen=new Map<string,Grant>();
  for(const g of grants){const k=`${g.principal.toLowerCase()}|${g.role.toLowerCase()}`;if(!seen.has(k))seen.set(k,g)}return[...seen.values()]}
export function updateGrant(list:Grant[],id:string,patch:Partial<Grant>):Grant[]{
  return list.map(g=>g.id===id?{...g,...patch,id:g.id,lastActive:patch.lastActive!==undefined?knownDate(patch.lastActive):g.lastActive}:g)}
export function diffGrants(before:Grant[],after:Grant[],now=new Date()){
  const key=(g:Grant)=>`${g.principal.toLowerCase()}|${g.role.toLowerCase()}`;
  const b=new Map(dedupeGrants(before).map(g=>[key(g),g])),a=new Map(dedupeGrants(after).map(g=>[key(g),g]));
  const added=[...a.values()].filter(g=>!b.has(key(g))),removed=[...b.values()].filter(g=>!a.has(key(g)));
  const dormant=[...a.values()].filter(g=>g.lastActive&&!isNaN(Date.parse(g.lastActive))&&(now.getTime()-Date.parse(g.lastActive))>90*864e5);
  // Unknown last-activity is unknown — never dormant, never "active".
  const dormantUnknown=[...a.values()].filter(g=>!g.lastActive||isNaN(Date.parse(g.lastActive)));
  const adminAdded=added.filter(g=>ADMIN.test(g.role));
  return{added,removed,dormant,dormantUnknown,adminAdded};
}

export function guardCsv(v:string){return /^[=+\-@]/.test(v)?`'${v}`:v}
export function exportCsv(events:IamEvent[],finds:Finding[],findingState:Record<string,FindingState>={}){
  // Real events only: sample rows never enter an export unlabelled (excluded).
  const real=events.filter(e=>!e.sample);
  const rows=[['provider','time','actor','action','target','severity','finding','status','note','source','imported_at']];
  for(const e of real){const f=finds.filter(x=>x.eventId===e.id&&!x.sample);
    rows.push([e.provider,e.time||'unknown',e.actor||'unknown',e.action,e.target||'unknown',
      f.map(x=>x.severity).join(';'),f.map(x=>x.title).join('; '),
      f.map(x=>findingState[`${x.eventId}|${x.title}`]?.status||'open').join(';'),
      f.map(x=>findingState[`${x.eventId}|${x.title}`]?.note||'').join('; '),
      e.source||'unknown',e.importedAt||'unknown'])}
  return rows.map(r=>r.map(c=>`"${guardCsv(redactText(s(c))).replace(/"/g,'""')}"`).join(',')).join('\n');
}

// ---------- State: sample separation, purge, persistence, backup ----------
const iso=(h:number)=>new Date(Date.now()-h*36e5).toISOString();
export const SAMPLE_CLOUDTRAIL=JSON.stringify({Records:[
 {eventTime:iso(2),eventName:'AttachUserPolicy',userIdentity:{arn:'arn:aws:iam::123456789012:user/ops-lead'},requestParameters:{userName:'contractor-ravi',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}},
 {eventTime:iso(5),eventName:'CreateAccessKey',userIdentity:{arn:'arn:aws:iam::123456789012:user/dev-ana'},requestParameters:{userName:'svc-backup'}},
 {eventTime:iso(26),eventName:'PutBucketPolicy',userIdentity:{arn:'arn:aws:iam::123456789012:user/dev-ana'},requestParameters:{bucketName:'reports',bucketPolicy:'{"Principal":"*","Action":"s3:GetObject"}'}},
 {eventTime:iso(50),eventName:'DetachUserPolicy',userIdentity:{arn:'arn:aws:iam::123456789012:user/ops-lead'},requestParameters:{userName:'former-intern',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}}
]},null,2);
const day=(d:number)=>new Date(Date.now()-d*864e5).toISOString().slice(0,10);
export const SAMPLE_BEFORE=`principal,role,lastActive\nana@company.com,roles/viewer,${day(2)}\nravi@agency.com,roles/viewer,${day(140)}`;
export const SAMPLE_AFTER=`principal,role,lastActive\nana@company.com,roles/viewer,${day(2)}\nravi@agency.com,roles/owner,${day(140)}\nnew-hire@company.com,roles/editor,${day(0)}`;
export function sampleState():AuditState{
  const o={sample:true,source:'SAMPLE',importedAt:new Date().toISOString()};
  return{events:parseLogs(SAMPLE_CLOUDTRAIL,o),before:parseGrants(SAMPLE_BEFORE,o),after:parseGrants(SAMPLE_AFTER,o),
    hasReal:false,findingState:{}};
}
// First real import/add purges ALL sample data (events + both snapshot sides),
// so no sample diff can linger in Scope cards.
export function purgeSample(state:AuditState):AuditState{
  if(state.hasReal)return state;
  return{events:[],before:[],after:[],hasReal:true,findingState:{}};
}
export function applyLogImport(state:AuditState,report:ParseReport<IamEvent>,source:string):{state:AuditState;info:ImportInfo}{
  const base=purgeSample(state);
  const {events,added,duplicates}=dedupeEvents(base.events.filter(e=>!e.sample),report.items.filter(e=>!e.sample));
  const info:ImportInfo={source,importedAt:new Date().toISOString(),imported:added,duplicates,skipped:report.skipped,errors:report.errors};
  return{state:{...base,events,lastImport:info},info};
}
export function applySnapshotImport(state:AuditState,side:'before'|'after',report:ParseReport<Grant>,source:string):{state:AuditState;info:ImportInfo}{
  const base=purgeSample(state);
  const info:ImportInfo={source,importedAt:new Date().toISOString(),imported:report.items.length,duplicates:0,skipped:report.skipped,errors:report.errors};
  return{state:{...base,[side]:dedupeGrants(report.items.filter(g=>!g.sample)),lastImport:info},info};
}
export function applyManualGrant(state:AuditState,side:'before'|'after',principal:string,role:string):AuditState{
  const base=purgeSample(state);
  const g=mkGrant(principal,role,undefined,{source:'manual add'});
  return{...base,[side]:dedupeGrants([...base[side].filter(x=>!x.sample),g])};
}
export const STORAGE_KEY='grantscope-v0.2.0-state';
export function serializeState(state:AuditState):string{return JSON.stringify(stripSecrets(state))}
export function deserializeState(raw:string|null):AuditState{
  if(!raw)return sampleState();
  try{const j=stripSecrets(JSON.parse(raw));
    if(!j||!Array.isArray(j.events)||!Array.isArray(j.before)||!Array.isArray(j.after))return sampleState();
    const clean=(rows:any[])=>rows.map((r:any)=>({...r,detail:r.detail?redactText(r.detail):r.detail,note:r.note?redactText(r.note):r.note}));
    return{events:clean(j.events),before:clean(j.before),after:clean(j.after),hasReal:!!j.hasReal,
      findingState:j.findingState&&typeof j.findingState==='object'?j.findingState:{},lastImport:j.lastImport};
  }catch{return sampleState()}
}
export interface StorageLike{getItem(k:string):string|null;setItem(k:string,v:string):void}
export function loadState(storage:StorageLike):AuditState{try{return deserializeState(storage.getItem(STORAGE_KEY))}catch{return sampleState()}}
export function saveState(storage:StorageLike,state:AuditState){try{storage.setItem(STORAGE_KEY,serializeState(state))}catch{}}
export function exportBackup(state:AuditState):string{
  return JSON.stringify({app:'grantscope',version:VERSION,exportedAt:new Date().toISOString(),
    state:stripSecrets(state)},null,2);
}
export function importBackup(text:string):AuditState{
  let j:any;try{j=JSON.parse(text)}catch{throw new Error('Backup is not valid JSON.')}
  if(j?.app!=='grantscope'||!j.state)throw new Error('Not a GrantScope backup file.');
  const st=deserializeState(JSON.stringify(j.state));
  // Re-dedupe on restore; secrets stripped by deserializeState.
  return{...st,events:dedupeEvents([],st.events).events,before:dedupeGrants(st.before),after:dedupeGrants(st.after)};
}
