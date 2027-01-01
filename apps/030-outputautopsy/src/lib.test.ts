import { describe, it, expect } from 'vitest';
import { summarize, analyze, parseImport, postmortem, summaryMarkdown, exportJSON,
         estimateDraft, sample, type Incident } from './lib';

const NOW = new Date('2027-01-15T12:00:00Z');
const inc = (p: Partial<Incident>): Incident => ({
  id:'x', date:'2027-01-10', model:'m1', promptSummary:'p', badOutput:'bad',
  expectedOutput:'good', category:'hallucination', severity:'sev2',
  usersAffected:10, detectedBy:'user', status:'open', rootCause:'', fix:'',
  regressionTest:'unknown', resolvedDate:'', actionItems:[], link:'', ...p,
});

describe('OutputAutopsy core', () => {
  it('future-dated incident flagged, age never negative', () => {
    const a = analyze(inc({date:'2027-02-01'}), NOW, new Set());
    expect(a.futureDated).toBe(true);
    expect(a.ageDays).toBeNull();
    expect(a.warnings.join(' ')).toMatch(/Future-dated/);
  });
  it('open critical aging hand-checked', () => {
    const s = summarize([inc({id:'a',date:'2027-01-05',severity:'sev1',status:'open'}),
                         inc({id:'b',date:'2027-01-14',severity:'sev3',status:'open'})], NOW);
    expect(s.openCritical).toEqual([{id:'a',model:'m1',severity:'sev1',ageDays:10}]);
  });
  it('closed without fix warns; closed with fix + regression test is clean (inverse)', () => {
    const bad = analyze(inc({status:'closed',fix:'',rootCause:'r',regressionTest:'yes'}), NOW, new Set());
    expect(bad.warnings.join(' ')).toMatch(/Closed without/);
    const good = analyze(inc({status:'closed',fix:'shipped guardrail',rootCause:'r',regressionTest:'yes'}), NOW, new Set());
    expect(good.warnings).toEqual([]);
  });
  it('fixed without regression test warns', () => {
    const a = analyze(inc({status:'fixed',fix:'f',rootCause:'r',regressionTest:'no'}), NOW, new Set());
    expect(a.warnings.join(' ')).toMatch(/without a regression test/);
  });
  it('repeat detection hand-checked: same category+model ≥2 only', () => {
    const s = summarize([
      inc({id:'1',category:'hallucination',model:'m1'}),
      inc({id:'2',category:'hallucination',model:'M1'}),
      inc({id:'3',category:'hallucination',model:'m2'}),
      inc({id:'4',category:'toxic',model:'m1'}),
      inc({id:'5',category:'unknown',model:'m1'}),
      inc({id:'6',category:'unknown',model:'m1'}),
    ], NOW);
    expect(s.repeats).toHaveLength(1);
    expect(s.repeats[0]).toMatchObject({category:'hallucination',count:2,ids:['1','2']});
    expect(s.analyses['1'].repeat).toBe(true);
    expect(s.analyses['3'].repeat).toBe(false);
  });
  it('MTTR hand-checked and unknown without resolved dates', () => {
    const s = summarize([
      inc({id:'1',date:'2027-01-01',status:'closed',resolvedDate:'2027-01-05',fix:'f',rootCause:'r',regressionTest:'yes'}),
      inc({id:'2',date:'2027-01-01',status:'fixed',resolvedDate:'2027-01-03',fix:'f',rootCause:'r',regressionTest:'yes'}),
      inc({id:'3',date:'2027-01-01',status:'closed',resolvedDate:'',fix:'f',rootCause:'r',regressionTest:'yes'}),
    ], NOW);
    expect(s.mttrDays).toBe(3); expect(s.mttrCount).toBe(2);
    expect(summarize([inc({})], NOW).mttrDays).toBeNull();
  });
  it('overdue action items flagged, done/future not', () => {
    const a = analyze(inc({actionItems:[
      {text:'late',due:'2027-01-10',done:false},
      {text:'done late',due:'2027-01-10',done:true},
      {text:'future',due:'2027-01-20',done:false},
    ]}), NOW, new Set());
    expect(a.overdueActions.map(x=>x.text)).toEqual(['late']);
  });
  it('severity-weighted weekly trend hand-checked, future excluded', () => {
    // 2027-01-04 is a Monday; sev1=8 + sev4=1 = 9 that week.
    const s = summarize([
      inc({id:'1',date:'2027-01-04',severity:'sev1'}),
      inc({id:'2',date:'2027-01-06',severity:'sev4'}),
      inc({id:'3',date:'2027-03-01',severity:'sev1'}),
    ], NOW);
    expect(s.trend).toEqual([{weekStart:'2027-01-04',weighted:9,incidents:2}]);
  });
  it('unknown severity/category handled, never guessed', () => {
    const { incidents, skipped } = parseImport(JSON.stringify([
      {date:'2027-01-10',model:'m1',category:'weird-thing',severity:'banana',status:'???'},
    ]));
    expect(skipped).toBe(0);
    expect(incidents[0].category).toBe('unknown');
    expect(incidents[0].severity).toBe('unknown');
    expect(incidents[0].status).toBe('unknown');
  });
  it('import aliases + bad rows skipped and counted', () => {
    const csv = 'incident_date,model_name,failure_type,sev,users_affected,detected_by,state,root_cause\n'
      + '2027-01-10,m1,pii,1,5,review,open,\n'
      + 'not-a-date,m1,toxic,2,5,user,open,\n'
      + ',m1,toxic,2,5,user,open,\n';
    const { incidents, skipped } = parseImport(csv);
    expect(incidents).toHaveLength(1); expect(skipped).toBe(2);
    expect(incidents[0]).toMatchObject({category:'pii-leak',severity:'sev1',usersAffected:5,status:'open'});
  });
  it('javascript: link stripped from postmortem, https kept, markdown escaped', () => {
    const evil = postmortem(inc({link:'javascript:alert(1)',badOutput:'*boom* [x](y)'}), NOW);
    expect(evil).not.toContain('javascript:');
    expect(evil).toContain('\\*boom\\*');
    const ok = postmortem(inc({link:'https://example.com/ticket/1'}), NOW);
    expect(ok).toContain('https://example.com/ticket/1');
  });
  it('key never in any export, even if pasted into a field', () => {
    const key = 'sk-test-SECRETKEY123456';
    const rows = [inc({badOutput:`leaked ${key} here`, rootCause:key})];
    expect(postmortem(rows[0], NOW, key)).not.toContain(key);
    expect(summaryMarkdown(rows, NOW, key)).not.toContain(key);
    expect(exportJSON(rows, key)).not.toContain(key);
    expect(exportJSON(rows, key)).toContain('[redacted-key]');
  });
  it('draft estimate: 1 call, hard cap blocks, output capped', () => {
    const e = estimateDraft(inc({}), 1, 2, 5000, 10);
    expect(e.calls).toBe(1);
    expect(e.estOutputTokens).toBe(800); // capped
    expect(e.overCap).toBe(false);
    const blocked = estimateDraft(inc({}), 1000, 1000, 800, 0.001);
    expect(blocked.overCap).toBe(true);
  });
  it('sample is labelled and shows a repeat + open critical', () => {
    const rows = sample(NOW);
    expect(rows.every(r=>r.id.startsWith('SAMPLE'))).toBe(true);
    const s = summarize(rows, NOW);
    expect(s.repeats).toHaveLength(1);
    expect(s.openCritical.length).toBeGreaterThanOrEqual(1);
  });
  it('empty state is not a finding', () => {
    const s = summarize([], NOW);
    expect(s.total).toBe(0); expect(s.warningCount).toBe(0);
    expect(s.mttrDays).toBeNull(); expect(s.trend).toEqual([]);
  });
});
