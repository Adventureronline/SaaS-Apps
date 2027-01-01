import {describe,it,expect} from 'vitest'
import {parseImport,validateCred,census,findings,coverage,toCSV,toJSON,toICS,looksLikeSecret,isAdminScope,mergeCreds,editCred,sample,type Cred} from './lib'
const T='2027-01-01'
const mk=(p:Partial<Cred>):Cred=>({id:Math.random().toString(36).slice(2),name:'k',type:'api-key',owner:'priya',system:'AWS',env:'prod',scope:'read',created:'2026-01-01',expiry:'2027-06-01',lastUsed:'2026-12-30',shared:false,status:'active',...p})
// FAKE secret-shaped strings only — never real credentials.
const FAKE={stripe:'sk_live_FAKEFAKE1234',sk:'sk-FAKEFAKEFAKE12345678',gh:'ghp_FAKEFAKEFAKE1234567890',
 aws:'AKIAFAKEFAKEFAKEFAKE',hex:'0123456789abcdef0123456789abcdef',
 segmented:'FAKEsegment12345678-FAKEsegment87654321',pem:'-----BEGIN FAKE PRIVATE KEY-----'}
describe('CredCensus core',()=>{
 it('secret-value import row rejected, counted, not stored or exported',()=>{
  const csv=`name,type,owner,system,environment,scope\npayments-key,api-key,priya,Stripe,prod,charges\nleaked,api-key,priya,OpenAI,prod,${FAKE.sk}`
  const r=parseImport(csv);expect(r.rows.length).toBe(1);expect(r.secretRejected).toBe(1);expect(r.skipped).toBe(1)
  expect(toCSV(r.rows,T)).not.toContain('FAKE');expect(toJSON(r.rows)).not.toContain('FAKE')
 })
 it('secret patterns: sk_live, ghp_, AKIA, PEM, Bearer, hex, segmented; normal names pass',()=>{
  for(const s of [FAKE.stripe,FAKE.gh,FAKE.aws,FAKE.pem,FAKE.hex,FAKE.segmented,
   'Bearer FAKEFAKEFAKE12345678','sk_test_FAKEFAKE1234'])expect(looksLikeSecret(s),s).toBeTruthy()
  for(const s of ['payments-api-key-prod','service-account-credentials-rotation','AdministratorAccess',
   'bigquery.dataViewer','s3:GetObject','charges:write','123e4567-e89b-12d3-a456-426614174000',
   'arn:aws:s3:::my-bucket/*','*.example.com','console password, MFA NOT active'])
   expect(looksLikeSecret(s),s).toBeNull()
 })
 it('secret-named columns/fields refused in import, form and nested JSON',()=>{
  for(const col of ['password','api_key','access_token','secret','private_key','client_secret','token']){
   const r=parseImport(`name,type,owner,system,${col}\nk,api-key,priya,AWS,FAKEVALUE123`)
   expect(r.rows.length,col).toBe(0);expect(r.secretRejected,col).toBe(1)
  }
  expect(validateCred({name:'x',password:'FAKEVALUE123'}).secret).toBe(true)
  expect(validateCred({name:'x',api_key:'FAKEVALUE123'}).secret).toBe(true)
  expect(validateCred({name:'x',auth:{access_token:'FAKEVALUE123'}}).secret).toBe(true)
  // metadata lookalikes are not secrets
  expect(validateCred({name:'x',password_enabled:'true',password_last_used:'2026-01-01'}).cred).toBeTruthy()
  expect(validateCred({name:'x',private_key_id:'key-123'}).cred).toBeTruthy()
  expect(validateCred({name:'x',type:'password'}).cred).toBeTruthy()
 })
 it('secret-shaped value in ANY field refused (name/owner/scope/system)',()=>{
  for(const raw of [{name:FAKE.stripe},{name:'k',owner:FAKE.hex},{name:'k',scope:FAKE.segmented},
   {name:'k',system:FAKE.gh},{name:'k',owner:FAKE.aws}])
   expect(validateCred(raw).secret,JSON.stringify(raw)).toBe(true)
 })
 it('hostile stored secret-shaped value is redacted from exports and findings',()=>{
  const creds=[mk({name:'k',scope:FAKE.stripe})]
  expect(toCSV(creds,T)).not.toContain('FAKE');expect(toJSON(creds)).not.toContain('FAKE')
  expect(toICS(creds,T)).not.toContain('FAKE')
  expect(JSON.stringify(findings(creds,T))).not.toContain('FAKE')
 })
 it('impossible dates rejected, never rolled over; placeholders are unknown',()=>{
  const r=parseImport('name,expiry\nk,2026-02-31')
  expect(r.rows.length).toBe(0);expect(r.skipped).toBe(1);expect(r.errors[0]).toContain('Impossible date')
  expect(parseImport('name,expiry\nk,2026-13-01').rows.length).toBe(0)
  expect(parseImport('name,expiry\nk,2024-02-29').rows[0].expiry).toBe('2024-02-29')
  const na=parseImport('name,last_used\nk,N/A');expect(na.rows[0].lastUsed).toBe('')
  expect(validateCred({name:'k',expiry:'2026-02-31'}).error).toContain('Impossible')
 })
 it('non-admin is not admin; bare * is wildcard; resource/domain wildcards are not',()=>{
  for(const s of ['non-admin','not admin','no admin access','admin:false','read-only','s3:GetObject',
   'arn:aws:s3:::bucket/*','*.example.com','non-administrator'])expect(isAdminScope(s),s).toBe(false)
  for(const s of ['*','*:*','s3:*','admin','AdministratorAccess','root','full access','sysadmin'])
   expect(isAdminScope(s),s).toBe(true)
  expect(findings([mk({scope:'non-admin read'})],T).some(x=>x.rule==='admin-scope')).toBe(false)
 })
 it('unknown last-used is UNKNOWN, never unused; revoked excluded (inverse)',()=>{
  expect(findings([mk({lastUsed:''})],T).some(x=>x.rule==='unused')).toBe(false)
  expect(census([mk({lastUsed:''})]).unknownLastUsed).toBe(1)
  expect(findings([mk({lastUsed:'2026-01-01'})],T).some(x=>x.rule==='unused')).toBe(true)
  expect(findings([mk({scope:'AdministratorAccess',owner:'',status:'revoked',expiry:'2020-01-01'})],T).length).toBe(0)
 })
 it('expired yesterday flagged; expires tomorrow is expiring-soon, not expired',()=>{
  expect(findings([mk({expiry:'2026-12-31'})],T).map(x=>x.rule)).toContain('expired')
  const f=findings([mk({expiry:'2027-01-02'})],T).map(x=>x.rule)
  expect(f).toContain('expiring-soon');expect(f).not.toContain('expired')
 })
 it('hand-checked census counts + matrix',()=>{
  const creds=[mk({name:'a',owner:'priya',system:'AWS'}),mk({name:'b',owner:'priya',system:'Stripe'}),
   mk({name:'c',owner:'',system:'AWS',env:'dev'}),mk({name:'d',owner:'arun',system:'AWS',status:'revoked'})]
  const c=census(creds);expect(c.total).toBe(4);expect(c.active).toBe(3);expect(c.revoked).toBe(1)
  expect(c.byOwner).toContainEqual(['priya',2]);expect(c.byOwner).toContainEqual(['(ownerless)',1])
  expect(c.bySystem).toContainEqual(['AWS',2]);expect(c.byEnv).toContainEqual(['prod',2])
 })
 it('findings: ownerless/admin/shared/prod-no-expiry/duplicate/no-created with reasons',()=>{
  const creds=[mk({name:'dup',system:'AWS',owner:'',scope:'*',shared:true,expiry:'',created:''}),
               mk({name:'dup',system:'GCP'})]
  const rules=findings(creds,T).map(x=>x.rule)
  for(const r of ['ownerless','admin-scope','shared','prod-no-expiry','duplicate-name','no-created-date'])expect(rules).toContain(r)
  expect(findings(creds,T).every(x=>x.reason.length>20)).toBe(true)
 })
 it('coverage scaled by census: same proportions, same score, never saturates by size',()=>{
  // 1 cred, ownerless+admin: weights 15+15 at 100% share
  expect(coverage([mk({owner:'',scope:'admin'})],T).score).toBe(70)
  // 2 creds, 1 orphan (ownerless+admin+prod-no-expiry): (15+15+10)/2 = 20
  expect(coverage([mk({name:'a'}),mk({name:'b',owner:'',scope:'admin',expiry:''})],T).score).toBe(80)
  // 100 and 10,000 creds, all ownerless only: 100-15 = 85 at both sizes
  const many=(n:number)=>Array.from({length:n},(_,i)=>mk({name:'k'+i,owner:''}))
  expect(coverage(many(100),T).score).toBe(85)
  expect(coverage(many(10000),T).score).toBe(85)
  const cov=coverage(many(100),T)
  expect(cov.deductions[0]).toMatchObject({rule:'ownerless',count:100,per:15,share:100,points:15})
  expect(coverage([],T).score).toBeNull()
  expect(coverage([mk({})],T).score).toBe(100)
 })
 it('aliases + JSON import, bad rows skipped+counted',()=>{
  const r=parseImport(JSON.stringify({credentials:[
   {credential_name:'a',credential_type:'API Key',team:'devops',service:'GitHub',env:'production',permissions:'repo',expires_at:'2027-03-01',is_shared:'yes'},
   {type:'token'}]}))
  expect(r.rows.length).toBe(1);expect(r.skipped).toBe(1)
  expect(r.rows[0]).toMatchObject({name:'a',type:'api-key',owner:'devops',system:'GitHub',env:'prod',shared:true})
 })
 it('AWS IAM credential-report CSV -> metadata census rows',()=>{
  const head='user,arn,user_creation_time,password_enabled,password_last_used,mfa_active,access_key_1_active,access_key_1_last_rotated,access_key_1_last_used_date,access_key_2_active,access_key_2_last_rotated,cert_1_active'
  const csv=[head,
   'alice,arn:aws:iam::123456789012:user/alice,2025-01-01T00:00:00+00:00,true,2026-12-20T00:00:00+00:00,false,true,2026-01-01T00:00:00+00:00,2026-12-01T00:00:00+00:00,false,N/A,false',
   'bob,arn:aws:iam::123456789012:user/bob,2025-01-01T00:00:00+00:00,false,N/A,true,false,2025-06-01T00:00:00+00:00,N/A,false,N/A,false',
   'carol,arn:aws:iam::123456789012:user/carol,2025-01-01T00:00:00+00:00,false,N/A,false,false,N/A,N/A,false,N/A,false',
   '<root_account>,arn:aws:iam::123456789012:root,2020-01-01T00:00:00+00:00,true,2026-12-01T00:00:00+00:00,true,true,2026-01-01T00:00:00+00:00,2026-12-01T00:00:00+00:00,false,N/A,false'].join('\n')
  const r=parseImport(csv)
  expect(r.format).toBe('aws-iam-credential-report')
  expect(r.rows.length).toBe(5);expect(r.skipped).toBe(1);expect(r.secretRejected).toBe(0)
  const alicePw=r.rows.find(x=>x.name==='alice console password')!
  expect(alicePw).toMatchObject({type:'password',owner:'alice',system:'AWS IAM',env:'unknown',lastUsed:'2026-12-20'})
  expect(alicePw.scope).toContain('MFA NOT active')
  const bobKey=r.rows.find(x=>x.name==='bob access key 1')!
  expect(bobKey.lastUsed).toBe('');expect(bobKey.scope).toContain('inactive')
  expect(findings(r.rows,T).some(x=>x.rule==='unused'&&x.name.startsWith('bob'))).toBe(false)
  expect(findings(r.rows,T).some(x=>x.rule==='admin-scope'&&x.name.includes('root'))).toBe(true)
  expect(findings(r.rows,T).some(x=>x.rule==='prod-no-expiry')).toBe(false)
  // secret column smuggled into a report still refuses the row
  const evil=parseImport(head+',password\nalice,x,2025-01-01,true,N/A,true,false,N/A,N/A,false,N/A,false,FAKEVALUE123')
  expect(evil.secretRejected).toBe(1);expect(evil.rows.length).toBe(0)
 })
 it('GCP SA keys list JSON -> metadata, key id truncated; key file refused',()=>{
  const kid='0123456789abcdef0123456789abcdef01234567'
  const list=JSON.stringify({keys:[{name:`projects/demo/serviceAccounts/sa@demo.iam.gserviceaccount.com/keys/${kid}`,
   validAfterTime:'2026-01-01T00:00:00Z',validBeforeTime:'2027-06-01T00:00:00Z',keyType:'USER_MANAGED',keyAlgorithm:'KEY_ALG_RSA_2048'}]})
  const r=parseImport(list)
  expect(r.format).toBe('gcp-service-account-keys');expect(r.rows.length).toBe(1)
  expect(r.rows[0]).toMatchObject({type:'service-account',system:'GCP IAM',created:'2026-01-01',expiry:'2027-06-01',lastUsed:''})
  expect(r.rows[0].name).toContain('…01234567')
  expect(JSON.stringify(r.rows)).not.toContain(kid)
  const keyFile=JSON.stringify({type:'service_account',project_id:'demo',private_key_id:kid,
   private_key:FAKE.pem,client_email:'sa@demo.iam.gserviceaccount.com'})
  const refused=parseImport(keyFile)
  expect(refused.rows.length).toBe(0);expect(refused.secretRejected).toBe(1)
  const redacted=parseImport(JSON.stringify({type:'service_account',project_id:'demo',private_key_id:kid,
   client_email:'sa@demo.iam.gserviceaccount.com'}))
  expect(redacted.rows.length).toBe(1);expect(JSON.stringify(redacted.rows)).not.toContain(kid)
 })
 it('edit in place remediates owner/expiry; secret edit refused, original kept',()=>{
  const creds=[mk({id:'a1',owner:'',expiry:'2020-01-01'})]
  const before=findings(creds,T).map(x=>x.rule)
  expect(before).toContain('ownerless');expect(before).toContain('expired')
  const r=editCred(creds,'a1',{name:'k',type:'api-key',owner:'priya',system:'AWS',env:'prod',scope:'read',created:'2026-01-01',expiry:'2027-06-01',lastUsed:'2026-12-30'})
  expect(r.creds![0]).toMatchObject({id:'a1',owner:'priya',expiry:'2027-06-01'})
  expect(findings(r.creds!,T).length).toBe(0)
  expect(editCred(creds,'a1',{name:'k',scope:FAKE.stripe}).secret).toBe(true)
  expect(editCred(creds,'missing',{name:'k'}).error).toBeTruthy()
 })
 it('dedupe/upsert re-import; same name on another system kept',()=>{
  const first=parseImport('name,owner,system,environment\nk,,AWS,prod').rows
  const again=parseImport('name,owner,system,environment\nk,priya,AWS,prod\nk,priya,GCP,prod').rows
  const m=mergeCreds(first,again)
  expect(m.creds.length).toBe(2);expect(m.updated).toBe(1);expect(m.added).toBe(1)
  expect(m.creds.find(x=>x.system==='AWS')!.owner).toBe('priya')
  expect(m.creds.find(x=>x.system==='AWS')!.id).toBe(first[0].id)
 })
 it('sample labelled in data+exports, purged on first real, never mixes',()=>{
  const s=sample();expect(s.every(x=>x.sample)).toBe(true)
  expect(toCSV(s,T)).toContain('SAMPLE');expect(JSON.parse(toJSON(s)).sample).toBe(true)
  expect(toCSV([mk({})],T)).not.toContain('SAMPLE');expect(JSON.parse(toJSON([mk({})])).sample).toBe(false)
  const real=parseImport('name,owner,system\nreal-key,priya,AWS').rows
  const purged=mergeCreds(s,real)
  expect(purged.purgedSample).toBe(s.length);expect(purged.creds.length).toBe(1);expect(purged.creds[0].sample).toBeFalsy()
  const dropped=mergeCreds(real,s)
  expect(dropped.droppedSample).toBe(s.length);expect(dropped.creds.length).toBe(1)
  const restored=mergeCreds([],sample())
  expect(restored.added).toBe(s.length);expect(restored.creds.every(x=>x.sample)).toBe(true)
 })
 it('backup restore round-trip (JSON and CSV), sample flag preserved',()=>{
  const creds=[mk({name:'a',owner:'priya'}),mk({name:'b',owner:'',system:'GCP',env:'dev',shared:true})]
  const back=parseImport(toJSON(creds))
  expect(back.skipped).toBe(0);expect(back.rows.length).toBe(2)
  expect(back.rows.map(x=>x.name).sort()).toEqual(['a','b'])
  expect(back.rows.find(x=>x.name==='b')).toMatchObject({system:'GCP',env:'dev',shared:true})
  const csvBack=parseImport(toCSV(creds,T))
  expect(csvBack.rows.length).toBe(2);expect(csvBack.rows.find(x=>x.name==='b')!.shared).toBe(true)
  const sampleBack=parseImport(toJSON(sample()))
  expect(sampleBack.rows.every(x=>x.sample)).toBe(true)
  // restoring a backup over itself dedupes instead of doubling
  expect(mergeCreds(creds,back.rows).creds.length).toBe(2)
 })
 it('CSV export formula-guarded; ICS expiry events, revoked excluded, sample labelled',()=>{
  expect(toCSV([mk({name:'=cmd'})],T)).toContain("'=cmd")
  const ics=toICS([mk({name:'a',expiry:'2027-06-01'}),mk({name:'b',status:'revoked',expiry:'2027-06-01'}),
   mk({name:'c',expiry:'2027-07-01',sample:true})],T)
  expect(ics).toContain('DTSTART;VALUE=DATE:20270601');expect(ics).not.toContain('expires: b')
  expect(ics).toContain('SAMPLE — Credential expires: c')
 })
})
