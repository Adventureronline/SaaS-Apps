import {describe,it,expect} from 'vitest';
import {coverage,parseCsv,parseCsvDetailed,exportCsv,makeSampleJobs,makeSampleDrills,refreshSampleDates,sha256Hex,validateJobInput,validateDrillInput,validateImportedData,daysSince,relativeDays,scheduleGraceDays,humanMinutes,formatElapsed,elapsedToRtoMin,isSha256Hex,Job,Drill} from './lib';

const NOW=new Date(2026,11,26); // 2026-12-26 local
const job=(p:Partial<Job>={}):Job=>({id:'x',name:'DB',source:'db1',schedule:'daily 02:00',retentionDays:30,lastSuccess:'2026-12-26',owner:'Ops',rtoTargetMin:240,rpoTargetMin:1440,...p});
const drill=(p:Partial<Drill>={}):Drill=>({id:'y',jobId:'x',date:'2026-12-20',result:'pass',rtoActualMin:90,rpoActualMin:600,checksumOk:true,notes:'',...p});

describe('sample data stays relative, never stale',()=>{
  it('sample story holds at any "today": 1 verified, gaps explained',()=>{
    for(const now of [new Date(2026,11,26),new Date(2027,5,15),new Date(2028,0,1)]){
      const c=coverage(makeSampleJobs(now),makeSampleDrills(now),now);
      expect(c.verified).toBe(1);expect(c.pct).toBe(33);
      expect(c.findings.some(f=>f.gap.includes('untested 47d'))).toBe(true);
      expect(c.findings.some(f=>f.gap.includes('checksum mismatch'))).toBe(true);
      expect(c.findings.some(f=>f.gap.includes('never restore-tested'))).toBe(true);
      // weekly CRM job 6d since success must NOT flag stale backup
      expect(c.findings.some(f=>f.job==='CRM SaaS export'&&f.gap.includes('last backup'))).toBe(false);
      expect(c.findings.every(f=>f.sample)).toBe(true);
    }
  });
  it('refreshSampleDates re-dates stored samples, leaves real rows alone',()=>{
    const staleJobs=makeSampleJobs(new Date(2020,0,1));const staleDrills=makeSampleDrills(new Date(2020,0,1));
    const real=job({id:'real',lastSuccess:'2020-01-01'});
    const r=refreshSampleDates([...staleJobs,real],staleDrills,NOW);
    expect(coverage(r.jobs.slice(0,3),r.drills,NOW).verified).toBe(1);
    expect(r.jobs[3].lastSuccess).toBe('2020-01-01');
  });
});

describe('coverage rules',()=>{
  it('pass without checksum proof is NOT verified and says why',()=>{
    const c=coverage([job()],[drill({checksumOk:null})],NOW);
    expect(c.verified).toBe(0);expect(c.rows[0].gaps).toContain('checksum not verified in last drill');
  });
  it('partial drill explains the gap',()=>{
    const c=coverage([job()],[drill({result:'partial'})],NOW);
    expect(c.verified).toBe(0);expect(c.rows[0].gaps.some(g=>g.includes('partial'))).toBe(true);
  });
  it('future / invalid dates are gaps, not verified, not crashes',()=>{
    expect(coverage([job()],[drill({date:'2027-01-10'})],NOW).verified).toBe(0);
    expect(coverage([job({lastSuccess:'2026-02-31'})],[drill()],NOW).rows[0].gaps.some(g=>g.includes('invalid'))).toBe(true);
    expect(coverage([job()],[drill({date:'not-a-date'})],NOW).verified).toBe(0);
  });
  it('schedule-aware backup staleness',()=>{
    expect(scheduleGraceDays('weekly')).toBe(8);expect(scheduleGraceDays('daily 02:00')).toBe(2);
    expect(coverage([job({schedule:'weekly',lastSuccess:'2026-12-20'})],[drill()],NOW).rows[0].gaps).toEqual([]);
    expect(coverage([job({lastSuccess:'2026-12-20'})],[drill()],NOW).rows[0].gaps.some(g=>g.includes('last backup success 6d ago'))).toBe(true);
  });
  it('RTO/RPO over target with human units; empty vault is 0%',()=>{
    const c=coverage([job()],[drill({rtoActualMin:610,rpoActualMin:1500})],NOW);
    expect(c.rows[0].gaps).toContain('RTO 10h 10m > target 4h');
    expect(coverage([],[],NOW)).toMatchObject({verified:0,total:0,pct:0,findings:[]});
  });
  it('exact boundaries: 30d verified, 31d not; RTO=target passes, +1 fails',()=>{
    expect(coverage([job()],[drill({date:'2026-11-26'})],NOW).verified).toBe(1); // exactly 30d
    const c31=coverage([job()],[drill({date:'2026-11-25'})],NOW);
    expect(c31.verified).toBe(0);expect(c31.rows[0].gaps).toContain('untested 31d (>30)');
    expect(coverage([job()],[drill({rtoActualMin:240,rpoActualMin:1440})],NOW).verified).toBe(1);
    expect(coverage([job()],[drill({rtoActualMin:241})],NOW).verified).toBe(0);
    expect(coverage([job()],[drill({rpoActualMin:1441})],NOW).verified).toBe(0);
    expect(coverage([job(),job({id:'z',name:'B'})],[drill()],NOW).pct).toBe(50);
  });
  it('same-day drills: most recently recorded (first in list) wins',()=>{
    const newerFail=drill({id:'new',result:'fail'});const olderPass=drill({id:'old'});
    const c=coverage([job()],[newerFail,olderPass],NOW);
    expect(c.rows[0].last?.id).toBe('new');expect(c.verified).toBe(0);
    expect(coverage([job()],[olderPass,newerFail],NOW).verified).toBe(1);
  });
  it('daysSince / relativeDays use calendar days',()=>{
    expect(daysSince('2026-12-26',NOW)).toBe(0);expect(daysSince('2026-12-25',NOW)).toBe(1);
    expect(daysSince('2026-02-31',NOW)).toBeNull();expect(relativeDays('2026-12-27',NOW)).toBe('tomorrow');expect(relativeDays('2027-01-05',NOW)).toContain('future');
  });
});

describe('validation',()=>{
  it('job: name/source required, duplicates, RTO/RPO/retention bounds, future date',()=>{
    const base={name:'DB',source:'db1',retentionDays:30,rtoTargetMin:240,rpoTargetMin:1440};
    expect(validateJobInput(base,[],NOW)).toEqual([]);
    expect(validateJobInput({...base,name:'  '},[],NOW).length).toBeGreaterThan(0);
    expect(validateJobInput({...base,name:'db'},[job()],NOW).some(e=>e.includes('already exists'))).toBe(true);
    expect(validateJobInput({...base,rtoTargetMin:0},[],NOW).some(e=>e.includes('RTO'))).toBe(true);
    expect(validateJobInput({...base,rpoTargetMin:-5},[],NOW).some(e=>e.includes('RPO'))).toBe(true);
    expect(validateJobInput({...base,retentionDays:NaN},[],NOW).length).toBeGreaterThan(0);
    expect(validateJobInput({...base,lastSuccess:'2027-01-01'},[],NOW).some(e=>e.includes('future'))).toBe(true);
  });
  it('drill: job must exist, actuals bounded',()=>{
    expect(validateDrillInput({jobId:'x',result:'pass',rtoActualMin:60,rpoActualMin:60},[job()])).toEqual([]);
    expect(validateDrillInput({jobId:'',result:'pass',rtoActualMin:60,rpoActualMin:60},[job()]).length).toBeGreaterThan(0);
    expect(validateDrillInput({jobId:'gone',result:'pass',rtoActualMin:60,rpoActualMin:60},[job()]).length).toBeGreaterThan(0);
    expect(validateDrillInput({jobId:'x',result:'pass',rtoActualMin:-1,rpoActualMin:60},[job()]).length).toBeGreaterThan(0);
  });
  it('timer helpers: hh:mm:ss and ceil minutes',()=>{
    expect(formatElapsed(0)).toBe('00:00:00');expect(formatElapsed(3661)).toBe('01:01:01');
    expect(elapsedToRtoMin(20)).toBe(1);expect(elapsedToRtoMin(61)).toBe(2);expect(elapsedToRtoMin(3600)).toBe(60);
    expect(humanMinutes(45)).toBe('45m');expect(humanMinutes(1440)).toBe('1d');expect(humanMinutes(10080)).toBe('7d');
  });
});

describe('csv + checksum + import',()=>{
  it('csv import tolerant: quoted commas, spaced headers, bad rows reported',()=>{
    const {jobs,errors}=parseCsvDetailed('Name,Source,Owner,Last Success,RTO\n"DB, prod nightly",db1,Ops,2026-12-25,120\nBad date,db2,Ops,31-12-2026,-4\n,db3,Ops,,',NOW);
    expect(jobs[0].name).toBe('DB, prod nightly');expect(jobs[0].rtoTargetMin).toBe(120);
    expect(jobs[1].lastSuccess).toBe('2026-12-26');expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(parseCsv('name\nOnly name')[0].name).toBe('Only name');
    expect(parseCsvDetailed('foo,bar\na,b').errors[0]).toContain('name');
  });
  it('export quotes commas/quotes, guards formulas, marks SAMPLE',()=>{
    const j=[job({name:'=evil, "x"',sample:true})];
    const out=exportCsv(j,[],NOW);
    expect(out).toContain(`"'=evil, ""x"""`);expect(out).toContain(',SAMPLE,');
  });
  it('sha256 known vector + hash format check',async()=>{
    expect(await sha256Hex(new TextEncoder().encode('abc').buffer as ArrayBuffer)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(isSha256Hex('BA7816BF 8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD')).toBe(true);
    expect(isSha256Hex('ba7816')).toBe(false);
  });
  it('JSON import validation rejects garbage and orphan drills',()=>{
    expect(()=>validateImportedData(null)).toThrow();
    expect(()=>validateImportedData({jobs:[],drills:[{jobId:'nope',result:'pass'}]})).toThrow(/not in the backup/);
    const ok=validateImportedData({jobs:[job()],drills:[drill()]});
    expect(ok.jobs[0].name).toBe('DB');expect(ok.drills[0].checksumOk).toBe(true);
  });
});
