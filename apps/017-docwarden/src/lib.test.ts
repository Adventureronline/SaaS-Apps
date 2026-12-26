import {describe,it,expect} from 'vitest'
import {findings,coverage,parseCsv,importCsv,docsCsv,sampleDocs,isSample,isValidDate,daysTo,
 approvalBlockers,canApprove,filterDocs,normalizeDocs,validateEvidence,canonicalControl,
 canonicalFramework,frameworkCoverage,canonicalType,normalizeExpiryInput,detectDelimiter,FRAMEWORKS,REQUIRED,Doc} from './lib'
const now=new Date(2026,11,26) // 2026-12-26 local
const base:Doc={id:'x',title:'Doc',type:'Model Card',system:'Sys',owner:'Owner',approver:'Approver',
 status:'draft',framework:'EU AI Act',control:'',evidence:'https://docs.acme.com/evidence',expiry:'2027-06-30'}

describe('relative-date SAMPLE data',()=>{
 it('12 labelled docs across 3 systems with a realistic expiry/approval mix',()=>{
  const s=sampleDocs(now)
  expect(s).toHaveLength(12)
  expect(new Set(s.map(d=>d.system)).size).toBe(3)
  expect(s.every(d=>isSample(d)&&d.title.startsWith('SAMPLE'))).toBe(true)
  expect(s.some(d=>daysTo(d.expiry,now)<0)).toBe(true)              // expired
  expect(s.some(d=>{const n=daysTo(d.expiry,now);return n>=0&&n<=30})).toBe(true) // expiring soon
  expect(s.some(d=>daysTo(d.expiry,now)>180)).toBe(true)            // healthy
  expect(s.some(d=>d.status==='draft'&&!d.evidence)).toBe(true)     // missing evidence
  expect(s.some(d=>!d.approver)).toBe(true)                         // missing approver
  expect(s.every(d=>isValidDate(d.expiry))).toBe(true)})
 it('regenerating later shifts every date — never rots into all-expired',()=>{
  const later=new Date(2028,5,1);const s=sampleDocs(later)
  expect(s.filter(d=>daysTo(d.expiry,later)<0)).toHaveLength(2)
  expect(coverage(s,later).pct).toBe(coverage(sampleDocs(now),now).pct)})
 it('findings flag expired, draft, missing evidence/approver and missing required docs',()=>{
  const f=findings(sampleDocs(now),now)
  for(const k of ['Expired document','Not approved','No evidence link','No approver','Missing required document'])
   expect(f.some(x=>x.kind===k),k).toBe(true)
  expect(f.some(x=>x.detail.includes('Claims Triage Assistant: no approved, in-date Human Oversight Plan'))).toBe(true)
  const c=coverage(sampleDocs(now),now);expect(c.systems).toBe(3);expect(c.total).toBe(15);expect(c.have).toBe(7)})
 it('complete system reaches 100%',()=>{
  const docs=REQUIRED.map((t,i)=>({...base,id:String(i),title:t,type:t,system:'X',status:'approved'}))
  expect(coverage(docs,now).pct).toBe(100);expect(findings(docs,now)).toHaveLength(0)})})

describe('expiry validation',()=>{
 it('strict calendar dates only',()=>{
  expect(isValidDate('2027-02-28')).toBe(true);expect(isValidDate('2028-02-29')).toBe(true)
  for(const bad of ['2027-02-29','2026-02-31','2026-13-01','26/12/2026','2026-12-6','','soon','2026-12-26T00:00'])
   expect(isValidDate(bad),bad).toBe(false)})
 it('missing/invalid expiry is NaN days and a finding, not far-future',()=>{
  expect(daysTo('',now)).toBeNaN();expect(daysTo('garbage',now)).toBeNaN()
  expect(daysTo('2026-12-26',now)).toBe(0);expect(daysTo('2026-12-25',now)).toBe(-1)
  const f=findings([{...base,expiry:'31-12-2026'},{...base,id:'y',title:'No date',expiry:''}],now)
  expect(f.some(x=>x.kind==='Invalid expiry date'&&x.severity==='high')).toBe(true)
  expect(f.some(x=>x.kind==='No expiry date')).toBe(true)})})

describe('approval gate',()=>{
 it('blocks missing owner/approver/evidence/system and bad evidence URLs',()=>{
  expect(canApprove(base,now)).toBe(true)
  for(const patch of [{owner:' '},{approver:''},{evidence:''},{evidence:'not a url'},
   {evidence:'ftp://example.com/e'},{system:''},{expiry:''},{expiry:'2026-02-31'}])
   expect(canApprove({...base,...patch},now),JSON.stringify(patch)).toBe(false)})
 it('blocks approving an expired document',()=>{
  expect(approvalBlockers({...base,expiry:'2026-12-01'},now).join()).toContain('expired')})
 it('approved-but-incomplete records are flagged and do not count for coverage',()=>{
  const docs=REQUIRED.map((t,i)=>({...base,id:String(i),title:t,type:t,system:'X',status:'approved',
   evidence:t==='DPIA'?'':base.evidence}))
  expect(coverage(docs,now).have).toBe(4)
  expect(findings(docs,now).some(x=>x.kind==='Approved but incomplete')).toBe(true)})})

describe('CSV import/export',()=>{
 it('parses quoted commas, escaped quotes, CRLF, BOM and multiline cells',()=>{
  const csv='\uFEFFtitle,type,system,owner,approver,status,framework,control,evidence,expiry\r\n'+
   '"Policy, v2 ""final""",AI Policy,"Sys, One","Doe, Jane",CTO,approved,EU AI Act,"Clause 1, 2",https://example.com/p,2027-06-30\r\n'+
   '"Multi\nline title",DPIA,Sys,DPO,Legal,draft,EU AI Act,,https://example.com/d,2027-01-31\r\n'
  const d=parseCsv(csv,now);expect(d).toHaveLength(2)
  expect(d[0].title).toBe('Policy, v2 "final"');expect(d[0].owner).toBe('Doe, Jane')
  expect(d[0].system).toBe('Sys, One');expect(d[1].title).toContain('Multi')})
 it('round-trips commas/quotes/newlines and guards spreadsheet formulas',()=>{
  const docs=[{...base,title:'=HYPERLINK("x")',owner:'Doe, Jane',control:'a "quoted" clause'}]
  const out=docsCsv(docs);expect(out).toContain(`"'=HYPERLINK(""x"")"`)
  const back=parseCsv(out,now);expect(back[0].owner).toBe('Doe, Jane')
  expect(back[0].control).toBe('a "quoted" clause')})
 it('dedupes within the file and against existing docs (case/space-insensitive)',()=>{
  const csv=['title,type,system,owner,approver,status,evidence,expiry',
   'Model Card A,Model Card,Sys,O,A,draft,https://example.com,2027-06-30',
   ' model  card a ,Model Card,sys,O,A,draft,https://example.com,2027-06-30',
   'Other,DPIA,Sys,O,A,draft,https://example.com,2027-06-30'].join('\n')
  const r=importCsv(csv,[{...base,title:'Other',type:'DPIA'}],now)
  expect(r.docs.map(d=>d.title)).toEqual(['Model Card A']);expect(r.duplicates).toBe(2)})
 it('invalid expiry is cleared + counted; approved-but-incomplete rows downgrade to draft',()=>{
  const csv=['title,type,system,owner,approver,status,evidence,expiry',
   'Bad Date,Model Card,Sys,O,A,approved,https://example.com,05/06/2027',
   'No Evidence,DPIA,Sys,O,A,approved,,2027-06-30',
   'Expired Approved,Risk Assessment,Sys,O,A,approved,https://example.com,2026-01-01',
   'Good,Transparency Notice,Sys,O,A,approved,https://example.com,2027-06-30'].join('\n')
  const r=importCsv(csv,[],now)
  expect(r.invalidExpiry).toBe(1);expect(r.downgraded).toBe(3)
  expect(r.docs.find(d=>d.title==='Bad Date')!.expiry).toBe('')
  expect(r.docs.filter(d=>d.status==='approved').map(d=>d.title)).toEqual(['Good'])})
 it('JSON restore gets the same dedupe/gate treatment',()=>{
  const r=normalizeDocs([base,{...base,id:'z'},'junk',{title:'No gate',status:'approved'}],now)
  expect(r.duplicates).toBe(1);expect(r.skipped).toBe(1);expect(r.downgraded).toBe(1)
  expect(r.docs).toHaveLength(2)})})

describe('search / filter / sort',()=>{
 it('filters by text, system, status buckets and sorts by expiry',()=>{
  const s=sampleDocs(now)
  expect(filterDocs(s,{q:'hiring'},now).every(d=>d.system==='Hiring Screener')).toBe(true)
  expect(filterDocs(s,{system:'Support Copilot'},now)).toHaveLength(5)
  expect(filterDocs(s,{status:'expired'},now)).toHaveLength(2)
  expect(filterDocs(s,{status:'expiring'},now).length).toBeGreaterThan(0)
  expect(filterDocs(s,{status:'draft'},now).every(d=>d.status==='draft')).toBe(true)
  const sorted=filterDocs(s,{},now)
  expect(daysTo(sorted[0].expiry,now)).toBeLessThanOrEqual(daysTo(sorted[sorted.length-1].expiry,now))})})

describe('framework label accuracy',()=>{
 it('EU AI Act labels carry the real articles; DPIA sits under GDPR Art. 35',()=>{
  const eu=FRAMEWORKS['EU AI Act'].join(' | ')
  for(const a of ['Art. 6','Art. 9','Art. 10','Art. 11','Art. 12','Art. 13','Art. 14','Art. 15','Art. 26','Art. 27','Art. 50'])
   expect(eu,a).toContain(a)
  expect(eu).toContain('Accuracy, robustness & cybersecurity')
  expect(FRAMEWORKS['GDPR'].some(c=>c.includes('Art. 35')&&c.includes('DPIA'))).toBe(true)
  const dpias=sampleDocs(now).filter(d=>d.type==='DPIA')
  expect(dpias.every(d=>d.framework==='GDPR')).toBe(true)})
 it('NIST functions and ISO 42001 clauses/Annex A are labelled precisely',()=>{
  expect(FRAMEWORKS['NIST AI RMF'].map(c=>c.split(' ')[0])).toEqual(['GOVERN','MAP','MEASURE','MANAGE'])
  const iso=FRAMEWORKS['ISO 42001'].join(' | ')
  for(const a of ['A.2','6.1.2','6.1.4','A.5','A.6','A.7','A.8','A.9','A.10','Clause 9','Clause 10'])
   expect(iso,a).toContain(a)})
 it('every SAMPLE control is a canonical checklist label',()=>{
  for(const d of sampleDocs(now))
   expect(FRAMEWORKS[d.framework],d.title).toContain(d.control)})
 it('old/short labels canonicalize so existing registers still count',()=>{
  expect(canonicalControl('EU AI Act','Human oversight')).toContain('Art. 14')
  expect(canonicalControl('EU AI Act','Art. 14')).toContain('Human oversight')
  expect(canonicalControl('NIST AI RMF','map')).toContain('MAP 1–5')
  expect(canonicalFramework('iso/iec 42001')).toBe('ISO 42001')
  const legacy={...base,status:'approved',control:'Technical documentation'}
  expect(frameworkCoverage([legacy],'EU AI Act','Art. 11 — Technical documentation',now)).toBe(1)
  const expired={...legacy,expiry:'2026-01-01'}
  expect(frameworkCoverage([expired],'EU AI Act','Art. 11 — Technical documentation',now)).toBe(0)})})

describe('evidence URL validation',()=>{
 it('accepts real https links, warns on http/placeholder/localhost',()=>{
  expect(validateEvidence('https://docs.acme.com/ai/model-card')).toEqual({ok:true})
  expect(validateEvidence('http://docs.acme.com/x').warning).toContain('https')
  expect(validateEvidence('https://example.com/x').warning).toContain('placeholder')
  expect(validateEvidence('https://wiki.invalid/x').warning).toContain('placeholder')
  expect(validateEvidence('http://localhost:8080/x').warning).toContain('localhost')})
 it('rejects non-http schemes, credentials, spaces and non-URLs at the gate',()=>{
  for(const bad of ['javascript:alert(1)','data:text/html,x','file:///etc/passwd','ftp://x.com/f',
   'https://user:pass@docs.acme.com/x','https://docs.acme.com/a b','not a url','docs.acme.com/x',''])
   expect(validateEvidence(bad).ok,bad).toBe(false)
  expect(canApprove({...base,evidence:'https://user:pass@docs.acme.com/x'},now)).toBe(false)
  expect(approvalBlockers({...base,evidence:'javascript:alert(1)'},now).join()).toContain('http(s)')})
 it('placeholder evidence on a real document is a finding; SAMPLE is exempt',()=>{
  const real={...base,status:'approved',evidence:'https://example.com/x'}
  expect(findings([real],now).some(x=>x.kind==='Evidence link warning')).toBe(true)
  expect(findings(sampleDocs(now),now).some(x=>x.kind==='Evidence link warning')).toBe(false)})})

describe('expiry logic on real calendar edges',()=>{
 it('expires-today is in date and approvable; yesterday is not',()=>{
  expect(daysTo('2026-12-26',now)).toBe(0)
  expect(canApprove({...base,expiry:'2026-12-26'},now)).toBe(true)
  expect(canApprove({...base,expiry:'2026-12-25'},now)).toBe(false)})
 it('leap day, year boundary and month lengths are exact',()=>{
  expect(daysTo('2028-02-29',new Date(2028,1,28))).toBe(1)
  expect(daysTo('2027-01-01',new Date(2026,11,31))).toBe(1)
  expect(daysTo('2026-03-01',new Date(2026,1,28))).toBe(1)   // 2026 not a leap year
  expect(daysTo('2028-03-01',new Date(2028,1,28))).toBe(2)   // 2028 leap year
  expect(daysTo('2027-12-26',now)).toBe(365)})
 it('time of day does not shift the day count',()=>{
  expect(daysTo('2026-12-27',new Date(2026,11,26,23,59))).toBe(1)
  expect(daysTo('2026-12-27',new Date(2026,11,26,0,1))).toBe(1)})})

describe('deep-audit fixes',()=>{
 it('self-approval is blocked (owner != approver, case-insensitive)',()=>{
  expect(canApprove({...base,owner:'Jane Doe',approver:' jane  doe '},now)).toBe(false)
  expect(approvalBlockers({...base,owner:'Jane',approver:'Jane'},now).join()).toContain('self-approval')
  expect(canApprove({...base,owner:'Jane',approver:'CTO'},now)).toBe(true)})
 it('loading a saved register preserves approved-but-expired history',()=>{
  const saved=[{...base,status:'approved',expiry:'2026-01-01'}]
  const loaded=normalizeDocs(saved,now,{preserveStatus:true,preserveExpiry:true})
  expect(loaded.docs[0].status).toBe('approved');expect(loaded.downgraded).toBe(0)
  expect(findings(loaded.docs,now).some(x=>x.kind==='Expired document')).toBe(true)
  // …while importing the same record still downgrades it
  expect(normalizeDocs(saved,now).docs[0].status).toBe('draft')
  // SAMPLE mix survives a save/reload round-trip unchanged
  const rt=normalizeDocs(JSON.parse(JSON.stringify(sampleDocs(now))),now,{preserveStatus:true,preserveExpiry:true})
  expect(rt.docs.filter(d=>d.status==='approved')).toHaveLength(8)
  expect(coverage(rt.docs,now)).toEqual(coverage(sampleDocs(now),now))})
 it('system names group case/space-insensitively for coverage',()=>{
  const docs=REQUIRED.map((t,i)=>({...base,id:String(i),title:t,type:t,status:'approved',
   system:i%2?' copilot ':'Copilot'}))
  const c=coverage(docs,now);expect(c.systems).toBe(1);expect(c.pct).toBe(100)})
 it('type aliases/case count toward required coverage',()=>{
  expect(canonicalType('model card')).toBe('Model Card')
  expect(canonicalType('Data Protection Impact Assessment')).toBe('DPIA')
  expect(canonicalType('ROPA')).toBe('Data Processing Record')
  const docs=REQUIRED.map((t,i)=>({...base,id:String(i),title:t,status:'approved',
   type:['model card','dpia','RISK ASSESSMENT','transparency notice','human oversight'][i]}))
  expect(coverage(docs,now).pct).toBe(100)})
 it('unambiguous import dates convert; ambiguous ones are rejected, never guessed',()=>{
  expect(normalizeExpiryInput('2027-06-30')).toBe('2027-06-30')
  expect(normalizeExpiryInput('31/12/2027')).toBe('2027-12-31')
  expect(normalizeExpiryInput('12/31/2027')).toBe('2027-12-31')
  expect(normalizeExpiryInput('2027/06/30')).toBe('2027-06-30')
  expect(normalizeExpiryInput('30-Jun-2027')).toBe('2027-06-30')
  expect(normalizeExpiryInput('05/06/2027')).toBe('')
  expect(normalizeExpiryInput('31/02/2027')).toBe('')
  expect(normalizeExpiryInput('next June')).toBe('')})
 it('semicolon/tab CSV (EU Excel) and spreadsheet header variants import',()=>{
  const semi='Document Title;Document Type;AI System;Owner Name;Approved By;Status;Evidence Link;Expiry Date\n'+
   'Card;model card;Copilot;ML Lead;CTO;signed off;https://docs.acme.com/c;31/12/2027'
  expect(detectDelimiter(semi)).toBe(';')
  const r=importCsv(semi,[],now);expect(r.docs).toHaveLength(1)
  expect(r.docs[0]).toMatchObject({type:'Model Card',status:'approved',expiry:'2027-12-31',approver:'CTO'})
  const tab='title\ttype\tsystem\texpiry\nNotice\tTransparency Notice\tCopilot\t2027-06-30'
  expect(importCsv(tab,[],now).docs[0].type).toBe('Transparency Notice')})
 it('far-future review date is a low finding, not silent',()=>{
  const f=findings([{...base,status:'approved',expiry:'2099-01-01'}],now)
  expect(f.some(x=>x.kind==='Review date unusually far'&&x.severity==='low')).toBe(true)})})
