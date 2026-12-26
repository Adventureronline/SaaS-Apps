import {describe,it,expect} from 'vitest'
import {findings,coverage,parseCsv,docsCsv,sample} from './lib'
const now=new Date('2026-12-26')
describe('docwarden',()=>{
 it('flags expired, draft, no owner/evidence',()=>{const f=findings(sample,now)
  expect(f.some(x=>x.kind==='Expired document')).toBe(true)
  expect(f.some(x=>x.kind==='Not approved')).toBe(true)
  expect(f.some(x=>x.kind==='No owner')).toBe(true)
  expect(f.some(x=>x.kind==='No evidence link')).toBe(true)})
 it('missing required docs per system + coverage',()=>{const f=findings(sample,now)
  expect(f.some(x=>x.detail.includes('Hiring Screener: no approved'))).toBe(true)
  const c=coverage(sample,now);expect(c.systems).toBe(2);expect(c.pct).toBeLessThan(50)})
 it('complete system reaches 100%',()=>{const types=['Model Card','DPIA','Risk Assessment','Transparency Notice','Human Oversight Plan']
  const docs=types.map((t,i)=>({id:String(i),title:t,type:t,system:'X',owner:'o',approver:'a',status:'approved',framework:'EU AI Act',control:'',evidence:'e',expiry:'2027-12-31'}))
  expect(coverage(docs,now).pct).toBe(100);expect(findings(docs,now)).toHaveLength(0)})
 it('csv parse + formula guard',()=>{const d=parseCsv('title,type,system,owner,status,expiry\n=Bad,Model Card,X,Me,approved,2027-01-01')
  expect(d).toHaveLength(1);expect(docsCsv(d)).toContain("'=Bad")})})
