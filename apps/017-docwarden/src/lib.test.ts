import {describe,it,expect} from 'vitest'
import {findings,coverage,parseCsv,importCsv,docsCsv,sampleDocs,sampleCoverage,sampleFindings,isSample,isValidDate,daysTo,
 approvalBlockers,canApprove,filterDocs,normalizeDocs,validateEvidence,canonicalControl,
 canonicalFramework,frameworkCoverage,canonicalType,normalizeExpiryInput,detectDelimiter,FRAMEWORKS,REQUIRED,Doc,
 REQUIRED_BY_RISK,canonicalRiskClass,systemSummaries,currentDocs,supersededIds,supersedesError,mergeReal,
 updateDoc,makeBackup,stripUnsafeLink,timelineStatus,EU_AI_ACT_TIMELINE,validateHfModelId,hfApiUrl,
 parseHfModel,fetchHfModel} from './lib'
const now=new Date(2026,11,26) // 2026-12-26 local
const base:Doc={id:'x',title:'Doc',type:'Model Card',system:'Sys',owner:'Owner',approver:'Approver',riskClass:'high',
 status:'draft',framework:'EU AI Act',control:'',evidence:'https://docs.acme.com/evidence',expiry:'2027-06-30'}

describe('relative-date SAMPLE data',()=>{
 it('13 labelled docs across 3 systems with a realistic expiry/approval mix',()=>{
  const s=sampleDocs(now)
  expect(s).toHaveLength(13)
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
  expect(currentDocs(s).filter(d=>daysTo(d.expiry,later)<0)).toHaveLength(2) // superseded v2.2 excluded
  expect(sampleCoverage(s,later).pct).toBe(sampleCoverage(sampleDocs(now),now).pct)
  expect(coverage(s,later).pct).toBeNull()}) // SAMPLE never counts as real coverage
 it('findings flag expired, draft, missing evidence/approver and missing required docs',()=>{
  const f=sampleFindings(sampleDocs(now),now)
  expect(findings(sampleDocs(now),now)).toHaveLength(0) // sample excluded from real gaps
  for(const k of ['Expired document','Not approved','No evidence link','No approver','Missing required document'])
   expect(f.some(x=>x.kind===k),k).toBe(true)
  expect(f.some(x=>x.detail.includes('Claims Triage Assistant')&&x.detail.includes('Human Oversight Plan'))).toBe(true)
  const c=sampleCoverage(sampleDocs(now),now);expect(c.systems).toBe(3);expect(c.total).toBe(15);expect(c.have).toBe(7)
  expect(coverage(sampleDocs(now),now).pct).toBeNull()})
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
  expect(coverage(docs,now).have).toBe(5) // 6 high-risk required, DPIA incomplete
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
  expect(filterDocs(s,{system:'Support Copilot'},now)).toHaveLength(6) // incl. superseded v2.2
  expect(filterDocs(s,{status:'expired'},now)).toHaveLength(3) // incl. superseded v2.2 history
  expect(filterDocs(s,{status:'superseded'},now)).toHaveLength(1)
  expect(filterDocs(s,{status:'current'},now)).toHaveLength(12)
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
  expect(findings(sampleDocs(now),now)).toHaveLength(0)})}) // SAMPLE excluded from real findings entirely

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
  expect(rt.docs.filter(d=>d.status==='approved')).toHaveLength(9)
  expect(sampleCoverage(rt.docs,now)).toEqual(sampleCoverage(sampleDocs(now),now))})
 it('system names group case/space-insensitively for coverage',()=>{
  const docs=REQUIRED.map((t,i)=>({...base,id:String(i),title:t,type:t,status:'approved',
   system:i%2?' copilot ':'Copilot'}))
  const c=coverage(docs,now);expect(c.systems).toBe(1);expect(c.pct).toBe(100)})
 it('type aliases/case count toward required coverage',()=>{
  expect(canonicalType('model card')).toBe('Model Card')
  expect(canonicalType('Data Protection Impact Assessment')).toBe('DPIA')
  expect(canonicalType('ROPA')).toBe('Data Processing Record')
  const docs=REQUIRED.map((t,i)=>({...base,id:String(i),title:t,status:'approved',
   type:['model card','dpia','RISK ASSESSMENT','transparency notice','human oversight','incident plan'][i]}))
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

describe('advance: risk classification drives required docs',()=>{
 const approved=(patch:Partial<Doc>):Doc=>({...base,status:'approved',...patch})
 it('empty register and unclassified system are unknown, never 0%',()=>{
  expect(coverage([],now).pct).toBeNull()
  const docs=[approved({riskClass:'unknown'})]
  const c=coverage(docs,now);expect(c.pct).toBeNull();expect(c.unknownSystems).toBe(1);expect(c.total).toBe(0)
  const f=findings(docs,now)
  expect(f.some(x=>x.kind==='Risk classification unknown')).toBe(true)
  expect(f.some(x=>x.kind==='Missing required document')).toBe(false)})
 it('minimal-risk chatbot gets the light set, high-risk gets the full set',()=>{
  const chat=['Model Card','Transparency Notice'].map((t,i)=>
   approved({id:'c'+i,title:'Chat '+t,type:t,system:'Chatbot',riskClass:'minimal'}))
  expect(coverage(chat,now).pct).toBe(100)
  expect(findings(chat,now)).toHaveLength(0)
  const hiring=chat.map(d=>({...d,system:'Hiring',riskClass:'high' as const}))
  const c=coverage(hiring,now);expect(c.total).toBe(6);expect(c.have).toBe(2)
  expect(findings(hiring,now).filter(x=>x.kind==='Missing required document')).toHaveLength(4)
  expect(REQUIRED_BY_RISK.limited).toHaveLength(3)
  expect(REQUIRED_BY_RISK.unknown).toBeNull();expect(REQUIRED_BY_RISK.unacceptable).toBeNull()})
 it('unacceptable is prohibited, not a coverage score; conflicts are unknown',()=>{
  const docs=[approved({system:'Social Scoring',riskClass:'unacceptable'})]
  const c=coverage(docs,now);expect(c.pct).toBeNull();expect(c.unacceptableSystems).toBe(1)
  expect(findings(docs,now).some(x=>x.kind.includes('prohibited')&&x.severity==='high')).toBe(true)
  const conflict=[approved({id:'a',system:'Sys',riskClass:'minimal'}),
   approved({id:'b',title:'Other',type:'DPIA',system:'Sys',riskClass:'high'})]
  const sm=systemSummaries(conflict,now)[0]
  expect(sm.conflict).toBe(true);expect(sm.pct).toBeNull();expect(sm.required).toBeNull()
  expect(findings(conflict,now).some(x=>x.kind==='Conflicting risk classification')).toBe(true)})
 it('risk labels canonicalize; garbage stays unknown',()=>{
  expect(canonicalRiskClass('High-Risk')).toBe('high')
  expect(canonicalRiskClass('prohibited')).toBe('unacceptable')
  expect(canonicalRiskClass('limited risk')).toBe('limited')
  expect(canonicalRiskClass('banana')).toBe('unknown');expect(canonicalRiskClass('')).toBe('unknown')})})

describe('advance: version chain',()=>{
 const v1:Doc={...base,id:'v1',title:'Card',version:'1.0',status:'approved',expiry:'2026-01-01'} // expired
 const v2:Doc={...base,id:'v2',title:'Card',version:'2.0',status:'approved',supersedesId:'v1'}
 const rest=REQUIRED.filter(t=>t!=='Model Card').map((t,i)=>
  ({...base,id:'r'+i,title:t,type:t,status:'approved'}))
 it('superseded docs leave coverage/findings but stay visible as history',()=>{
  const docs=[v1,v2,...rest]
  expect(supersededIds(docs)).toEqual(new Set(['v1']))
  expect(coverage(docs,now).pct).toBe(100)
  expect(findings(docs,now).some(x=>x.detail.includes('expired'))).toBe(false)
  expect(filterDocs(docs,{status:'superseded'},now).map(d=>d.id)).toEqual(['v1'])})
 it('inverse operation: removing the superseding doc restores the older one',()=>{
  const docs=[v1,...rest] // v2 removed
  expect(supersededIds(docs).size).toBe(0)
  expect(coverage(docs,now).have).toBe(5) // expired v1 no longer counts
  expect(findings(docs,now).some(x=>x.kind==='Expired document')).toBe(true)})
 it('self-supersede, cycles and dangling links are rejected/stripped',()=>{
  expect(supersedesError([v1],'v1','v1')).toContain('itself')
  expect(supersedesError([v1,v2],'v1','v2')).toContain('cycle')
  expect(supersedesError([v1],'v1','nope')).toContain('not in the register')
  const r=normalizeDocs([{...v2,supersedesId:'v2'},{...v1,supersedesId:'ghost'}],now,
   {preserveStatus:true,preserveExpiry:true})
  expect(r.brokenChains).toBe(2);expect(r.docs.every(d=>!d.supersedesId)).toBe(true)})
 it('same title different version coexists; re-import of same version dedupes',()=>{
  const both=importCsv(docsCsv([{...v1,expiry:'2027-06-30'},v2]),[],now)
  expect(both.docs).toHaveLength(2)
  expect(both.docs.find(d=>d.id==='v2')!.supersedesId).toBe('v1')
  const again=importCsv(docsCsv([{...v1,expiry:'2027-06-30'},v2]),both.docs,now)
  expect(again.docs).toHaveLength(0);expect(again.duplicates).toBe(2)})})

describe('advance: SAMPLE isolation, edit, backup, hostile input',()=>{
 it('first real data auto-clears SAMPLE; sample never mixes into exports',()=>{
  const real={...base,id:'real1'}
  const merged=mergeReal(sampleDocs(now),[real])
  expect(merged.clearedSample).toBe(13);expect(merged.docs).toEqual([real])
  expect(mergeReal(sampleDocs(now),[]).clearedSample).toBe(0)
  const csv=docsCsv([...sampleDocs(now),real])
  expect(csv).not.toContain('SAMPLE');expect(csv).toContain('real1')
  const backup=JSON.parse(makeBackup([...sampleDocs(now),real],now))
  expect(backup).toMatchObject({app:'docwarden',version:'0.3.0',containsSample:false,sampleExcluded:13})
  expect(backup.docs).toHaveLength(1)
  // a mixed backup restores real rows only
  const mixed=normalizeDocs([...sampleDocs(now),real],now)
  expect(mixed.docs.map(d=>d.id)).toEqual(['real1']);expect(mixed.clearedSample).toBe(13)})
 it('JSON backup round-trips documents incl. chain, risk and provenance',()=>{
  const docs:Doc[]=[{...base,id:'a',version:'1.0',status:'approved'},
   {...base,id:'b',title:'Card v2',version:'2.0',status:'approved',supersedesId:'a',
    source:'https://huggingface.co/api/models/org/model',checkedAt:'2026-12-26T00:00:00.000Z',
    notes:'Licence: apache-2.0'}]
  const restored=normalizeDocs(JSON.parse(makeBackup(docs,now)),now)
  expect(restored.docs).toHaveLength(2);expect(restored.duplicates).toBe(0)
  expect(restored.docs.find(d=>d.id==='b')).toMatchObject(
   {supersedesId:'a',riskClass:'high',status:'approved',notes:'Licence: apache-2.0'})
  const reimport=importCsv(docsCsv(docs),restored.docs,now)
  expect(reimport.docs).toHaveLength(0);expect(reimport.duplicates).toBe(2)})
 it('edit-in-place keeps id/chain, rejects dupes and cycles, downgrades broken approvals',()=>{
  const docs:Doc[]=[{...base,id:'a',version:'1.0',status:'approved'},
   {...base,id:'b',title:'Other',type:'DPIA',status:'approved',supersedesId:'a'}]
  const edited=updateDoc(docs,'b',{owner:'New Owner'},now)
  expect(edited.error).toBeUndefined()
  expect(edited.docs.find(d=>d.id==='b')).toMatchObject({owner:'New Owner',supersedesId:'a',status:'approved'})
  const broken=updateDoc(docs,'b',{approver:'Owner'},now) // self-approval
  expect(broken.downgraded).toBe(true)
  expect(broken.docs.find(d=>d.id==='b')!.status).toBe('draft')
  expect(updateDoc(docs,'a',{supersedesId:'b'},now).error).toContain('cycle')
  expect(updateDoc(docs,'a',{supersedesId:'a'},now).error).toContain('itself')
  expect(updateDoc(docs,'b',{title:'Doc',type:'Model Card',version:'1.0'},now).error).toContain('already has')})
 it('unsafe evidence links are stripped in import, edit and export; formulas guarded',()=>{
  expect(stripUnsafeLink('javascript:alert(1)')).toBe('')
  expect(stripUnsafeLink(' data:text/html;base64,x')).toBe('')
  expect(stripUnsafeLink('https://docs.acme.com/x')).toBe('https://docs.acme.com/x')
  const r=importCsv('title,type,system,owner,approver,status,evidence,expiry\n'+
   'Evil,Model Card,Sys,O,A,approved,javascript:alert(1),2027-06-30',[],now)
  expect(r.unsafeLinks).toBe(1);expect(r.docs[0].evidence).toBe('')
  expect(r.docs[0].status).toBe('draft') // gate: no evidence, downgraded
  const csv=docsCsv([{...base,title:'=cmd',evidence:'data:text/html,x',notes:'@SUM(A1)'}])
  expect(csv).not.toContain('data:text/html');expect(csv).toContain("'=cmd");expect(csv).toContain("'@SUM")})})

describe('advance: EU AI Act timeline',()=>{
 it('dated milestones with past/upcoming and days-from-today',()=>{
  const t=timelineStatus(new Date(2027,0,1))
  expect(t.map(m=>m.date)).toEqual(['2024-08-01','2025-02-02','2025-08-02','2026-08-02','2027-12-02','2028-08-02'])
  expect(t.find(m=>m.date==='2027-12-02')).toMatchObject({state:'upcoming',days:335})
  expect(t.find(m=>m.date==='2025-08-02')!.state).toBe('past')
  expect(timelineStatus(new Date(2026,7,2)).find(m=>m.date==='2026-08-02')!.state).toBe('today')
  expect(EU_AI_ACT_TIMELINE.find(m=>m.date==='2027-12-02')!.detail).toContain('Annex III')})})

describe('advance: Hugging Face model-card pull',()=>{
 it('validates ids: no schemes, traversal, query or empty segments',()=>{
  expect(validateHfModelId('openai-community/gpt2')).toEqual({ok:true,id:'openai-community/gpt2'})
  expect(validateHfModelId('gpt2').ok).toBe(true)
  for(const bad of ['https://huggingface.co/org/model','../etc/passwd','org/../model','org/model?x=1',
   'org/model#frag','org//model','/org/model','org/model/','org/mo del','org\\model','a/b/c',''])
   expect(validateHfModelId(bad).ok,bad).toBe(false)
  expect(hfApiUrl('org/model.name')).toBe('https://huggingface.co/api/models/org/model.name')})
 it('parses licence/tags/cardData with provenance; missing fields stay unknown',()=>{
  const meta=parseHfModel({id:'org/model',author:'org',pipeline_tag:'text-generation',
   tags:['license:apache-2.0','transformers'],cardData:{license:'apache-2.0'},
   lastModified:'2026-01-01T00:00:00.000Z',gated:false},'2026-12-26T00:00:00.000Z')!
  expect(meta).toMatchObject({licence:'apache-2.0',pipelineTag:'text-generation',
   source:'https://huggingface.co/api/models/org/model',checkedAt:'2026-12-26T00:00:00.000Z'})
  const bare=parseHfModel({id:'org/bare'},'t')!
  expect(bare.licence).toContain('unknown');expect(bare.pipelineTag).toBe('unknown')
  expect(parseHfModel({nope:1},'t')).toBeNull();expect(parseHfModel(null,'t')).toBeNull()})
 it('fetch success files a draft with provenance; 404/network failure is unknown, never fabricated',async()=>{
  const okFetch=async()=>({ok:true,status:200,
   json:async()=>({id:'org/model',author:'org',pipeline_tag:'text-classification',
    tags:['license:mit'],cardData:{license:'mit'}})}) as Response
  const r=await fetchHfModel('org/model','My System',okFetch as typeof fetch,now)
  expect(r.ok).toBe(true)
  if(r.ok){expect(r.doc).toMatchObject({type:'Model Card',system:'My System',status:'draft',
    riskClass:'unknown',evidence:'https://huggingface.co/org/model'})
   expect(r.doc.notes).toContain('Licence: mit');expect(r.doc.source).toContain('/api/models/org/model')
   expect(r.doc.checkedAt).toBe(now.toISOString())}
  const nf=await fetchHfModel('org/nope','', (async()=>({ok:false,status:404,json:async()=>({})})) as unknown as typeof fetch,now)
  expect(nf).toMatchObject({ok:false,unknown:true})
  const down=await fetchHfModel('org/model','', (async()=>{throw new Error('offline')}) as unknown as typeof fetch,now)
  expect(down).toMatchObject({ok:false,unknown:true})
  const bad=await fetchHfModel('../../etc','',okFetch as typeof fetch,now)
  expect(bad).toMatchObject({ok:false,unknown:true})})})
