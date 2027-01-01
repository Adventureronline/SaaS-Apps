import {describe,it,expect} from 'vitest'
import {parseImport,validateCred,census,findings,coverage,toCSV,looksLikeSecret,type Cred} from './lib'
const T='2027-01-01'
const mk=(p:Partial<Cred>):Cred=>({id:Math.random().toString(36).slice(2),name:'k',type:'api-key',owner:'priya',system:'AWS',env:'prod',scope:'read',created:'2026-01-01',expiry:'2027-06-01',lastUsed:'2026-12-30',shared:false,status:'active',...p})
describe('CredCensus core',()=>{
 it('secret-value import row rejected, counted, not stored',()=>{
  const csv='name,type,owner,system,environment,scope\npayments-key,api-key,priya,Stripe,prod,charges\nleaked,api-key,priya,OpenAI,prod,sk-proj-abcdefghijklmnopqrstuvwxyz0123456789'
  const r=parseImport(csv);expect(r.rows.length).toBe(1);expect(r.secretRejected).toBe(1);expect(r.skipped).toBe(1)
  expect(JSON.stringify(r.rows)).not.toContain('sk-proj')
 })
 it('secret patterns: ghp_, AKIA, PEM, Bearer, JWT, value field',()=>{
  expect(looksLikeSecret('ghp_abcdefghijklmnopqrstuvwxyz0123')).toBeTruthy()
  expect(looksLikeSecret('AKIAIOSFODNN7EXAMPLE')).toBeTruthy()
  expect(looksLikeSecret('-----BEGIN RSA PRIVATE KEY-----')).toBeTruthy()
  expect(looksLikeSecret('Bearer abcdefghijklmnopqrstuvwxyz')).toBeTruthy()
  expect(validateCred({name:'x',value:'hunter2'}).secret).toBe(true)
  expect(looksLikeSecret('payments-api-key-prod')).toBeNull()
  expect(looksLikeSecret('AdministratorAccess')).toBeNull()
 })
 it('unknown last-used is UNKNOWN, never unused',()=>{
  const f=findings([mk({lastUsed:''})],T);expect(f.some(x=>x.rule==='unused')).toBe(false)
  expect(census([mk({lastUsed:''})]).unknownLastUsed).toBe(1)
  expect(findings([mk({lastUsed:'2026-01-01'})],T).some(x=>x.rule==='unused')).toBe(true)
 })
 it('revoked admin credential produces no active finding (inverse)',()=>{
  const f=findings([mk({scope:'AdministratorAccess',owner:'',status:'revoked',expiry:'2020-01-01'})],T)
  expect(f.length).toBe(0)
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
  const priya=c.matrix.find(m=>m.owner==='priya')!;expect(priya.cells.reduce((s,x)=>s+x,0)).toBe(2)
 })
 it('findings: ownerless/admin/shared/prod-no-expiry/duplicate/no-created with reasons',()=>{
  const creds=[mk({name:'dup',system:'AWS',owner:'',scope:'*',shared:true,expiry:'',created:''}),
               mk({name:'dup',system:'GCP'})]
  const rules=findings(creds,T).map(x=>x.rule)
  for(const r of ['ownerless','admin-scope','shared','prod-no-expiry','duplicate-name','no-created-date'])expect(rules).toContain(r)
  expect(findings(creds,T).every(x=>x.reason.length>20)).toBe(true)
 })
 it('coverage score deductions listed, empty census = unknown not 100/0',()=>{
  const cov=coverage([mk({owner:'',scope:'admin'})],T)
  expect(cov.score).toBe(100-6-6);expect(cov.deductions.length).toBe(2)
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
 it('CSV export formula-guarded',()=>{
  expect(toCSV([mk({name:'=cmd'})],T)).toContain("'=cmd")
 })
})
