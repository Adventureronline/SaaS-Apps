import {describe,it,expect} from 'vitest';
import {parseLogs,findings,parseGrants,diffGrants,exportCsv,SAMPLE_CLOUDTRAIL,SAMPLE_BEFORE,SAMPLE_AFTER} from './lib';
describe('GrantScope',()=>{
 it('parses CloudTrail and flags admin+public',()=>{const ev=parseLogs(SAMPLE_CLOUDTRAIL);expect(ev).toHaveLength(4);expect(ev[0].provider).toBe('AWS');const f=findings(ev);expect(f.filter(x=>x.severity==='HIGH').length).toBeGreaterThanOrEqual(3)});
 it('parses GCP protoPayload',()=>{const ev=parseLogs(JSON.stringify([{timestamp:'2026-12-26T10:00:00Z',protoPayload:{methodName:'SetIamPolicy',authenticationInfo:{principalEmail:'a@co.com'},resourceName:'projects/x',request:{policy:{bindings:[{role:'roles/owner',members:['user:ravi@agency.com']}]}}}}]));expect(ev[0].provider).toBe('GCP');expect(findings(ev)[0].severity).toBe('HIGH')});
 it('parses Azure activity log',()=>{const ev=parseLogs(JSON.stringify({value:[{eventTimestamp:'2026-12-26T10:00:00Z',caller:'admin@co.com',operationName:{value:'Microsoft.Authorization/roleAssignments/write'},resourceId:'/subscriptions/x',properties:{role:'Owner'}}]}));expect(ev[0].provider).toBe('Azure');expect(findings(ev).length).toBeGreaterThan(0)});
 it('parses CSV and diffs snapshots dormant admin',()=>{const ev=parseLogs('time,actor,action,target\n2026-12-26,ana,AttachUserPolicy,ravi');expect(ev).toHaveLength(1);const d=diffGrants(parseGrants(SAMPLE_BEFORE),parseGrants(SAMPLE_AFTER));expect(d.adminAdded).toHaveLength(1);expect(d.dormant).toHaveLength(1);expect(d.added).toHaveLength(2)});
 it('export guards formulas',()=>{const ev=parseLogs('time,actor,action,target\n2026-12-26,=cmd,AttachUserPolicy,ravi');expect(exportCsv(ev,findings(ev))).toContain("'=cmd")});
});
import {parseLogsReport,parseGrantsReport,realFindings,sampleState,applyLogImport,applySnapshotImport,
 exportBackup,importBackup,loadState,saveState,updateGrant,isRemoval,VERSION} from './lib';
const ct=(eventName:string,rp:any)=>JSON.stringify({Records:[{eventTime:'2027-01-01T10:00:00Z',eventName,
 userIdentity:{arn:'arn:aws:iam::1:user/ops'},requestParameters:rp}]});
describe('GrantScope v0.2.0 hostile',()=>{
 it('version is 0.2.0',()=>expect(VERSION).toBe('0.2.0'));
 it.each([
  ['DetachUserPolicy',{userName:'ravi',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}],
  ['DetachRolePolicy',{roleName:'svc',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}],
  ['DetachGroupPolicy',{groupName:'Administrators',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}],
  ['RemoveUserFromGroup',{userName:'ravi',groupName:'Administrators'}],
  ['DeleteRole',{roleName:'Owner'}],
  ['DeleteUserPolicy',{userName:'ravi',policyName:'AdministratorAccess'}],
  ['RevokeSecurityGroupIngress',{groupName:'Owner'}],
 ])('%s of admin is LOW removal, never HIGH grant/escalation',(action,rp)=>{
   const f=findings(parseLogs(ct(action,rp)));
   expect(f.filter(x=>x.severity==='HIGH')).toHaveLength(0);
   expect(f).toHaveLength(1);expect(f[0].severity).toBe('LOW');expect(f[0].title).toMatch(/Access removed/);});
 it.each([
  ['AttachUserPolicy',{userName:'ravi',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}],
  ['AttachRolePolicy',{roleName:'svc',policyArn:'arn:aws:iam::aws:policy/AdministratorAccess'}],
  ['AddUserToGroup',{userName:'ravi',groupName:'Administrators'}],
 ])('inverse %s of admin still flags HIGH',(action,rp)=>{
   const f=findings(parseLogs(ct(action,rp)));
   expect(f.some(x=>x.severity==='HIGH'&&/Admin-level grant/.test(x.title))).toBe(true);});
 it('Azure Owner roleAssignments/delete is removal; /write is HIGH',()=>{
   const mk=(op:string)=>JSON.stringify({value:[{eventTimestamp:'2027-01-01T10:00:00Z',caller:'a@co.com',
     operationName:{value:op},resourceId:'/subscriptions/x',properties:{role:'Owner'}}]});
   expect(findings(parseLogs(mk('Microsoft.Authorization/roleAssignments/delete'))).filter(f=>f.severity==='HIGH')).toHaveLength(0);
   expect(findings(parseLogs(mk('Microsoft.Authorization/roleAssignments/write'))).some(f=>f.severity==='HIGH')).toBe(true);});
 it('GCP Owner binding REMOVE is removal; ADD flags HIGH',()=>{
   const mk=(a:string)=>JSON.stringify([{timestamp:'2027-01-01T10:00:00Z',protoPayload:{methodName:'SetIamPolicy',
     authenticationInfo:{principalEmail:'a@co.com'},resourceName:'projects/x',
     request:{policyDelta:{bindingDeltas:[{action:a,role:'roles/owner',member:'user:ravi@co.com'}]}}}}]);
   expect(findings(parseLogs(mk('REMOVE'))).filter(f=>f.severity==='HIGH')).toHaveLength(0);
   expect(findings(parseLogs(mk('ADD'))).some(f=>f.severity==='HIGH')).toBe(true);
   expect(isRemoval('SetIamPolicy','{"action":"REMOVE"}')).toBe(true);});
 it('detaching a public policy does not flag public-principal HIGH',()=>{
   const f=findings(parseLogs(ct('DetachUserPolicy',{userName:'x',policyArn:'p',policyDocument:'{"Principal":"*"}'})));
   expect(f.filter(x=>x.severity==='HIGH')).toHaveLength(0);});
 it('first real log import purges sample incl. sample diff',()=>{
   const st=sampleState();expect(st.before.some(g=>g.sample)).toBe(true);
   const {state}=applyLogImport(st,parseLogsReport(ct('AttachUserPolicy',{userName:'a',policyArn:'ReadOnlyAccess'}),{source:'file:x.json'}),'file:x.json');
   expect(state.events.every(e=>!e.sample)).toBe(true);
   expect(state.before).toHaveLength(0);expect(state.after).toHaveLength(0);
   expect(diffGrants(state.before,state.after).adminAdded).toHaveLength(0);});
 it('first real snapshot import purges sample events and other side',()=>{
   const {state}=applySnapshotImport(sampleState(),'after',
     parseGrantsReport('principal,role\na@co.com,roles/viewer',{source:'paste'}),'paste');
   expect(state.events).toHaveLength(0);expect(state.before).toHaveLength(0);
   expect(state.after).toHaveLength(1);expect(state.after[0].sample).toBeFalsy();});
 it('sample findings labelled, excluded from totals and export',()=>{
   const st=sampleState();expect(realFindings(st.events)).toHaveLength(0);
   expect(findings(st.events).every(f=>f.sample)).toBe(true);
   const csv=exportCsv(st.events,findings(st.events));
   expect(csv).not.toMatch(/contractor-ravi|SAMPLE/);expect(csv.trim().split('\n')).toHaveLength(1);});
 it('dedupe: re-importing same export adds nothing',()=>{
   const text=ct('AttachUserPolicy',{userName:'a',policyArn:'ReadOnlyAccess'});
   const first=applyLogImport(sampleState(),parseLogsReport(text,{source:'f'}),'f');
   const second=applyLogImport(first.state,parseLogsReport(text,{source:'f'}),'f');
   expect(first.info.imported).toBe(1);expect(second.info.imported).toBe(0);
   expect(second.info.duplicates).toBe(1);expect(second.state.events).toHaveLength(1);});
 it('parse failures counted, never silently vanish',()=>{
   const bad=parseLogsReport(JSON.stringify({Records:[{eventName:'AttachUserPolicy'},null,{eventTime:'x'}]}));
   expect(bad.items).toHaveLength(1);expect(bad.skipped).toBe(2);expect(bad.errors).toHaveLength(2);
   const csv=parseLogsReport('time,actor,action,target\n2027-01-01,ana,,ravi\n2027-01-01,ana,AttachUserPolicy,ravi');
   expect(csv.items).toHaveLength(1);expect(csv.skipped).toBe(1);
   expect(parseLogsReport('{not json').skipped).toBe(1);
   const g=parseGrantsReport('principal,role\na@co.com,\n,roles/viewer\nb@co.com,roles/viewer');
   expect(g.items).toHaveLength(1);expect(g.skipped).toBe(2);});
 it('credential report: dormant from latest date, unknown dates never dormant',()=>{
   const head='user,arn,user_creation_time,password_enabled,password_last_used,mfa_active,access_key_1_active,access_key_1_last_used_date,access_key_2_active,access_key_2_last_used_date';
   const old=new Date(Date.now()-200*864e5).toISOString(),recent=new Date(Date.now()-2*864e5).toISOString();
   const csv=[head,
     `<root_account>,arn:aws:iam::1:root,2020-01-01T00:00:00Z,true,${recent},true,false,N/A,false,N/A`,
     `dormant-user,arn:x,2020-01-01T00:00:00Z,true,${old},false,true,${old},false,N/A`,
     `key-active,arn:x,2020-01-01T00:00:00Z,true,${old},true,true,${recent},false,N/A`,
     `no-dates,arn:x,2020-01-01T00:00:00Z,false,no_information,false,false,N/A,false,N/A`,
     `,arn:x,2020-01-01T00:00:00Z,false,N/A,false,false,N/A,false,N/A`].join('\n');
   const r=parseGrantsReport(csv,{source:'file:credential-report.csv'});
   expect(r.items).toHaveLength(4);expect(r.skipped).toBe(1);
   const d=diffGrants([],r.items);
   expect(d.dormant.map(g=>g.principal)).toEqual(['dormant-user']);
   expect(d.dormantUnknown.map(g=>g.principal)).toEqual(['no-dates']);
   expect(r.items[0].role).toMatch(/root \(full account access\)/);
   expect(d.adminAdded.map(g=>g.principal)).toEqual(['<root_account>']);
   expect(r.items[1].source).toBe('file:credential-report.csv');expect(r.items[1].importedAt).toBeTruthy();});
 it('get-account-authorization-details: users/groups/roles/policies + admin docs',()=>{
   const doc=encodeURIComponent(JSON.stringify({Statement:[{Effect:'Allow',Action:'*',Resource:'*'}]}));
   const r=parseGrantsReport(JSON.stringify({
     UserDetailList:[{UserName:'ravi',AttachedManagedPolicies:[{PolicyName:'AdministratorAccess',PolicyArn:'arn:p'}],GroupList:['Admins'],UserPolicyList:[]}],
     GroupDetailList:[{GroupName:'Admins',AttachedManagedPolicies:[{PolicyName:'ReadOnlyAccess'}]}],
     RoleDetailList:[{RoleName:'deploy',AttachedManagedPolicies:[],RolePolicyList:[{PolicyName:'inline-admin',PolicyDocument:doc}]}],
     Policies:[{PolicyName:'CustomAdmin',AttachmentCount:1,PolicyVersionList:[{IsDefaultVersion:true,Document:doc}]},
               {PolicyName:'CustomRead',AttachmentCount:0,PolicyVersionList:[{IsDefaultVersion:true,Document:JSON.stringify({Statement:[{Effect:'Allow',Action:'s3:GetObject',Resource:'*'}]})}]}],
   }),{source:'file:gaad.json'});
   const roles=r.items.map(g=>`${g.principal}|${g.role}`);
   expect(roles).toContain('ravi|AdministratorAccess');expect(roles).toContain('ravi|group:Admins');
   expect(roles).toContain('group:Admins|ReadOnlyAccess');
   expect(roles.some(x=>x.startsWith('role:deploy|inline:inline-admin (full-admin'))).toBe(true);
   expect(roles).toContain('policy:CustomAdmin|full-admin policy (Action * on *)');
   const d=diffGrants([],r.items);
   expect(d.adminAdded.length).toBeGreaterThanOrEqual(3);
   expect(d.dormant).toHaveLength(0);expect(d.dormantUnknown.length).toBe(r.items.length);});
 it('backup export/restore round-trips and strips secrets',()=>{
   const {state}=applyLogImport(sampleState(),parseLogsReport(ct('CreateAccessKey',
     {userName:'svc',secretAccessKey:'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',accessKeyId:'AKIAIOSFODNN7EXAMPLE'}),{source:'f'}),'f');
   expect(state.events[0].detail).not.toMatch(/wJalr|AKIAIOSFODNN7EXAMPLE/);
   const withFinding={...state,findingState:{'k|t':{status:'acknowledged' as const,note:'ticket 7'}}};
   const backup=exportBackup(withFinding);
   expect(backup).not.toMatch(/wJalr|AKIAIOSFODNN7EXAMPLE|secretAccessKey/);
   const restored=importBackup(backup);
   expect(restored.events).toEqual(withFinding.events);
   expect(restored.findingState).toEqual(withFinding.findingState);
   expect(restored.hasReal).toBe(true);
   expect(()=>importBackup('{"app":"other"}')).toThrow(/Not a GrantScope backup/);});
 it('persistence round-trip via storage; corrupt data falls back to sample',()=>{
   const store=new Map<string,string>();
   const storage={getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>{store.set(k,v)}};
   const {state}=applySnapshotImport(sampleState(),'before',parseGrantsReport('principal,role\na@co.com,roles/owner'),'paste');
   saveState(storage,state);const loaded=loadState(storage);
   expect(loaded.before).toEqual(state.before);expect(loaded.hasReal).toBe(true);
   store.set([...store.keys()][0],'{corrupt');
   expect(loadState(storage).hasReal).toBe(false);});
 it('edit-in-place keeps grant id, note/status persist in state',()=>{
   const g=parseGrants('principal,role\na@co.com,roles/viewer')[0];
   const edited=updateGrant([g],g.id,{role:'roles/editor',note:'promoted',status:'acknowledged',lastActive:'2027-01-01'});
   expect(edited[0].id).toBe(g.id);expect(edited[0].role).toBe('roles/editor');
   expect(edited[0].note).toBe('promoted');expect(edited[0].status).toBe('acknowledged');
   expect(updateGrant(edited,g.id,{lastActive:'N/A'})[0].lastActive).toBeUndefined();});
});
