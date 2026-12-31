import {describe,it,expect} from 'vitest';
import {statusOf,findings,canDispose,parseImport,auditCsv,sampleData,deleteBy,isoDay,summary,type RecordSet} from './lib';
const T=Date.UTC(2026,11,31);
const base:RecordSet={id:'a',system:'CRM',category:'Leads',owner:'Growth',legalBasis:'Consent',collectedDate:'2024-01-01',retentionDays:365,records:100,sensitivity:'medium',legalHold:false,holdReason:'',holdSince:'',disposed:false};
describe('RetentionRadar',()=>{
 it('delete-by maths exact incl leap year',()=>{expect(isoDay(deleteBy(base)!)).toBe('2024-12-31');expect(statusOf(base,T)).toBe('delete-now')});
 it('overdue under legal hold is hold-protected, never delete-now, disposal blocked',()=>{
   const held={...base,legalHold:true,holdReason:'Matter X',holdSince:'2026-01-01'};
   expect(statusOf(held,T)).toBe('hold-protected');
   expect(canDispose(held,T).ok).toBe(false);
   const f=findings([held],[],T);expect(f.some(x=>x.code==='HOLD_CONFLICT')).toBe(true);expect(f.some(x=>x.code==='DELETE_NOW')).toBe(false);
 });
 it('disposal under hold is critical; invalid dates never assumed safe',()=>{
   const held={...base,legalHold:true,holdReason:'X'};
   expect(findings([held],[{id:'d1',recordId:'a',date:'2026-01-01',method:'Shred',actor:'IT',recordsDestroyed:10,certificate:'',note:''}],T).some(x=>x.severity==='critical')).toBe(true);
   expect(statusOf({...base,collectedDate:'2026-02-31'},T)).toBe('invalid');
   expect(statusOf({...base,collectedDate:'garbage'},T)).toBe('invalid');
   expect(canDispose({...base,collectedDate:'garbage'},T).ok).toBe(false);
 });
 it('hostile import: quoted CSV, dup ids, formula guard, bad rows skipped',()=>{
   const csv='id,system,category,owner,legalBasis,collectedDate,retentionDays,records,sensitivity,legalHold,holdReason\n'+
   'x,"=cmd|calc","Leads, old",Growth,Consent,2024-01-01,365,50,high,yes,"Matter ""A"""\n'+
   'x,Dup,Dup,,,,,,,,\n'+',,, ,,,,,,,,\n';
   const {records,skipped}=parseImport(csv);
   expect(records).toHaveLength(1);expect(skipped).toBe(2);expect(records[0].legalHold).toBe(true);expect(records[0].category).toBe('Leads, old');
   expect(auditCsv(records,[],T)).toContain("'=cmd");
   expect(parseImport('[{"system":"S","category":"C","retentionDays":"abc"}]').records[0].retentionDays).toBe(-1);
 });
 it('sample: 2 delete-now, 1 hold-protected, summary counts records',()=>{
   const s=sampleData(T);const sum=summary(s.records,T);
   expect(sum.deleteNow).toBe(2);expect(sum.holdProtected).toBe(1);expect(sum.dueSoon).toBe(1);
   expect(findings(s.records,s.disposals,T)[0].severity).toBe('critical'); // special-category backups overdue
 });
});
