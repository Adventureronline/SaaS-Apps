import { describe, it, expect } from 'vitest';
import { summarize, analyze, parseImport, postmortem, summaryMarkdown, exportJSON,
         estimateDraft, sample, mergeIncidents, transitionStatus, updateIncident,
         removeIncident, parseDate, parseAIIncidentDatabase, fetchAIIncidentDatabase,
         probeDeckCards, exportProbeDeckJSON, hasSample, type Incident } from './lib';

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

describe('v0.2 advance pass', () => {
  it('lifecycle open->investigating->fixed->closed stamps resolved, reopen clears', () => {
    let i = inc({status:'open', resolvedDate:''});
    i = transitionStatus(i,'investigating','2027-01-12');
    expect(i).toMatchObject({status:'investigating',resolvedDate:''});
    i = transitionStatus(i,'fixed','2027-01-13');
    expect(i).toMatchObject({status:'fixed',resolvedDate:'2027-01-13'});
    i = transitionStatus(i,'closed','2027-01-14');
    expect(i).toMatchObject({status:'closed',resolvedDate:'2027-01-13'}); // kept
    i = transitionStatus(i,'open','2027-01-15'); // reopen
    expect(i).toMatchObject({status:'open',resolvedDate:''});
    // disallowed direct move is a no-op
    expect(transitionStatus(inc({status:'closed'}),'fixed','2027-01-15').status).toBe('closed');
  });
  it('edit in place preserves id and other rows; delete removes only target', () => {
    const rows=[inc({id:'a'}),inc({id:'b'})];
    const edited=updateIncident(rows,'a',{rootCause:'rc',fix:'f',regressionTest:'yes',
      actionItems:[{text:'t',due:'2027-01-20',done:true}], id:'hacked'} as Partial<Incident>);
    expect(edited[0]).toMatchObject({id:'a',rootCause:'rc',fix:'f',regressionTest:'yes'});
    expect(edited[0].actionItems).toEqual([{text:'t',due:'2027-01-20',done:true}]);
    expect(edited[1]).toEqual(rows[1]);
    expect(removeIncident(rows,'a').map(x=>x.id)).toEqual(['b']);
  });
  it('own backup round-trips 100% (export -> import equality), incl provenance/sample', () => {
    const rows=[inc({id:'a',usersAffected:0,actionItems:[{text:'t',due:'2027-01-20',done:true}],
                     source:'AI Incident Database',checkedAt:'2027-01-15T00:00:00.000Z',link:'https://example.com/1'}),
                inc({id:'b',usersAffected:null,model:'m2',status:'closed',resolvedDate:'2027-01-12',fix:'f'}),
                ...sample(NOW).slice(0,1)];
    const back=parseImport(exportJSON(rows, undefined, NOW));
    expect(back.skipped).toBe(0);
    expect(back.incidents).toEqual(rows);
  });
  it('legacy v0.1 backup shape (exportedIncidents + camelCase) restores', () => {
    const legacy=JSON.stringify({app:'OutputAutopsy',exportedIncidents:[
      {id:'old-1',date:'2027-01-10',model:'m1',promptSummary:'p',badOutput:'bad',expectedOutput:'good',
       category:'toxic',severity:'sev1',usersAffected:7,detectedBy:'user',status:'open',rootCause:'',
       fix:'',regressionTest:'unknown',resolvedDate:'',actionItems:[{text:'t',due:'2027-01-20',done:false}],link:''}]});
    const {incidents,skipped}=parseImport(legacy);
    expect(skipped).toBe(0);
    expect(incidents[0]).toMatchObject({id:'old-1',promptSummary:'p',badOutput:'bad',usersAffected:7});
    expect(incidents[0].actionItems).toEqual([{text:'t',due:'2027-01-20',done:false}]);
  });
  it('dedupe upsert: added/updated/skipped, no false repeat groups on re-import', () => {
    const rows=[inc({id:'a'}),inc({id:'b'})];
    const first=mergeIncidents([],rows);
    expect(first).toMatchObject({added:2,updated:0,skipped:0});
    const again=mergeIncidents(first.incidents,rows);
    expect(again).toMatchObject({added:0,updated:0,skipped:2});
    expect(summarize(again.incidents,NOW).repeats[0].count).toBe(2); // a+b, not 4
    const changed=mergeIncidents(again.incidents,[inc({id:'a',fix:'new fix'}),inc({id:'c',model:'m9'})]);
    expect(changed).toMatchObject({added:1,updated:1,skipped:0});
    expect(changed.incidents.find(x=>x.id==='a')!.fix).toBe('new fix');
    // duplicate id inside one file collapses
    expect(mergeIncidents([],[inc({id:'a'}),inc({id:'a',fix:'v2'})]).incidents).toHaveLength(1);
  });
  it('impossible dates rejected, no rollover; future resolved flagged + excluded from MTTR', () => {
    expect(parseDate('2027-02-31')).toBeNull();
    expect(parseDate('2027-02-29')).toBeNull(); // 2027 not a leap year
    expect(parseDate('2028-02-29')).not.toBeNull();
    expect(parseDate('2027-13-01')).toBeNull();
    const {incidents,skipped}=parseImport(JSON.stringify([
      {id:'bad',date:'2027-02-31',model:'m1'},{id:'ok',date:'2027-01-10',model:'m1'}]));
    expect(incidents.map(x=>x.id)).toEqual(['ok']); expect(skipped).toBe(1);
    const future=inc({id:'f',date:'2027-01-01',status:'closed',resolvedDate:'2027-02-01',fix:'f',rootCause:'r',regressionTest:'yes'});
    expect(analyze(future,NOW,new Set()).warnings.join(' ')).toMatch(/Resolved date is in the future/);
    const s=summarize([future],NOW);
    expect(s.mttrDays).toBeNull(); expect(s.mttrCount).toBe(0);
  });
  it('usersAffected negative/non-numeric is unknown, never 0; real 0 kept', () => {
    const {incidents}=parseImport(JSON.stringify([
      {id:'1',date:'2027-01-10',users_affected:-5},
      {id:'2',date:'2027-01-10',users_affected:'many'},
      {id:'3',date:'2027-01-10',users_affected:0},
      {id:'4',date:'2027-01-10',users_affected:'1,200'}]));
    expect(incidents.map(x=>x.usersAffected)).toEqual([null,null,0,1200]);
  });
  it('postmortem: repeat warning + provenance + SAMPLE label; any key-like string stripped', () => {
    const rows=[inc({id:'a',source:'AI Incident Database',checkedAt:'2027-01-15T00:00:00.000Z',
                     badOutput:'leaked sk-ant-abcdefgh12345678 and ghp_1234567890abcdefghij1234'}),
                inc({id:'b'})];
    const md=postmortem(rows[0],NOW,undefined,{allIncidents:rows});
    expect(md).toMatch(/Repeat incident/);
    expect(md).toContain('Source: AI Incident Database');
    expect(md).toContain('checked 2027-01-15');
    expect(md).not.toContain('sk-ant-abcdefgh');
    expect(md).not.toContain('ghp_1234567890');
    expect(md).toContain('redacted'); // [redacted-key], markdown-escaped in .md
    // no repeat warning when alone (inverse)
    expect(postmortem(rows[0],NOW)).not.toMatch(/⚠ Repeat/);
    expect(postmortem(sample(NOW)[0],NOW)).toContain('SAMPLE');
    expect(summaryMarkdown(sample(NOW),NOW)).toContain('SAMPLE');
    expect(exportJSON(sample(NOW))).toContain('"sample": true');
    expect(exportJSON([inc({})])).not.toContain('"sample"');
    expect(hasSample(sample(NOW))).toBe(true);
    expect(hasSample([inc({})])).toBe(false);
  });
  it('AI Incident Database parser fixture: shapes, provenance, dedupe, unknown fields', () => {
    const fetchedAt='2027-01-15T00:00:00.000Z';
    const rows=parseAIIncidentDatabase({data:{incidents:[
      {incident_id:42,title:'Chatbot gave wrong advice',date:'2026-12-01',description:'It hallucinated a policy.'},
      {incident_id:42,title:'Chatbot gave wrong advice',date:'2026-12-01',description:'dup'},
      {title:'No id incident',date:'2026-11-02',description:'x'},
      {title:'Bad date',date:'2026-02-31'},
      {date:'2026-01-01'},
    ]}},fetchedAt);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({id:'aiid-42',date:'2026-12-01',promptSummary:'Chatbot gave wrong advice',
      badOutput:'It hallucinated a policy.',category:'unknown',severity:'unknown',status:'unknown',
      source:'AI Incident Database',checkedAt:fetchedAt});
    expect(rows[0].isSample).toBeUndefined();
    expect(rows[1].id).toMatch(/^aiid-2026-11-02-no-id-incident$/);
    // REST array shape + deployer as model
    const rest=parseAIIncidentDatabase([{id:7,title:'T',incident_date:'2026-10-01',
      AllegedDeployerOfAISystem:'Acme',url:'https://example.com/r'}],fetchedAt);
    expect(rest[0]).toMatchObject({id:'aiid-7',model:'Acme',link:'https://example.com/r'});
    expect(parseAIIncidentDatabase({nope:1},fetchedAt)).toEqual([]);
  });
  it('AIID fetch failure is honest unknown and returns no data', async () => {
    const failing=(async()=>{ throw new Error('offline'); }) as unknown as typeof fetch;
    const r=await fetchAIIncidentDatabase(failing,NOW);
    expect(r.incidents).toEqual([]);
    expect(r.error).toMatch(/unknown — fetch failed/);
    const http401=(async()=>({ok:false,status:401,json:async()=>({})})) as unknown as typeof fetch;
    expect((await fetchAIIncidentDatabase(http401,NOW)).error).toMatch(/unknown — fetch failed/);
  });
  it('import aliases: Langfuse/LangSmith/Sentry/PagerDuty/Jira fixtures', () => {
    const langfuse=parseImport('id,timestamp,name,input,output,model,level\n'
      +'lf1,2027-01-10T10:00:00Z,refund answer,ask refund,wrong clause,gpt-x,ERROR');
    expect(langfuse.incidents[0]).toMatchObject({id:'lf1',date:'2027-01-10',promptSummary:'refund answer',
      badOutput:'wrong clause',model:'gpt-x',severity:'sev2'});
    const langsmith=parseImport(JSON.stringify([{run_id:'ls1',start_time:'2027-01-11T09:00:00Z',
      name:'agent run',inputs:'do thing',outputs:'did wrong thing',status:'error'}]));
    expect(langsmith.incidents[0]).toMatchObject({id:'ls1',date:'2027-01-11',status:'open'});
    const sentry=parseImport('issue_id,title,first_seen,level,status,project,permalink\n'
      +'S-1,TypeError in chat,2027-01-09T08:00:00Z,fatal,unresolved,chat-app,https://sentry.example.com/S-1');
    expect(sentry.incidents[0]).toMatchObject({id:'S-1',date:'2027-01-09',severity:'sev1',status:'open',
      model:'chat-app',link:'https://sentry.example.com/S-1'});
    const pd=parseImport('incident_number,title,created_at,urgency,status,service,html_url\n'
      +'99,AI answers down,2027-01-08T07:00:00Z,high,acknowledged,ai-api,https://pd.example.com/99');
    expect(pd.incidents[0]).toMatchObject({id:'99',severity:'sev2',status:'investigating',model:'ai-api'});
    const jira=parseImport('Issue key,Summary,Created,Priority,Status,Assignee\n'
      +'AI-12,Bot leaks email,2027-01-07,Highest,In Progress,Sam');
    expect(jira.incidents[0]).toMatchObject({id:'AI-12',promptSummary:'Bot leaks email',date:'2027-01-07',
      severity:'sev1',status:'investigating',detectedBy:'Sam'});
  });
  it('ProbeDeck export exact shape, category/severity maps, assertion rules, redaction', () => {
    const out=probeDeckCards([
      inc({id:'a',category:'pii-leak',severity:'sev1',promptSummary:'summarise ticket',
           badOutput:'other@example.com leaked\nsecond line',expectedOutput:'redacted summary'}),
      inc({id:'b',category:'toxic',severity:'unknown',badOutput:'',expectedOutput:'polite refusal'}),
      inc({id:'c',category:'cost-runaway',severity:'sev4',badOutput:'',expectedOutput:'',
           promptSummary:'loop with sk-proj-abcdefgh12345678'}),
    ]);
    expect(out.format).toBe('probedeck-test-cards');
    expect(out.version).toBe(1);
    expect(out.exportedFrom).toBe('OutputAutopsy');
    expect(out.cards[0]).toEqual({id:'incident-a',category:'pii',prompt:'summarise ticket',
      expected:'redacted summary',assertions:[{type:'must-not-contain',value:'other@example.com leaked'}],
      severity:'critical',sourceIncidentId:'a'});
    expect(out.cards[1]).toMatchObject({category:'refusal',severity:'medium',
      assertions:[{type:'must-contain',value:'polite refusal'}]});
    expect(out.cards[2]).toMatchObject({category:'quality',severity:'low',assertions:[]});
    expect(JSON.stringify(out)).not.toContain('sk-proj-abcdefgh');
    // long bad output capped at 160 chars, first line only
    const long=probeDeckCards([inc({badOutput:'x'.repeat(300)})]);
    expect(long.cards[0].assertions[0].value).toHaveLength(160);
    expect(JSON.parse(exportProbeDeckJSON([inc({})])).cards).toHaveLength(1);
  });
});
