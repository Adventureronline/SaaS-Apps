export type Provider='AWS'|'GCP'|'Azure'|'CSV';
export interface IamEvent{id:string;provider:Provider;time:string;actor:string;action:string;target:string;detail:string}
export interface Finding{severity:'HIGH'|'MEDIUM'|'LOW';title:string;eventId:string;why:string}
export interface Grant{principal:string;role:string;lastActive?:string}
const uid=()=>Math.random().toString(36).slice(2,9);
const s=(v:any)=>v==null?'':String(v);
export function splitCsv(line:string){const out:string[]=[];let cur='',q=false;for(let i=0;i<line.length;i++){const ch=line[i];if(ch==='"'){if(q&&line[i+1]==='"'){cur+='"';i++}else q=!q}else if(ch===','&&!q){out.push(cur);cur=''}else cur+=ch}out.push(cur);return out}
export function parseLogs(text:string):IamEvent[]{
  const t=text.trim(); if(!t) return [];
  try{const j=JSON.parse(t);
    if(Array.isArray(j?.Records)) return j.Records.map((r:any)=>({id:uid(),provider:'AWS' as Provider,time:s(r.eventTime),actor:s(r.userIdentity?.arn||r.userIdentity?.userName||r.userIdentity?.type),action:s(r.eventName),target:s(r.requestParameters?.userName||r.requestParameters?.roleName||r.requestParameters?.policyArn||r.resources?.[0]?.ARN),detail:JSON.stringify(r.requestParameters||{})}));
    const arr=Array.isArray(j)?j:(j.entries||j.value||[]);
    if(arr.length&&arr[0]?.protoPayload) return arr.map((r:any)=>{const p=r.protoPayload;return{id:uid(),provider:'GCP' as Provider,time:s(r.timestamp),actor:s(p.authenticationInfo?.principalEmail),action:s(p.methodName),target:s(p.resourceName),detail:JSON.stringify(p.request||p.serviceData||{})}});
    if(arr.length&&(arr[0]?.operationName||arr[0]?.caller)) return arr.map((r:any)=>({id:uid(),provider:'Azure' as Provider,time:s(r.eventTimestamp||r.time),actor:s(r.caller),action:s(r.operationName?.value||r.operationName),target:s(r.resourceId||r.properties?.target||''),detail:JSON.stringify(r.properties||r.authorization||{})}));
    if(arr.length) return arr.map((r:any)=>({id:uid(),provider:'CSV' as Provider,time:s(r.time||r.timestamp||r.eventTime),actor:s(r.actor||r.caller||r.principal),action:s(r.action||r.eventName||r.method),target:s(r.target||r.resource),detail:JSON.stringify(r)}));
  }catch{}
  const lines=t.split(/\r?\n/).filter(Boolean); if(lines.length<2)return[];
  const head=splitCsv(lines[0]).map(h=>h.trim().toLowerCase());
  const idx=(names:string[])=>head.findIndex(h=>names.includes(h));
  const ti=idx(['time','timestamp','eventtime','event_time']),ai=idx(['actor','caller','principal','user','arn']),ac=idx(['action','eventname','event_name','method','operation']),ta=idx(['target','resource','resourceid']),pr=idx(['provider','cloud']);
  return lines.slice(1).map(l=>{const c=splitCsv(l);return{id:uid(),provider:(pr>=0&&/gcp|google/i.test(c[pr])?'GCP':pr>=0&&/azure/i.test(c[pr])?'Azure':pr>=0&&/aws/i.test(c[pr])?'AWS':'CSV') as Provider,time:ti>=0?c[ti]:'',actor:ai>=0?c[ai]:'',action:ac>=0?c[ac]:'',target:ta>=0?c[ta]:'',detail:l}});
}
const ADMIN=/AdministratorAccess|roles\/owner|\"Owner\"|Global Administrator|PowerUserAccess/i;
const ESCALATE=/AttachUserPolicy|AttachRolePolicy|PutUserPolicy|CreatePolicyVersion|SetDefaultPolicyVersion|PassRole|CreateAccessKey|UpdateAssumeRolePolicy|iam\.serviceAccounts\.actAs|setIamPolicy|roleAssignments\/write/i;
const PUBLIC=/Principal\\?"\s*:\s*\\?"\*|allUsers|allAuthenticatedUsers/i;
export function findings(events:IamEvent[]):Finding[]{
  const out:Finding[]=[];
  for(const e of events){const blob=`${e.action} ${e.target} ${e.detail}`;
    if(ADMIN.test(blob))out.push({severity:'HIGH',title:`Admin-level grant: ${e.action}`,eventId:e.id,why:`${e.actor||'Unknown actor'} touched admin-level access on ${e.target||'target'} — verify ticket + expiry.`});
    else if(ESCALATE.test(e.action))out.push({severity:'HIGH',title:`Privilege-escalation path: ${e.action}`,eventId:e.id,why:'This action can gain broader permissions than the actor holds.'});
    if(PUBLIC.test(blob))out.push({severity:'HIGH',title:'Public principal in policy',eventId:e.id,why:'Policy grants to * / allUsers — anyone may qualify.'});
    if(/CreateAccessKey/i.test(e.action)&&e.target&&e.actor&&!e.actor.includes(e.target))out.push({severity:'MEDIUM',title:'Access key created for another principal',eventId:e.id,why:'Credential creation for someone else is a persistence risk.'});
    if(/Delete|Remove|Detach/i.test(e.action))out.push({severity:'LOW',title:`Access removed: ${e.action}`,eventId:e.id,why:'Confirm planned, not covering tracks.'});
  }
  const rank={HIGH:0,MEDIUM:1,LOW:2};return out.sort((a,b)=>rank[a.severity]-rank[b.severity]);
}
export function parseGrants(text:string):Grant[]{
  const t=text.trim();if(!t)return[];
  try{const j=JSON.parse(t);const arr=Array.isArray(j)?j:(j.grants||[]);return arr.map((r:any)=>({principal:s(r.principal||r.user||r.email),role:s(r.role||r.policy||r.access),lastActive:s(r.lastActive||r.last_active||r.lastLogin)||undefined})).filter((g:Grant)=>g.principal&&g.role)}catch{}
  const lines=t.split(/\r?\n/).filter(Boolean);const head=splitCsv(lines[0]).map(h=>h.trim().toLowerCase());
  const pi=head.findIndex(h=>['principal','user','email'].includes(h)),ri=head.findIndex(h=>['role','policy','access'].includes(h)),li=head.findIndex(h=>['lastactive','last_active','lastlogin','last_login'].includes(h));
  if(pi<0||ri<0)return[];
  return lines.slice(1).map(l=>{const c=splitCsv(l);return{principal:c[pi],role:c[ri],lastActive:li>=0?c[li]:undefined}}).filter(g=>g.principal&&g.role);
}
export function diffGrants(before:Grant[],after:Grant[],now=new Date()){
  const key=(g:Grant)=>`${g.principal.toLowerCase()}|${g.role.toLowerCase()}`;
  const b=new Map(before.map(g=>[key(g),g])),a=new Map(after.map(g=>[key(g),g]));
  const added=[...a.values()].filter(g=>!b.has(key(g))),removed=[...b.values()].filter(g=>!a.has(key(g)));
  const dormant=after.filter(g=>g.lastActive&&!isNaN(Date.parse(g.lastActive))&&(now.getTime()-Date.parse(g.lastActive))>90*864e5);
  const adminAdded=added.filter(g=>ADMIN.test(g.role));
  return{added,removed,dormant,adminAdded};
}
export function guardCsv(v:string){return /^[=+\-@]/.test(v)?`'${v}`:v}
export function exportCsv(events:IamEvent[],finds:Finding[]){
  const rows=[['provider','time','actor','action','target','severity','finding']];
  for(const e of events){const f=finds.filter(x=>x.eventId===e.id);rows.push([e.provider,e.time,e.actor,e.action,e.target,f.map(x=>x.severity).join(';'),f.map(x=>x.title).join('; ')])}
  return rows.map(r=>r.map(c=>`"${guardCsv(s(c)).replace(/"/g,'""')}"`).join(',')).join('\n');
}
const iso=(h:number)=>new Date(Date.now()-h*36e5).toISOString();
export const SAMPLE_CLOUDTRAIL=JSON.stringify({Records:[
 {eventTime:iso(2),eventName:'AttachUserPolicy',userIdentity:{arn:'arn:aws:iam::123456789012:user/ops-lead'},requestParameters:{userName:'contractor-ravi',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}},
 {eventTime:iso(5),eventName:'CreateAccessKey',userIdentity:{arn:'arn:aws:iam::123456789012:user/dev-ana'},requestParameters:{userName:'svc-backup'}},
 {eventTime:iso(26),eventName:'PutBucketPolicy',userIdentity:{arn:'arn:aws:iam::123456789012:user/dev-ana'},requestParameters:{bucketName:'reports',bucketPolicy:'{"Principal":"*","Action":"s3:GetObject"}'}},
 {eventTime:iso(50),eventName:'DetachUserPolicy',userIdentity:{arn:'arn:aws:iam::123456789012:user/ops-lead'},requestParameters:{userName:'former-intern',policyArn:'arn:aws:iam::aws:policy/ReadOnlyAccess'}}
]},null,2);
const day=(d:number)=>new Date(Date.now()-d*864e5).toISOString().slice(0,10);
export const SAMPLE_BEFORE=`principal,role,lastActive\nana@company.com,roles/viewer,${day(2)}\nravi@agency.com,roles/viewer,${day(140)}`;
export const SAMPLE_AFTER=`principal,role,lastActive\nana@company.com,roles/viewer,${day(2)}\nravi@agency.com,roles/owner,${day(140)}\nnew-hire@company.com,roles/editor,${day(0)}`;
