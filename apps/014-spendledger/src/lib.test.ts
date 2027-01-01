import {describe,it,expect} from 'vitest';
import {intelligence,parseCsv,exportCsv,sampleSubs,makeSampleSubs,toHome,fxStatus,daysUntil,relativeDays,Sub,mergeSubs,purgeMixedSamples,updateSub,priceChange,parseStatementCsv,detectRecurring,proposalToSub,exportIcs,icsEvents,makeBackup,parseBackup,csvSafe} from './lib';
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
   expect(m.forecast.slice(0,3).map(f=>f.total)).toEqual([100,100,54]); // Dec, Jan, Feb prorated 15/28 (mid-month end, never full)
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
describe('advance v0.3.0',()=>{
 it('first real add/import auto-clears samples; re-import dedupes',()=>{
   const samples=makeSampleSubs(new Date(2027,0,1));
   const real=base({id:'r1',tool:'RealTool'});
   const r=mergeSubs(samples,[real]);
   expect(r.purgedSamples).toBe(6); expect(r.subs).toHaveLength(1); expect(r.subs[0].sample).toBeUndefined();
   const again=mergeSubs(r.subs,[base({id:'r2',tool:'realtool'})]);
   expect(again.added).toBe(0); expect(again.duplicates).toBe(1); expect(again.subs).toHaveLength(1);
   expect(purgeMixedSamples([...samples,real])).toEqual([real]);
   expect(purgeMixedSamples(samples)).toHaveLength(6); });
 it('edit-in-place records price history and flags increase',()=>{
   const edited=updateSub([base({id:'a',amount:100})],'a',{amount:125,owner:'New'},'2027-02-01');
   expect(edited[0].owner).toBe('New');
   expect(edited[0].priceHistory).toEqual([
     {date:'',amount:100,source:'before edit (date unknown)'},
     {date:'2027-02-01',amount:125,source:'manual edit'}]);
   expect(priceChange(edited[0])?.pct).toBe(25);
   const i=intelligence(edited,'USD',{USD:1});
   expect(i.findings.some(f=>f.includes('Price increase')&&f.includes('25.0%'))).toBe(true);
   // Inverse: editing back down is a decrease, not an increase.
   const back=updateSub(edited,'a',{amount:100},'2027-03-01');
   expect(priceChange(back[0])?.pct).toBe(-20); });
 it('statement CSV: bank shape, credits skipped, recurring proposed, one-off not',()=>{
   const csv=['Date,Description,Amount,Currency',
     '2026-10-05,NETFLIX.COM,-15.99,USD','2026-11-05,NETFLIX.COM,-15.99,USD',
     '2026-12-05,NETFLIX.COM,-17.99,USD','2026-12-10,AMAZON MARKETPLACE,-42.00,USD',
     '2026-12-01,SALARY,3000.00,USD','2026-11-20,GROCERY STORE,-80.00,USD',
     '2026-12-20,GROCERY STORE,-35.00,USD'].join('\n');
   const parsed=parseStatementCsv(csv);
   expect(parsed.txns).toHaveLength(6); expect(parsed.skipped).toBe(1); // salary credit
   const props=detectRecurring(parsed.txns);
   expect(props.map(p=>p.merchant)).toEqual(['NETFLIX.COM']); // one-off + varying grocery excluded
   expect(props[0].count).toBe(3); expect(props[0].amount).toBe(17.99);
   expect(props[0].changePct).toBeCloseTo(12.5,1);
   expect(props[0].nextRenewal).toBe('2027-01-05');
   const sub=proposalToSub(props[0]);
   expect(sub.priceHistory?.map(h=>h.amount)).toEqual([15.99,15.99,17.99]);
   expect(priceChange(sub)?.pct).toBeCloseTo(12.5,1); });
 it('statement CSV: card/debit-credit shapes, aliases, slash dates, dedupe',()=>{
   const card=['Transaction Date,Merchant,Debit,Credit',
     '05/10/2026,POS SLACK,750.00,','05/11/2026,POS SLACK,750.00,',
     '05/12/2026,POS SLACK,825.00,','06/12/2026,PAYMENT RECEIVED,,2000.00',
     '05/12/2026,POS SLACK,825.00,'].join('\n'); // exact duplicate row deduped
   const parsed=parseStatementCsv(card,'USD');
   expect(parsed.txns).toHaveLength(3);
   expect(parsed.txns[0]).toMatchObject({date:'2026-10-05',merchant:'SLACK',amount:750});
   const props=detectRecurring(parsed.txns,[base({tool:'Slack',vendor:'Salesforce'})]);
   expect(props).toHaveLength(1); expect(props[0].alreadyTracked).toBe(true);
   expect(props[0].lastChangePct).toBe(10);
   const us=parseStatementCsv('Posted Date,Payee,Amount\n12/25/2026,FIGMA,15\n01/25/2027,FIGMA,15');
   expect(us.txns[0].date).toBe('2026-12-25'); // MM/DD inferred from 25
   expect(detectRecurring(us.txns)).toHaveLength(1);
   expect(parseStatementCsv('foo,bar\n1,2').txns).toEqual([]); // unknown shape = unknown, not guessed
   expect(parseStatementCsv('').txns).toEqual([]); });
 it('recurring detection rejects irregular cadence and wild amounts',()=>{
   const mk=(date:string,amount:number)=>({date,description:'X',merchant:'X',amount,currency:'USD'});
   expect(detectRecurring([mk('2026-01-01',10),mk('2026-01-08',10),mk('2026-03-01',10)])).toEqual([]);
   expect(detectRecurring([mk('2026-01-01',10),mk('2026-02-01',40)])).toEqual([]);
   expect(detectRecurring([mk('2026-01-01',10)])).toEqual([]); });
 it('ics export: renewal + notice deadline, sample labelled, escaped, past rolled',()=>{
   const now=new Date(2027,0,1);
   const subs=[base({id:'a',tool:'Slack, Inc; Ops',renewal:'2027-02-15',noticeDays:30}),
     base({id:'b',tool:'OldMonthly',renewal:'2026-11-10',noticeDays:7}),
     base({id:'c',tool:'SampleTool',renewal:'2027-03-01',noticeDays:0,sample:true}),
     base({id:'d',tool:'Expired',renewal:'2026-12-01',autoRenew:false}),
     base({id:'e',tool:'javascript:alert(1)',renewal:'2027-02-01',noticeDays:0})];
   const ev=icsEvents(subs,now);
   expect(ev.some(e=>e.date==='2027-02-15'&&e.summary.includes('renews'))).toBe(true);
   expect(ev.some(e=>e.date==='2027-01-16'&&e.summary.includes('Notice deadline'))).toBe(true);
   expect(ev.some(e=>e.summary.includes('OldMonthly')&&e.date==='2027-01-10')).toBe(true); // rolled forward
   expect(ev.some(e=>e.summary.includes('[SAMPLE] SampleTool'))).toBe(true);
   expect(ev.some(e=>e.summary.includes('Expired'))).toBe(false);
   const ics=exportIcs(subs,now);
   expect(ics).toContain('BEGIN:VCALENDAR'); expect(ics).toContain('Slack\\, Inc\\; Ops');
   expect(ics).toContain('DTSTART;VALUE=DATE:20270215');
   expect(ics).not.toContain('href'); expect(ics.split('\r\n').every(l=>l.length<=75)).toBe(true); });
 it('backup round-trip restores exactly; secrets/unsafe fields dropped; dedupe+skip counted',()=>{
   const subs=[base({id:'a',tool:'Slack',priceHistory:[{date:'2026-01-01',amount:700},{date:'2027-01-01',amount:750}]}),
     base({id:'b',tool:'SampleTool',sample:true,amount:10})];
   const text=JSON.stringify(makeBackup({subs,home:'INR',rates:{USD:1,INR:92.89},
     fxDate:'2026-12-24',fxCheckedAt:'2026-12-26T10:00:00.000Z',fxSource:'Frankfurter (ECB daily reference)'}));
   const back=parseBackup(text);
   expect(back.subs).toEqual(subs); expect(back.home).toBe('INR');
   expect(back.fxDate).toBe('2026-12-24'); expect(back.fxCheckedAt).toContain('2026-12-26');
   const hostile=JSON.stringify({subs:[
     {...base({id:'x',tool:'Evil'}),apiKey:'sk_live_secret',url:'javascript:alert(1)'},
     base({id:'y',tool:'Evil'}),{tool:'NoAmount'},{tool:'BadCycle',amount:5,cycle:'weekly'}],
     home:'USD',rates:{USD:1,EUR:-2,XXX:'nope'}});
   const parsed=parseBackup(hostile);
   expect(parsed.subs).toHaveLength(1); expect(parsed.duplicates).toBe(1); expect(parsed.skipped).toBe(2);
   expect(JSON.stringify(parsed)).not.toContain('sk_live_secret');
   expect(JSON.stringify(parsed)).not.toContain('javascript:');
   expect(parsed.rates).toEqual({USD:1});
   expect(()=>parseBackup('not json')).toThrow(); expect(()=>parseBackup('{}')).toThrow();
   // Old-shape backup (pre-0.3.0) still restores.
   expect(parseBackup(JSON.stringify({subs:[base({})],home:'USD',rates:{USD:1},fxDate:''})).subs).toHaveLength(1); });
 it('exports label sample + fx basis; formula injection neutralized incl. leading space',()=>{
   const out=exportCsv([base({tool:' =2+5',sample:true}),base({id:'b',tool:'\t@SUM(A1)',amount:5})],
     'USD',{USD:1},'sample-rates-flagged');
   expect(out).toContain('SAMPLE'); expect(out).toContain('sample-rates-flagged');
   expect(out).toContain("'=2+5"); expect(out).not.toMatch(/(^|,)\s*=2\+5/);
   expect(csvSafe('  +cmd')).toBe("'+cmd"); expect(csvSafe('Normal')).toBe('Normal');
   // CSV round-trip keeps sample + price history labels.
   const rt=parseCsv(exportCsv([base({sample:true,priceHistory:[{date:'2026-01-01',amount:90},{date:'2027-01-01',amount:100}]})],'USD',{USD:1}));
   expect(rt[0].sample).toBe(true); expect(rt[0].priceHistory?.map(h=>h.amount)).toEqual([90,100]); });
 it('fx provenance: checked-at shown; failed fetch never live',()=>{
   const now=new Date(2026,11,26);
   expect(fxStatus('2026-12-24',now,false,'26 Dec 2026, 10:00').label).toContain('Checked 26 Dec 2026');
   expect(fxStatus('2026-12-24',now,true).kind).toBe('stale');
   expect(fxStatus('',now,true).kind).toBe('sample'); });
});
