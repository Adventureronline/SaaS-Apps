import {describe,it,expect} from 'vitest';
import {intelligence,parseCsv,exportCsv,sampleSubs,makeSampleSubs,toHome,fxStatus,daysUntil,relativeDays,Sub} from './lib';
const base=(p:Partial<Sub>):Sub=>({id:'x',tool:'T',vendor:'V',category:'Chat',owner:'O',department:'',
  amount:100,currency:'USD',cycle:'monthly',seats:10,renewal:'2027-06-01',noticeDays:30,contractEnd:'',
  autoRenew:true,criticality:'important',...p});
describe('spendscope',()=>{
 it('overlap + concentration + notice-passed + sample findings',()=>{
   const i=intelligence(sampleSubs,'USD',{USD:1,EUR:0.92});
   expect(i.overlaps.map(o=>o.category)).toContain('Chat');
   expect(i.overlaps.map(o=>o.category)).toContain('Docs/Wiki');
   expect(i.findings.some(f=>f.includes('notice window'))).toBe(true);
   expect(i.findings.some(f=>f.includes('no owner'))).toBe(true);
   expect(i.findings.some(f=>f.includes('SAMPLE'))).toBe(true);
   expect(i.sampleCount).toBe(6);
   expect(i.monthlyHome).toBeGreaterThan(3000); expect(i.forecast).toHaveLength(12);});
 it('overlap math is per-seat: cheapest per-seat rate x largest seat count',()=>{
   // Slack $750/50 = $15/seat, Teams $500/mo/50 = $10/seat -> keeper $500, save $750.
   const i=intelligence([base({id:'a',tool:'Slack',vendor:'Salesforce',amount:750,seats:50}),
     base({id:'b',tool:'Teams',vendor:'Microsoft',amount:6000,cycle:'annual',seats:50})],'USD',{USD:1});
   expect(i.overlaps[0].basis).toBe('per-seat');
   expect(i.overlaps[0].keeperMonthly).toBe(500);
   expect(i.overlaps[0].saveIfOne).toBe(750);});
 it('overlap without seats keeps priciest; category match is case-insensitive',()=>{
   const i=intelligence([base({id:'a',tool:'A',category:'chat',amount:300,seats:0}),
     base({id:'b',tool:'B',category:' Chat ',amount:100,seats:0})],'USD',{USD:1});
   expect(i.overlaps).toHaveLength(1);
   expect(i.overlaps[0].basis).toBe('priciest');
   expect(i.overlaps[0].saveIfOne).toBe(100);});
 it('duplicate rows of one tool are not an overlap',()=>{
   const i=intelligence([base({id:'a',tool:'Slack'}),base({id:'b',tool:'slack'})],'USD',{USD:1});
   expect(i.overlaps).toHaveLength(0);
   expect(i.findings.some(f=>f.includes('Duplicate entry'))).toBe(true);});
 it('unknown FX excluded never guessed',()=>{
   const i=intelligence(sampleSubs,'USD',{USD:1});
   expect(i.unknownFx).toContain('EUR'); expect(toHome(100,'EUR','USD',{USD:1})).toBeNull();});
 it('fx status labels sample, live and stale honestly',()=>{
   const now=new Date(2026,11,26);
   expect(fxStatus('',now).kind).toBe('sample');
   expect(fxStatus('2026-12-24',now).kind).toBe('live');
   expect(fxStatus('2026-12-10',now).kind).toBe('stale');
   expect(fxStatus('2026-12-24',now,true).kind).toBe('stale');
   expect(fxStatus('2026-12-10',now).label).toContain('STALE');});
 it('renewal days are calendar days, not 24h ceilings',()=>{
   const now=new Date(2026,11,26,21,0);
   expect(daysUntil('2026-12-26',now)).toBe(0);
   expect(daysUntil('2026-12-25',now)).toBe(-1);
   expect(daysUntil('2026-12-27',now)).toBe(1);
   expect(daysUntil('not-a-date',now)).toBeNull();
   expect(relativeDays(-3)).toBe('3d ago');});
 it('sample renewal dates are relative to now and never in the past',()=>{
   const s=makeSampleSubs(new Date(2030,0,15));
   expect(s.every(x=>x.sample)).toBe(true);
   expect(s.map(x=>x.renewal)).toContain('2030-02-02'); // Teams +18d
   expect(Math.min(...s.map(x=>daysUntil(x.renewal,new Date(2030,0,15))!))).toBeGreaterThan(0);});
 it('forecast: annual lump in renewal month, month labels are local',()=>{
   const now=new Date(2026,11,26); // Dec 2026 local; UTC conversion would label Nov in IST
   const i=intelligence([base({amount:6000,cycle:'annual',renewal:'2026-12-28'})],'USD',{USD:1},now);
   expect(i.forecast[0]).toEqual({month:'2026-12',total:6000});
   expect(i.forecast[1].month).toBe('2027-01');});
 it('forecast: renewal already passed this month is not counted again',()=>{
   const now=new Date(2026,11,26);
   const i=intelligence([base({amount:6000,cycle:'annual',renewal:'2026-12-05'})],'USD',{USD:1},now);
   expect(i.forecast[0].total).toBe(0);
   // Next occurrence is Dec 2027, just outside the 12-month window (Dec 2026–Nov 2027).
   expect(i.forecast.every(f=>f.total===0)).toBe(true);});
 it('forecast: quarterly lumps repeat; non-auto-renew stops',()=>{
   const now=new Date(2026,11,26);
   const q=intelligence([base({amount:900,cycle:'quarterly',renewal:'2027-01-10'})],'USD',{USD:1},now);
   expect(q.forecast.filter(f=>f.total===900)).toHaveLength(4);
   const off=intelligence([base({amount:900,cycle:'quarterly',renewal:'2027-01-10',autoRenew:false})],'USD',{USD:1},now);
   expect(off.forecast.every(f=>f.total===0)).toBe(true);
   const m=intelligence([base({amount:100,autoRenew:false,contractEnd:'2027-02-15',renewal:'2027-02-15'})],'USD',{USD:1},now);
   expect(m.forecast.slice(0,3).map(f=>f.total)).toEqual([100,100,100]); // Dec, Jan, Feb
   expect(m.forecast[3].total).toBe(0);});
 it('empty portfolio is honest zeros, no clean-portfolio claim',()=>{
   const i=intelligence([],'USD',{USD:1});
   expect(i.monthlyHome).toBe(0); expect(i.findings).toEqual([]);
   expect(i.forecast).toHaveLength(12); expect(i.concentration.topVendor).toBe('—');});
 it('exact audit vs hand calc at captured ECB rates (2026-12-24)',()=>{
   // Frankfurter capture docs/live-fx-proof.txt: EUR 0.93502, GBP 0.78278, INR 92.89 per USD.
   const now=new Date(2026,11,26);
   const i=intelligence(makeSampleSubs(now),'USD',{USD:1,EUR:0.93502,GBP:0.78278,INR:92.89},now);
   // Figma EUR675/0.93502 = $721.91; total 750+500+400+350+700+721.91 = $3,421.91/mo.
   expect(i.monthlyHome).toBeCloseTo(3421.91,2);
   expect(i.annualHome).toBeCloseTo(41062.92,2);
   const chat=i.overlaps.find(o=>o.category==='Chat')!, docs=i.overlaps.find(o=>o.category==='Docs/Wiki')!;
   expect([chat.keeperMonthly,chat.saveIfOne]).toEqual([500,750]);
   expect([docs.keeperMonthly,docs.saveIfOne]).toEqual([400,350]);
   // Monthly tools $2,221.91 base; Teams $6,000 lump Jan 2027 (+18d), GitHub $8,400 Apr 2027 (+120d).
   expect(i.forecast.map(f=>f.total)).toEqual([2222,8222,2222,2222,10622,2222,2222,2222,2222,2222,2222,2222]);
   expect(i.forecast.reduce((a,f)=>a+f.total,0)).toBe(41064);
   expect(i.concentration.topVendor).toBe('Microsoft');
   expect(i.concentration.topShare).toBeCloseTo(1200/3421.91,4);
   expect(toHome(750,'USD','INR',{USD:1,INR:92.89})).toBe(69667.5);
   expect(toHome(675,'EUR','INR',{USD:1,EUR:0.93502,INR:92.89})).toBeCloseTo(67058.19,2);});
 it('csv parse handles quoted commas and currency symbols; export quotes + formula-safe',()=>{
   const subs=parseCsv('tool,vendor,category,amount,currency,cycle,renewal\n"Slack, Inc",Acme,Chat,"$1,200",USD,annual,2027-01-01\n=Evil,Acme,Chat,100,USD,monthly,bogus');
   expect(subs[0].tool).toBe('Slack, Inc'); expect(subs[0].amount).toBe(1200); expect(subs[0].cycle).toBe('annual');
   expect(subs[1].renewal).toMatch(/^\d{4}-\d{2}-\d{2}$/);
   const out=exportCsv(subs,'USD',{USD:1});
   expect(out).toContain('"Slack, Inc"'); expect(out).toContain("'=Evil");});
});
