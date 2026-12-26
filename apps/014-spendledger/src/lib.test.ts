import {describe,it,expect} from 'vitest';
import {intelligence,parseCsv,exportCsv,sampleSubs,toHome} from './lib';
describe('spendledger',()=>{
 it('overlap + concentration + notice-passed findings',()=>{
   const i=intelligence(sampleSubs,'USD',{USD:1,EUR:0.92});
   expect(i.overlaps.map(o=>o.category)).toContain('Chat');
   expect(i.overlaps.map(o=>o.category)).toContain('Docs/Wiki');
   expect(i.findings.some(f=>f.includes('notice window'))).toBe(true);
   expect(i.findings.some(f=>f.includes('no owner'))).toBe(true);
   expect(i.monthlyHome).toBeGreaterThan(3000); expect(i.forecast).toHaveLength(12);});
 it('unknown FX excluded never guessed',()=>{
   const i=intelligence(sampleSubs,'USD',{USD:1});
   expect(i.unknownFx).toContain('EUR'); expect(toHome(100,'EUR','USD',{USD:1})).toBeNull();});
 it('csv parse + formula-safe export',()=>{
   const subs=parseCsv('tool,vendor,category,amount,currency,cycle,renewal\n=Evil,Acme,Chat,100,USD,annual,2027-01-01');
   expect(subs[0].cycle).toBe('annual');
   expect(exportCsv(subs,'USD',{USD:1})).toContain("'=Evil");});
 it('forecast includes annual lump in renewal month',()=>{
   const i=intelligence([{...sampleSubs[1],renewal:new Date().toISOString().slice(0,10)}],'USD',{USD:1});
   expect(i.forecast[0].total).toBe(6000);});
});
