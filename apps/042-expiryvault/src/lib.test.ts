import { describe, it, expect } from 'vitest';
import { assess, rowsToDocs, parseImport, mergeImport, renewDoc, metrics, costForecast, toIcs, toMarkdown, backup, restore, sampleDocs, maskNumber } from './lib';
const T='2027-01-02';
const doc=(o:any={})=>rowsToDocs([{title:'Passport',category:'passport',holder:'A',expiry:'2027-04-02',lead_days:90,cost:1500,currency:'INR',...o}]).docs[0];
describe('assess',()=>{
  it('renew-by = expiry-lead, renew-now at boundary',()=>{const a=assess(doc(),T);expect(a.renewBy).toBe('2027-01-02');expect(a.state).toBe('renew-now')});
  it('overdue',()=>expect(assess(doc({expiry:'2026-12-01'}),T).state).toBe('overdue'));
  it('lifetime inverse never overdue',()=>expect(assess(doc({expiry:'lifetime'}),T).state).toBe('lifetime'));
  it('unknown date never safe',()=>expect(assess(doc({expiry:''}),T).state).toBe('unknown'));
  it('archived excluded',()=>expect(assess(doc({status:'archived',expiry:'2020-01-01'}),T).state).toBe('archived'));
  it('unknown lead flagged with default',()=>{const a=assess(doc({lead_days:''}),T);expect(a.reasons.join()).toMatch(/lead unknown/)});
});
describe('sensitive numbers',()=>{
  it('full card refused',()=>{expect(maskNumber('4111 1111 1111 1111').refused).toBe(true)});
  it('full passport-style refused',()=>{expect(maskNumber('Z12345678').refused).toBe(true)});
  it('last4 kept',()=>{expect(maskNumber('4821').last4).toBe('4821');expect(maskNumber('****4821').last4).toBe('4821')});
  it('import refuses full number, counts it',()=>{const r=rowsToDocs([{title:'Card',number:'4111111111111111',expiry:'2028-01-01'}]);expect(r.refusedNumbers).toBe(1);expect(r.docs[0].last4).toBe('')});
});
describe('import',()=>{
  it('csv aliases + impossible date skipped',()=>{const r=rowsToDocs(parseImport('Document,Holder,Expiry\nPermit,A,2027-02-31\nLicence,B,01/06/2027'));expect(r.docs).toHaveLength(1);expect(r.skipped[0].reason).toMatch(/impossible/)});
  it('sample row refused',()=>expect(rowsToDocs([{title:'X',sample:true}]).docs).toHaveLength(0));
  it('dedupe re-import updates',()=>{const a=[doc()];const m=mergeImport(a,[doc({cost:2000})]);expect(m.added).toBe(0);expect(m.updated).toBe(1);expect(m.docs[0].renewalCost).toBe(2000)});
  it('sample purged on merge',()=>expect(mergeImport(sampleDocs(T),[doc()]).docs.some(d=>d.sample)).toBe(false));
});
describe('renewal supersedes',()=>{
  it('old never alerts, new active',()=>{const {oldDoc,newDoc}=renewDoc(doc({expiry:'2026-01-01'}),'2037-01-01',1500);
    expect(assess(oldDoc,T).state).toBe('superseded');expect(assess(newDoc,T).state).toBe('ok')});
});
describe('metrics/forecast/exports',()=>{
  it('sample-only metrics null',()=>expect(metrics(sampleDocs(T),T)).toBeNull());
  it('forecast unknown separate',()=>{const f=costForecast([doc(),doc({title:'Permit',expiry:'2027-05-01',cost:''}),doc({title:'X',expiry:''})],T);
    expect(f.rows).toEqual([{period:'2027 INR',total:1500}]);expect(f.unknownCost).toBe(1);expect(f.unknownDate).toBe(1)});
  it('ics excludes lifetime/unknown/superseded',()=>{const r=toIcs([doc(),doc({title:'W',expiry:'lifetime'}),doc({title:'U',expiry:''})],T);
    expect(r.included).toBe(1);expect(r.excluded).toBe(2);expect(r.ics).toContain('DTSTART;VALUE=DATE:20270102')});
  it('markdown masked + escaped',()=>{const md=toMarkdown([doc({title:'Pass|port',number:'4821'})],T);expect(md).toContain('····4821');expect(md).toContain('Pass\\|port')});
  it('backup restore round-trip, sample excluded',()=>{const b=backup([doc(),...sampleDocs(T)]);const r=restore(b);
    expect(r).toHaveLength(1);expect(r[0].title).toBe('Passport');expect(r[0].sample).toBe(false)});
});
