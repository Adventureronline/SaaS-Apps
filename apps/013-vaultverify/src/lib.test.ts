import {describe,it,expect} from 'vitest';
import {coverage,drillDue,parseCsv,parseCsvDetailed,parseImport,parseResticSnapshots,parseBorgList,parseAwsBackupCsv,mergeImportedJobs,purgeSample,deriveRpo,rpoAtRestore,exportCsv,makeBackup,makeSampleJobs,makeSampleDrills,refreshSampleDates,sha256Hex,validateJobInput,validateDrillInput,validateImportedData,daysSince,relativeDays,scheduleGraceDays,humanMinutes,formatElapsed,elapsedToRtoMin,isSha256Hex,Job,Drill} from './lib';

const NOW=new Date(2026,11,26,12,0,0); // 2026-12-26 local noon
const job=(p:Partial<Job>={}):Job=>({id:'x',name:'DB',source:'db1',schedule:'daily 02:00',retentionDays:30,lastSuccess:'2026-12-26',owner:'Ops',rtoTargetMin:240,rpoTargetMin:1440,immutable:true,...p});
const drill=(p:Partial<Drill>={}):Drill=>({id:'y',jobId:'x',date:'2026-12-20',result:'pass',rtoActualMin:90,rpoActualMin:600,checksumOk:true,notes:'',...p});

describe('sample data stays relative, never stale, never mixes',()=>{
  it('sample story holds at any "today": 1 verified, gaps explained',()=>{
    for(const now of [new Date(2026,11,26),new Date(2027,5,15),new Date(2028,0,1)]){
      const c=coverage(makeSampleJobs(now),makeSampleDrills(now),now);
      expect(c.verified).toBe(1);expect(c.pct).toBe(33);expect(c.sampleOnly).toBe(true);
      expect(c.findings.some(f=>f.gap.includes('untested 47d'))).toBe(true);
      expect(c.findings.some(f=>f.gap.includes('checksum mismatch'))).toBe(true);
      expect(c.findings.some(f=>f.gap.includes('never restore-tested'))).toBe(true);
      expect(c.findings.some(f=>f.gap.includes('no immutability'))).toBe(true); // j2 mutable
      expect(c.findings.some(f=>f.gap.includes('immutability / air-gap unknown'))).toBe(true); // j3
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
  it('once a real job exists, sample is excluded from coverage/totals/findings/export',()=>{
    const jobs=[...makeSampleJobs(NOW),job()];const drills=[...makeSampleDrills(NOW),drill()];
    const c=coverage(jobs,drills,NOW);
    expect(c.total).toBe(1);expect(c.verified).toBe(1);expect(c.pct).toBe(100);
    expect(c.sampleExcluded).toBe(3);expect(c.findings).toEqual([]);
    const out=exportCsv(jobs,drills,NOW);
    expect(out).not.toContain('SAMPLE');expect(out).not.toContain('Postgres prod');
    expect(drillDue(jobs,drills,NOW)).toEqual([]);
  });
  it('first real import purges sample; purgeSample is exact (inverse: sample-only untouched by coverage)',()=>{
    const inc=parseCsvDetailed('name,source\nReal DB,db9',NOW).jobs;
    const m=mergeImportedJobs(makeSampleJobs(NOW),makeSampleDrills(NOW),inc);
    expect(m.jobs).toHaveLength(1);expect(m.drills).toEqual([]);expect(m.samplePurged).toBe(5);
    const p=purgeSample([job()],[]);expect(p.removed).toBe(0);expect(p.jobs).toHaveLength(1);
  });
});

describe('coverage rules + unknown handling',()=>{
  it('empty vault = unknown / not assessed, never 0%',()=>{
    const c=coverage([],[],NOW);
    expect(c).toMatchObject({verified:0,total:0,assessed:false,findings:[]});
    expect(c.pct).toBeNull();
  });
  it('pass without checksum proof is NOT verified and says why',()=>{
    const c=coverage([job()],[drill({checksumOk:null})],NOW);
    expect(c.verified).toBe(0);expect(c.rows[0].gaps).toContain('checksum not verified in last drill');
  });
  it('unknown immutability and known-mutable both block verified, with distinct wording',()=>{
    const unk=coverage([job({immutable:null})],[drill()],NOW);
    expect(unk.verified).toBe(0);expect(unk.rows[0].gaps).toContain('immutability / air-gap unknown — not assessed');
    const mut=coverage([job({immutable:false})],[drill()],NOW);
    expect(mut.verified).toBe(0);expect(mut.rows[0].gaps.some(g=>g.includes('ransomware'))).toBe(true);
    expect(coverage([job({immutable:undefined})],[drill()],NOW).verified).toBe(0);
  });
  it('unknown targets/retention/last-success/actuals never read as pass or 0',()=>{
    const c=coverage([job({retentionDays:0,rtoTargetMin:0,rpoTargetMin:0,lastSuccess:''})],
      [drill({rtoActualMin:NaN,rpoActualMin:NaN})],NOW);
    expect(c.verified).toBe(0);
    for(const s of ['retention unknown','RTO target unknown','RPO target unknown','last backup success unknown','RTO actual unknown','RPO actual unknown'])
      expect(c.rows[0].gaps.some(g=>g.includes(s)),s).toBe(true);
    // unknown target must not invent an "over target" failure either
    expect(c.rows[0].gaps.some(g=>g.includes('> target'))).toBe(false);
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
  it('RTO/RPO over target with human units',()=>{
    const c=coverage([job()],[drill({rtoActualMin:610,rpoActualMin:1500})],NOW);
    expect(c.rows[0].gaps).toContain('RTO 10h 10m > target 4h');
  });
  it('exact boundaries: 30d verified, 31d not; RTO=target passes, +1 fails',()=>{
    expect(coverage([job()],[drill({date:'2026-11-26'})],NOW).verified).toBe(1);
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
  it('daysSince / relativeDays use calendar days; empty = unknown',()=>{
    expect(daysSince('2026-12-26',NOW)).toBe(0);expect(daysSince('2026-12-25',NOW)).toBe(1);
    expect(daysSince('2026-02-31',NOW)).toBeNull();expect(relativeDays('2026-12-27',NOW)).toBe('tomorrow');
    expect(relativeDays('2027-01-05',NOW)).toContain('future');expect(relativeDays('',NOW)).toBe('unknown');
  });
  it('drill-due digest: never first, then longest untested; fresh drill removes it (inverse)',()=>{
    const jobs=[job({id:'a',name:'A'}),job({id:'b',name:'B'}),job({id:'c',name:'C'})];
    const drills=[drill({id:'d1',jobId:'a',date:'2026-11-01'}),drill({id:'d2',jobId:'c',date:'2026-12-25'})];
    const due=drillDue(jobs,drills,NOW);
    expect(due.map(d=>d.job.name)).toEqual(['B','A']);
    expect(due[0].reason).toBe('never restore-tested');expect(due[1].untestedDays).toBe(55);
    const after=drillDue(jobs,[drill({id:'d3',jobId:'b',date:'2026-12-26'}),...drills],NOW);
    expect(after.map(d=>d.job.name)).toEqual(['A']);
  });
});

describe('derived RPO from backup timestamps',()=>{
  const ts=['2026-12-26T02:00:00Z','2026-12-25T02:00:00Z','2026-12-22T02:00:00Z'];
  it('worst/median interval + age; one point = interval unknown; none = all unknown',()=>{
    const r=deriveRpo(ts,NOW);
    expect(r.count).toBe(3);expect(r.worstIntervalMin).toBe(3*1440);expect(r.medianIntervalMin).toBe(3*1440);
    expect(r.ageMin).toBe(600);
    expect(deriveRpo([ts[0]],NOW).worstIntervalMin).toBeNull();
    expect(deriveRpo([],NOW)).toMatchObject({count:0,ageMin:null,worstIntervalMin:null});
    expect(deriveRpo(['garbage','also bad'],NOW).count).toBe(0);
    expect(deriveRpo([ts[0],ts[0]],NOW).count).toBe(1); // dedupe
  });
  it('coverage flags derived interval over RPO target even when drill RPO was fine',()=>{
    const c=coverage([job({backupTimestamps:ts})],[drill()],NOW);
    expect(c.verified).toBe(0);
    expect(c.rows[0].gaps.some(g=>g.includes('backup interval up to 3d')&&g.includes('derived from 3'))).toBe(true);
    const ok=coverage([job({backupTimestamps:[ts[0],ts[1]]})],[drill()],NOW);
    expect(ok.verified).toBe(1);
  });
  it('rpoAtRestore derives data age; future/garbage point = null (unknown)',()=>{
    expect(rpoAtRestore('2026-12-25T12:00:00Z',NOW)).toBe(1440);
    expect(rpoAtRestore('2027-01-01T00:00:00Z',NOW)).toBeNull();
    expect(rpoAtRestore('not a date',NOW)).toBeNull();
  });
});

describe('validation + edit-in-place',()=>{
  it('job: name/source required, duplicates, bounds, future date; editing self is not a duplicate',()=>{
    const base={name:'DB',source:'db1',retentionDays:30,rtoTargetMin:240,rpoTargetMin:1440};
    expect(validateJobInput(base,[],NOW)).toEqual([]);
    expect(validateJobInput({...base,name:'  '},[],NOW).length).toBeGreaterThan(0);
    expect(validateJobInput({...base,name:'db'},[job()],NOW).some(e=>e.includes('already exists'))).toBe(true);
    expect(validateJobInput(base,[job()],NOW,'x')).toEqual([]); // edit-in-place, same name
    expect(validateJobInput({...base,name:'Other'},[job(),job({id:'z',name:'Other'})],NOW,'x').some(e=>e.includes('already exists'))).toBe(true);
    expect(validateJobInput({...base,rtoTargetMin:0},[],NOW).some(e=>e.includes('RTO'))).toBe(true);
    expect(validateJobInput({...base,lastSuccess:'2027-01-01'},[],NOW).some(e=>e.includes('future'))).toBe(true);
    expect(validateJobInput({...base,lastSuccess:''},[],NOW)).toEqual([]); // unknown allowed, reads unknown
  });
  it('drill: job must exist, actuals bounded, date real and not future',()=>{
    expect(validateDrillInput({jobId:'x',result:'pass',rtoActualMin:60,rpoActualMin:60,date:'2026-12-26'},[job()],NOW)).toEqual([]);
    expect(validateDrillInput({jobId:'',result:'pass',rtoActualMin:60,rpoActualMin:60},[job()],NOW).length).toBeGreaterThan(0);
    expect(validateDrillInput({jobId:'gone',result:'pass',rtoActualMin:60,rpoActualMin:60},[job()],NOW).length).toBeGreaterThan(0);
    expect(validateDrillInput({jobId:'x',result:'pass',rtoActualMin:-1,rpoActualMin:60},[job()],NOW).length).toBeGreaterThan(0);
    expect(validateDrillInput({jobId:'x',result:'pass',rtoActualMin:60,rpoActualMin:60,date:'2027-01-01'},[job()],NOW).some(e=>e.includes('future'))).toBe(true);
  });
  it('timer helpers: hh:mm:ss and ceil minutes',()=>{
    expect(formatElapsed(0)).toBe('00:00:00');expect(formatElapsed(3661)).toBe('01:01:01');
    expect(elapsedToRtoMin(20)).toBe(1);expect(elapsedToRtoMin(61)).toBe(2);expect(elapsedToRtoMin(3600)).toBe(60);
    expect(humanMinutes(45)).toBe('45m');expect(humanMinutes(1440)).toBe('1d');expect(humanMinutes(NaN)).toBe('unknown');
  });
});

describe('importers: real shapes, bad rows skipped+counted, unknowns stay unknown',()=>{
  it('csv: quoted commas, spaced headers; bad values left unknown, never faked fresh',()=>{
    const {jobs,errors,skipped}=parseCsvDetailed('Name,Source,Owner,Last Success,RTO,Immutable\n"DB, prod nightly",db1,Ops,2026-12-25,120,yes\nBad date,db2,Ops,31-12-2026,-4,maybe\n,db3,Ops,,,',NOW);
    expect(jobs[0].name).toBe('DB, prod nightly');expect(jobs[0].rtoTargetMin).toBe(120);expect(jobs[0].immutable).toBe(true);
    expect(jobs[1].lastSuccess).toBe('');expect(jobs[1].rtoTargetMin).toBe(0);expect(jobs[1].immutable).toBeNull();
    expect(skipped).toBe(1);expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(parseCsv('name\nOnly name')[0].rpoTargetMin).toBe(0);
    expect(parseCsvDetailed('foo,bar\na,b').errors[0]).toContain('name');
    expect(jobs[0].provenance).toBe('CSV import');expect(jobs[0].importedAt).toBe(NOW.toISOString());
  });
  const restic=JSON.stringify([
    {time:'2026-12-26T02:00:00.123456789+00:00',parent:'a',tree:'b',paths:['/srv/db'],hostname:'db-prod-1',username:'root',tags:[],id:'abc',short_id:'abc'},
    {time:'2026-12-25T02:00:00+00:00',paths:['/srv/db'],hostname:'db-prod-1',id:'def'},
    {time:'2026-12-24T02:00:00+00:00',paths:['/home'],hostname:'ws-1',id:'ghi'},
    {paths:['/x'],hostname:'broken'},
    {time:'not-a-time',paths:['/srv/db'],hostname:'db-prod-1'},
    {time:'2027-06-01T02:00:00+00:00',paths:['/srv/db'],hostname:'db-prod-1'},
  ]);
  it('restic snapshots --json: grouped by host+paths, timestamps kept, bad/future skipped',()=>{
    const r=parseImport(restic,'snapshots.json',NOW);
    expect(r.format).toContain('restic');expect(r.jobs).toHaveLength(2);
    const db=r.jobs.find(j=>j.source==='db-prod-1')!;
    expect(db.backupTimestamps).toHaveLength(2);expect(db.lastSuccess).toBe('2026-12-26');
    expect(db.schedule).toContain('daily');expect(db.immutable).toBeNull();expect(db.rtoTargetMin).toBe(0);
    expect(db.provenance).toContain('restic');expect(r.skipped).toBe(1);
    expect(r.errors.some(e=>e.includes('future'))).toBe(true);
    expect(parseResticSnapshots({nope:1},NOW).jobs).toEqual([]);
    expect(parseImport('[{broken json','x.json',NOW).errors[0]).toContain('does not parse');
  });
  it('borg list --json: series-grouped, repo provenance, credentials redacted',()=>{
    const borg=JSON.stringify({archives:[
      {archive:'db-prod-2026-12-26T02:00:00',name:'db-prod-2026-12-26T02:00:00',id:'1',start:'2026-12-26T02:00:00.000000',end:'2026-12-26T02:10:00'},
      {name:'db-prod-2026-12-19T02:00:00',id:'2',start:'2026-12-19T02:00:00.000000'},
      {name:'no-time-archive',id:'3'},
    ],repository:{id:'r1',location:'ssh://backup:hunter2@vault.example.com/repo'}});
    const r=parseImport(borg,'borg.json',NOW);
    expect(r.format).toContain('borg');expect(r.jobs).toHaveLength(1);
    expect(r.jobs[0].name).toBe('borg db-prod');expect(r.jobs[0].backupTimestamps).toHaveLength(2);
    expect(r.jobs[0].schedule).toContain('weekly');expect(r.skipped).toBe(1);
    expect(JSON.stringify(r.jobs)).not.toContain('hunter2');
    const text=parseBorgList('db-prod-2026-12-26 Sat, 2026-12-26 02:00:00 abc123\ngarbage line here',NOW);
    expect(text.jobs).toHaveLength(1);expect(text.skipped).toBe(1);
  });
  it('AWS Backup job-report CSV: only COMPLETED is evidence, failures counted',()=>{
    const csv=['Job ID,Backup Vault Name,Resource Type,Resource ID,Status,Creation Date,Completion Date,Recovery Point ARN',
      'j1,prod-vault,RDS,arn:aws:rds:eu:1:db:orders,COMPLETED,2026-12-26 02:00:00 UTC,2026-12-26 02:20:00 UTC,arn:rp1',
      'j2,prod-vault,RDS,arn:aws:rds:eu:1:db:orders,COMPLETED,2026-12-25 02:00:00 UTC,2026-12-25 02:20:00 UTC,arn:rp2',
      'j3,prod-vault,RDS,arn:aws:rds:eu:1:db:orders,FAILED,2026-12-24 02:00:00 UTC,,',
      'j4,prod-vault,EBS,vol-123,COMPLETED,not-a-date,also-not,',
      ',,,,,,,'].join('\n');
    const r=parseImport(csv,'backup-jobs.csv',NOW);
    expect(r.format).toContain('AWS Backup');expect(r.jobs).toHaveLength(1);
    expect(r.jobs[0].backupTimestamps).toHaveLength(2);expect(r.jobs[0].name).toContain('orders');
    expect(r.jobs[0].immutable).toBeNull(); // vault lock not in report = unknown
    expect(r.errors.some(e=>e.includes('1 non-completed'))).toBe(true);
    expect(r.skipped).toBeGreaterThanOrEqual(2);
    expect(parseAwsBackupCsv('a,b\n1,2',NOW).jobs).toEqual([]);
  });
  it('re-import dedupes and refreshes evidence without clobbering hand-set fields (inverse of double-count)',()=>{
    const first=parseImport(restic,'s.json',NOW);
    const m1=mergeImportedJobs([],[],first.jobs);
    const edited=m1.jobs.map(j=>j.source==='db-prod-1'?{...j,rtoTargetMin:240,rpoTargetMin:1440,retentionDays:35,immutable:true as boolean|null,owner:'Platform'}:j);
    const newer2=JSON.stringify([{time:'2026-12-26T08:00:00+00:00',paths:['/srv/db'],hostname:'db-prod-1',id:'new'},
      {time:'2026-12-26T02:00:00.123456789+00:00',paths:['/srv/db'],hostname:'db-prod-1',id:'abc'}]);
    const m2=mergeImportedJobs(edited,[],parseImport(newer2,'s.json',NOW).jobs);
    expect(m2.added).toBe(0);expect(m2.updated).toBe(1);expect(m2.jobs).toHaveLength(2);
    const db=m2.jobs.find(j=>j.source==='db-prod-1')!;
    expect(db.backupTimestamps).toHaveLength(3); // union, duplicate point not doubled
    expect(db.rtoTargetMin).toBe(240);expect(db.immutable).toBe(true);expect(db.owner).toBe('Platform');
    const m3=mergeImportedJobs(m2.jobs,[],parseImport(newer2,'s.json',NOW).jobs);
    expect(m3.jobs.find(j=>j.source==='db-prod-1')!.backupTimestamps).toHaveLength(3); // idempotent
  });
  it('VaultVerify backup fed to job import is redirected, not half-imported',()=>{
    const r=parseImport(JSON.stringify(makeBackup([job()],[drill()],NOW)),'backup.json',NOW);
    expect(r.jobs).toEqual([]);expect(r.errors[0]).toContain('Restore JSON');
  });
});

describe('export, backup round-trip, hostile input',()=>{
  it('export quotes commas/quotes, guards formulas, labels SAMPLE, shows provenance/unknown',()=>{
    const j=[job({name:'=HYPERLINK("javascript:alert(1)")',sample:true,immutable:null,provenance:'restic snapshots --json import',importedAt:'2026-12-26T10:00:00Z'})];
    const out=exportCsv(j,[],NOW);
    expect(out).toContain(`"'=HYPERLINK`);expect(out).toContain(',SAMPLE,');
    expect(out).toContain('unknown');expect(out).toContain('restic snapshots');
  });
  it('backup round-trip: export → validate → re-export is stable, incl. new fields',()=>{
    const jobs=[job({backupTimestamps:['2026-12-26T02:00:00.000Z','2026-12-25T02:00:00.000Z'],
      provenance:'borg list import',importedAt:'2026-12-26T10:00:00.000Z',externalKey:'borg|repo|db'})];
    const drills=[drill({rpoSource:'derived',backupPointAt:'2026-12-25T02:00:00.000Z'})];
    const backup=makeBackup(jobs,drills,NOW);
    expect(backup.version).toBe('0.3.0');expect(backup.containsSample).toBe(false);
    const restored=validateImportedData(JSON.parse(JSON.stringify(backup)));
    expect(restored.jobs[0]).toMatchObject({immutable:true,externalKey:'borg|repo|db',provenance:'borg list import'});
    expect(restored.jobs[0].backupTimestamps).toHaveLength(2);
    expect(restored.drills[0]).toMatchObject({rpoSource:'derived',backupPointAt:'2026-12-25T02:00:00.000Z'});
    expect(makeBackup(restored.jobs,restored.drills,NOW)).toEqual(backup);
    expect(coverage(restored.jobs,restored.drills,NOW).verified).toBe(1);
  });
  it('secrets never survive backup export or restore; sample labelled in backup',()=>{
    const dirty:any={...job(),password:'hunter2',apiKey:'sk-live-123',source:'ssh://u:p@host/repo token=abc123'};
    const backup=makeBackup([dirty],[{...drill(),secret:'nope'} as any],NOW);
    const text=JSON.stringify(backup);
    expect(text).not.toContain('hunter2');expect(text).not.toContain('sk-live');expect(text).not.toContain('abc123');expect(text).not.toContain('nope');
    const restored=validateImportedData({jobs:[{...job(),password:'hunter2'}],drills:[drill()]});
    expect(JSON.stringify(restored)).not.toContain('hunter2');
    expect(makeBackup(makeSampleJobs(NOW),makeSampleDrills(NOW),NOW).containsSample).toBe(true);
    expect(exportCsv([dirty],[],NOW)).not.toContain('hunter2');
  });
  it('JSON import validation rejects garbage and orphan drills; duplicate ids remapped',()=>{
    expect(()=>validateImportedData(null)).toThrow();
    expect(()=>validateImportedData({jobs:[],drills:[{jobId:'nope',result:'pass'}]})).toThrow(/not in the backup/);
    const ok=validateImportedData({jobs:[job(),job({name:'B'})],drills:[drill()]});
    expect(ok.jobs[0].id).not.toBe(ok.jobs[1].id);expect(ok.drills[0].checksumOk).toBe(true);
    const legacy=validateImportedData({jobs:[{id:'a',name:'Old',source:'s',schedule:'daily',retentionDays:30,lastSuccess:'2026-12-26',owner:'',rtoTargetMin:240,rpoTargetMin:1440}],
      drills:[{id:'d',jobId:'a',date:'2026-12-20',result:'pass',rtoActualMin:10,rpoActualMin:10,checksumOk:true,notes:''}]});
    expect(legacy.jobs[0].immutable).toBeNull(); // pre-0.3 backup: unknown, not assumed safe
    expect(coverage(legacy.jobs,legacy.drills,NOW).verified).toBe(0);
  });
  it('sha256 known vector + hash format check',async()=>{
    expect(await sha256Hex(new TextEncoder().encode('abc').buffer as ArrayBuffer)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(isSha256Hex('BA7816BF 8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD')).toBe(true);
    expect(isSha256Hex('ba7816')).toBe(false);
  });
});
