import {describe,it,expect} from 'vitest';
import {statusOf,findings,canDispose,parseImport,auditCsv,sampleData,deleteBy,isoDay,summary,
  parseRetention,mergeImport,addRecordToState,updateRecord,applyDisposal,removeDisposal,
  remainingRecords,exportBackup,dpdpReadiness,daysOverdue,hasSample,type RecordSet,type Disposal} from './lib';
const T=Date.UTC(2026,11,31);
const base:RecordSet={id:'a',system:'CRM',category:'Leads',owner:'Growth',legalBasis:'Consent',collectedDate:'2024-01-01',retentionDays:365,records:100,sensitivity:'medium',legalHold:false,holdReason:'',holdSince:'',disposed:false};
const disp=(id:string,n:number|null,recordId='a'):Disposal=>({id,recordId,date:'2026-12-01',method:'Shred',actor:'IT',recordsDestroyed:n,certificate:'',note:''});

describe('RetentionRadar core',()=>{
 it('delete-by maths exact incl leap year',()=>{expect(isoDay(deleteBy(base)!)).toBe('2024-12-31');expect(statusOf(base,T)).toBe('delete-now')});
 it('overdue under legal hold is hold-protected, never delete-now, disposal blocked',()=>{
   const held={...base,legalHold:true,holdReason:'Matter X',holdSince:'2026-01-01'};
   expect(statusOf(held,T)).toBe('hold-protected');
   expect(canDispose(held,T).ok).toBe(false);
   const f=findings([held],[],T);expect(f.some(x=>x.code==='HOLD_CONFLICT')).toBe(true);expect(f.some(x=>x.code==='DELETE_NOW')).toBe(false);
 });
 it('held set due ≤30d: wording never says schedule disposal, canDispose still blocks',()=>{
   const held={...base,collectedDate:'2026-01-15',retentionDays:365,legalHold:true,holdReason:'Matter X',holdSince:'2026-06-01'};
   expect(statusOf(held,T)).toBe('due-soon');
   const f=findings([held],[],T).find(x=>x.code==='DUE_SOON_HELD')!;
   expect(f).toBeTruthy();expect(f.message).toContain('do NOT schedule disposal');
   expect(findings([held],[],T).some(x=>/— schedule disposal/.test(x.message))).toBe(false);
   expect(canDispose(held,T).ok).toBe(false);
   expect(summary([held],T).heldDueSoon).toBe(1);expect(summary([held],T).dueSoon).toBe(0);
   // inverse: releasing the hold makes the same set schedulable
   const free={...held,legalHold:false,holdReason:'',holdSince:''};
   expect(findings([free],[],T).some(x=>x.code==='DUE_SOON')).toBe(true);
   expect(canDispose(free,T).ok).toBe(true);
 });
 it('disposal under hold is critical; invalid dates never assumed safe',()=>{
   const held={...base,legalHold:true,holdReason:'X',holdSince:'2026-01-01'};
   expect(findings([held],[disp('d1',10)],T).some(x=>x.severity==='critical')).toBe(true);
   expect(statusOf({...base,collectedDate:'2026-02-31'},T)).toBe('invalid');
   expect(statusOf({...base,collectedDate:'garbage'},T)).toBe('invalid');
   expect(canDispose({...base,collectedDate:'garbage'},T).ok).toBe(false);
   expect(daysOverdue({...base,collectedDate:'garbage'},T)).toBeNull(); // unknown, not 0
 });
 it('blank retentionDays is unknown/invalid, never clamped to 0',()=>{
   expect(parseRetention('')).toBeNull();expect(parseRetention(undefined)).toBeNull();
   expect(parseRetention('indefinite')).toBeNull();expect(parseRetention('abc')).toBeNull();
   expect(parseRetention(-5)).toBeNull();expect(parseRetention('7 years')).toBe(2555);
   expect(parseRetention('18 months')).toBe(548);expect(parseRetention('365 days')).toBe(365);
   const csv='id,system,category,collectedDate,retentionDays,records\nx,CRM,Leads,2024-01-01,,50\n';
   const r=parseImport(csv).records[0];
   expect(r.retentionDays).toBeNull();expect(statusOf(r,T)).toBe('invalid');
   expect(deleteBy(r)).toBeNull();expect(canDispose(r,T).ok).toBe(false);
   expect(auditCsv([r],[],T)).toContain('unknown');
   expect(parseImport('[{"system":"S","category":"C","retentionDays":"abc"}]').records[0].retentionDays).toBeNull();
   // blank record count is unknown, excluded from totals rather than 0
   const noCount=parseImport('id,system,category,collectedDate,retentionDays,records\nx,CRM,Leads,2024-01-01,365,\n').records[0];
   expect(noCount.records).toBeNull();
   const sum=summary([noCount],T);expect(sum.deleteNow).toBe(1);expect(sum.recordsOverdue).toBe(0);expect(sum.unknownCountSets).toBe(1);
 });
 it('partial disposals accumulate, decrement remaining, flip disposed only when covered; inverse restores',()=>{
   let s={records:[base],disposals:[] as Disposal[]};
   let r=applyDisposal(s,disp('d1',40),T);expect(r.ok).toBe(true);expect(r.remaining).toBe(60);s=r.state;
   expect(statusOf(s.records[0],T,s.disposals)).toBe('delete-now'); // not yet disposed
   expect(findings(s.records,s.disposals,T).some(x=>x.code==='PARTIAL_DISPOSAL'&&/60 remain/.test(x.message))).toBe(true);
   r=applyDisposal(s,disp('d2',70),T);expect(r.ok).toBe(false); // over remaining blocked
   r=applyDisposal(s,disp('d2',60),T);expect(r.ok).toBe(true);expect(r.remaining).toBe(0);s=r.state;
   expect(s.records[0].disposed).toBe(true);expect(statusOf(s.records[0],T,s.disposals)).toBe('disposed');
   // inverse: removing a disposal un-disposes and restores the remaining count
   s=removeDisposal(s,'d2');
   expect(s.records[0].disposed).toBe(false);expect(remainingRecords(s.records[0],s.disposals)).toBe(60);
   // unknown / non-positive amounts cannot evidence disposal
   expect(applyDisposal(s,disp('d3',null),T).ok).toBe(false);
   expect(applyDisposal(s,disp('d3',0),T).ok).toBe(false);
   // cumulative over-count from imported log is flagged once
   const over=findings([base],[disp('x1',80),disp('x2',80)],T).filter(x=>x.code==='DISPOSAL_OVERCOUNT');
   expect(over).toHaveLength(1);expect(over[0].message).toContain('160');
 });
 it('sample: labelled demo counts; first real add/import purges; sample never mixes into totals/exports',()=>{
   const s=sampleData(T);const sum=summary(s.records,T,s.disposals);
   expect(sum.deleteNow).toBe(2);expect(sum.holdProtected).toBe(1);expect(sum.dueSoon).toBe(1);expect(sum.sampleOnly).toBe(true);
   expect(findings(s.records,s.disposals,T)[0].severity).toBe('critical');
   expect(auditCsv(s.records,s.disposals,T)).toContain('SAMPLE');
   // mixed state (legacy): sample excluded from totals, findings and export body
   const mixed={records:[base,...s.records],disposals:s.disposals};
   const msum=summary(mixed.records,T,mixed.disposals);
   expect(msum.total).toBe(1);expect(msum.sampleExcluded).toBe(5);expect(msum.recordsOverdue).toBe(100);
   expect(findings(mixed.records,mixed.disposals,T).every(f=>f.recordId==='a')).toBe(true);
   const csv=auditCsv(mixed.records,mixed.disposals,T);
   expect(csv).not.toContain('crm-leads');expect(csv).toContain('SAMPLE data excluded');
   // first real add purges sample records + their disposals
   const added=addRecordToState(s,base);
   expect(added.purgedSample).toBe(true);expect(hasSample(added.state)).toBe(false);
   expect(added.state.records).toHaveLength(1);expect(added.state.disposals).toHaveLength(0);
   // first real import purges too
   const imp=parseImport('id,system,category,collectedDate,retentionDays\nreal1,ERP,Orders,2024-01-01,365\n',{checkedAt:'2026-12-31'});
   const merged=mergeImport(s,imp);
   expect(merged.purgedSample).toBe(true);expect(merged.state.records.map(r=>r.id)).toEqual(['real1']);
   expect(merged.state.records[0].source).toContain('CSV import');
   expect(merged.state.records[0].checkedAt).toBe('2026-12-31'); // provenance
 });
 it('re-import dedupes/upserts instead of double-counting; edit-in-place patches one set',()=>{
   const imp=parseImport('id,system,category,collectedDate,retentionDays,records\na,CRM,Leads,2024-01-01,365,100\n');
   let s=mergeImport({records:[],disposals:[]},imp).state;
   const again=mergeImport(s,parseImport('id,system,category,collectedDate,retentionDays,records\na,CRM,Leads v2,2024-01-01,365,120\n'));
   expect(again.added).toBe(0);expect(again.updated).toBe(1);
   expect(again.state.records).toHaveLength(1);expect(again.state.records[0].records).toBe(120);
   s=updateRecord(again.state,'a',{retentionDays:null,owner:'New Owner'});
   expect(s.records[0].owner).toBe('New Owner');expect(statusOf(s.records[0],T)).toBe('invalid');
 });
 it('backup round-trip restores records AND disposals exactly',()=>{
   const s={records:[base,{...base,id:'b',system:'HR',legalHold:true,holdReason:'Matter',holdSince:'2026-01-01',retentionDays:null,records:null,sensitivity:'unknown' as const}],
     disposals:[disp('d1',40),disp('d2',null,'b')]};
   const imp=parseImport(exportBackup(s,'2026-12-31T00:00:00Z'));
   expect(imp.isBackup).toBe(true);expect(imp.format).toBe('backup');
   const restored=mergeImport(sampleData(T),imp).state; // restore replaces, sample gone
   expect(restored.records).toHaveLength(2);expect(restored.disposals).toHaveLength(2);
   expect(restored.records.find(r=>r.id==='b')!.retentionDays).toBeNull();
   expect(restored.disposals.find(d=>d.id==='d1')!.recordsDestroyed).toBe(40);
   expect(remainingRecords(restored.records[0],restored.disposals)).toBe(60);
 });
});

describe('import formats',()=>{
 it('hostile CSV: quoted cells, dup ids, formula + unsafe-link guard, bad rows skipped',()=>{
   const csv='id,system,category,owner,legalBasis,collectedDate,retentionDays,records,sensitivity,legalHold,holdReason\n'+
   'x,"=cmd|calc","Leads, old",Growth,Consent,2024-01-01,365,50,high,yes,"Matter ""A"""\n'+
   'x,Dup,Dup,,,,,,,,\n'+',,, ,,,,,,,,\n';
   const {records,skipped}=parseImport(csv);
   expect(records).toHaveLength(1);expect(skipped).toBe(2);expect(records[0].legalHold).toBe(true);expect(records[0].category).toBe('Leads, old');
   expect(auditCsv(records,[],T)).toContain("'=cmd");
   const evil={...base,system:'javascript:alert(1)',holdReason:'see data:text/html;base64,x'};
   const out=auditCsv([evil],[],T);
   expect(out).toContain("'javascript:");expect(out).not.toMatch(/(^|,)\s*javascript:/m);
 });
 it('secret leakage: extra key fields dropped, embedded secrets redacted in exports',()=>{
   const dirty={...base,holdReason:'matter token=supersecretvalue123',source:'https://user:pass@host.example/x?api_key=abc123&ok=1',
     apiKey:'sk_live_1234567890abcdef'} as any;
   const backup=exportBackup({records:[dirty],disposals:[{...disp('d1',10),note:'password=hunter2'}]});
   expect(backup).not.toContain('supersecretvalue123');expect(backup).not.toContain('sk_live');
   expect(backup).not.toContain('hunter2');expect(backup).not.toContain('user:pass');expect(backup).not.toContain('abc123');
   const csv=auditCsv([dirty],[],T);
   expect(csv).not.toContain('supersecretvalue123');expect(csv).not.toContain('abc123');
   const imp=parseImport('[{"system":"S","category":"C","apiKey":"sk_live_1234567890","source":"javascript:alert(1)"}]');
   expect(JSON.stringify(imp.records)).not.toContain('sk_live');
   expect(imp.records[0].source ?? '').not.toContain('javascript:');
 });
 it('AWS S3 lifecycle JSON: expiration mapped, disabled/transition-only unknown, provenance set',()=>{
   const s3=JSON.stringify({Bucket:'acme-logs',Rules:[
     {ID:'expire-logs',Status:'Enabled',Filter:{Prefix:'logs/'},Expiration:{Days:365}},
     {ID:'archive-only',Status:'Enabled',Filter:{Prefix:'archive/'},Transitions:[{Days:90,StorageClass:'GLACIER'}]},
     {ID:'off',Status:'Disabled',Filter:{Prefix:'old/'},Expiration:{Days:30}},
     {ID:'versions',Status:'Enabled',Filter:{Prefix:'v/'},NoncurrentVersionExpiration:{NoncurrentDays:90}},
   ]});
   const imp=parseImport(s3,{checkedAt:'2026-12-31'});
   expect(imp.format).toBe('s3-lifecycle');expect(imp.records).toHaveLength(4);
   const byCat=Object.fromEntries(imp.records.map(r=>[r.category,r]));
   expect(byCat['logs/'].retentionDays).toBe(365);expect(byCat['logs/'].system).toContain('acme-logs');
   expect(byCat['logs/'].collectedDate).toBe('');expect(statusOf(byCat['logs/'],T)).toBe('invalid'); // unknown until edited
   expect(byCat['archive/'].retentionDays).toBeNull();
   expect(byCat['old/'].retentionDays).toBeNull();expect(byCat['old/'].legalBasis).toContain('DISABLED');
   expect(byCat['v/'].retentionDays).toBe(90);
   expect(imp.records[0].source).toContain('AWS S3');expect(imp.records[0].checkedAt).toBe('2026-12-31');
   expect(imp.records[0].records).toBeNull();expect(imp.records[0].sensitivity).toBe('unknown');
 });
 it('Azure Blob lifecycle JSON: base/snapshot delete mapped, disabled unknown',()=>{
   const azure=JSON.stringify({rules:[
     {name:'delete-old',enabled:true,type:'Lifecycle',definition:{filters:{blobTypes:['blockBlob'],prefixMatch:['logs/']},
       actions:{baseBlob:{delete:{daysAfterModificationGreaterThan:730},tierToCool:{daysAfterModificationGreaterThan:30}}}}},
     {name:'snap',enabled:true,type:'Lifecycle',definition:{filters:{blobTypes:['blockBlob']},
       actions:{snapshot:{delete:{daysAfterCreationGreaterThan:90}}}}},
     {name:'off',enabled:false,type:'Lifecycle',definition:{filters:{prefixMatch:['x/']},
       actions:{baseBlob:{delete:{daysAfterModificationGreaterThan:10}}}}},
   ]});
   const imp=parseImport(azure,{checkedAt:'2026-12-31'});
   expect(imp.format).toBe('azure-lifecycle');expect(imp.records).toHaveLength(3);
   expect(imp.records[0].retentionDays).toBe(730);expect(imp.records[0].system).toContain('Azure Blob');
   expect(imp.records[1].retentionDays).toBe(90);
   expect(imp.records[2].retentionDays).toBeNull();expect(imp.records[2].legalBasis).toContain('DISABLED');
   expect(imp.records[0].source).toContain('Azure');expect(imp.records[0].checkedAt).toBe('2026-12-31');
 });
 it('RoPA CSV: activity/lawful-basis/retention-text headers mapped, indefinite unknown',()=>{
   const ropa='Processing activity,System,Owner,Lawful basis,Start date,Retention period,Number of records,Special category data\n'+
     'Recruitment,HR ATS,People,Legitimate interest,2024-06-01,1 year,"3,200",yes\n'+
     'Marketing,CRM,Growth,Consent,2023-01-01,Indefinite,18400,no\n'+
     'Billing,ERP,Finance,Legal obligation,2020-01-01,7 years,54000,no\n';
   const imp=parseImport(ropa,{checkedAt:'2026-12-31'});
   expect(imp.format).toBe('ropa-csv');expect(imp.records).toHaveLength(3);
   const [rec,mkt,bill]=imp.records;
   expect(rec.category).toBe('Recruitment');expect(rec.system).toBe('HR ATS');
   expect(rec.retentionDays).toBe(365);expect(rec.records).toBe(3200);expect(rec.sensitivity).toBe('special');
   expect(rec.legalBasis).toBe('Legitimate interest');expect(rec.source).toContain('RoPA');
   expect(mkt.retentionDays).toBeNull();expect(statusOf(mkt,T)).toBe('invalid');
   expect(bill.retentionDays).toBe(2555);
 });
 it('DPDP readiness: countdown to 2027-05-13, source-labelled, unknown counted separately',()=>{
   const r=dpdpReadiness([base,{...base,id:'u',retentionDays:null},
     {...base,id:'long',collectedDate:'2026-01-01',retentionDays:2555}],T);
   expect(r.date).toBe('2027-05-13');expect(r.daysUntil).toBe(133);expect(r.inForce).toBe(false);
   expect(r.extendingPast).toBe(1);expect(r.unknownDeleteBy).toBe(1);expect(r.overdueOrHeld).toBe(1);
   expect(r.source).toContain('G.S.R. 846(E)');expect(r.message).toContain('133 days');
   const after=dpdpReadiness([base],Date.UTC(2027,5,1));
   expect(after.inForce).toBe(true);expect(after.message).toContain('in force since 2027-05-13');
 });
});
