import {describe,it,expect,vi} from 'vitest';
import {parseStatus,normalizeIndicator,impactedFeatures,uptimePct,uptimeDetail,mttrMin,incidentFlags,incidentsCsv,sampleData,blankData,PRESETS,validateCustomDependency,fetchStatus,fetchLive,addIncidentDeduped,dedupeIncidents,mergeIncidents,parseStatuspageIncidents,purgeSample,hasSample,makeBackup,parseBackup,effectiveIndicator,worstComponent,safeHttpsUrl,summaryUrl,incidentsUrl,Incident,Check,Dependency} from './lib';
const dep=(id:string,features:string[]=[],extra:Partial<Dependency>={}):Dependency=>({id,name:id,provider:id,statusUrl:'https://status.example.com/api/v2/status.json',pageUrl:'https://status.example.com',features,owner:'P',criticality:'high',...extra});
const chk=(at:number,indicator:Check['indicator'],extra:Partial<Check>={}):Check=>({at,indicator,description:'',latencyMs:1,error:'',...extra});
const inc=(startedAt:number,resolvedAt:number|null,extra:Partial<Incident>={}):Incident=>({id:'x'+startedAt+'-'+Math.random(),depId:'a',title:'t',startedAt,resolvedAt,impact:'major',note:'',...extra});

describe('outagewire parsing',()=>{
 it('parses statuspage indicator + components',()=>{
   const p=parseStatus({status:{indicator:'major',description:'Partial outage'},components:[{id:'1',name:'API',status:'major_outage'},{id:'2',name:'Web',status:'operational'}]});
   expect(p.indicator).toBe('major');expect(p.description).toBe('Partial outage');
   expect(p.components).toHaveLength(2);expect(p.components[0].status).toBe('major');
   expect(parseStatus({}).indicator).toBe('unknown');
 });
 it('parse is forgiving but never guesses operational',()=>{
   expect(parseStatus({status:{indicator:' MAJOR ',description:' x '}}).indicator).toBe('major');
   expect(parseStatus({status:{indicator:'operational'}}).indicator).toBe('none');
   expect(parseStatus({status:{indicator:'partial_outage'}}).indicator).toBe('major');
   expect(parseStatus({status:{indicator:'banana'}}).indicator).toBe('unknown');
   expect(parseStatus(null).indicator).toBe('unknown');
   expect(parseStatus('<html>404</html>').indicator).toBe('unknown');
   expect(parseStatus({components:[{status:'operational'},{status:'major_outage'}]}).indicator).toBe('major');
   expect(parseStatus({status:'major'}).indicator).toBe('unknown');
   expect(parseStatus({components:['junk',null,{status:'banana'}]}).indicator).toBe('unknown');
   expect(normalizeIndicator(undefined)).toBe('unknown');
 });
 it('worst component vs overall; unknown component never green',()=>{
   const comps=[{id:'1',name:'API',status:'none' as const,rawStatus:'operational'},{id:'2',name:'DB',status:'unknown' as const,rawStatus:'???'}];
   expect(worstComponent(comps)).toMatchObject({status:'none',hasUnknown:true});
   expect(worstComponent([comps[1]]).status).toBe('unknown');
   expect(worstComponent([]).status).toBe('unknown');
   // inverse: overall green, mapped component down => effective down
   const d=dep('a',['F'],{componentName:'API'});
   const c=chk(1,'none',{components:[{id:'1',name:'API',status:'critical',rawStatus:'major_outage'}]});
   expect(effectiveIndicator(d,c)).toBe('critical');
   // mapped component missing or unknown => unknown, not overall green
   expect(effectiveIndicator(d,chk(1,'none',{components:[]}))).toBe('unknown');
   expect(effectiveIndicator(d,chk(1,'none',{components:[{id:'1',name:'API',status:'unknown',rawStatus:'?'}]}))).toBe('unknown');
   expect(effectiveIndicator(dep('a'),null)).toBe('unknown');
 });
});

describe('sample purge + exclusion',()=>{
 it('sample is relative, rich, labelled — and excluded from every metric',()=>{
   const now=Date.now();const s=sampleData(now);
   expect(s.deps).toHaveLength(6);expect(s.deps.every(d=>d.sample)).toBe(true);
   expect(s.history.sample3).toHaveLength(48);
   expect(s.incidents.filter(i=>!i.resolvedAt)).toHaveLength(2);
   // fake OpenAI major / Cloudflare degraded must NOT count before purge
   expect(impactedFeatures(s.deps,s.history)).toEqual([]);
   expect(uptimePct(s.history.sample0,now)).toBeNull();
   expect(mttrMin(s.incidents,now)).toBeNull();
   const csv=incidentsCsv(s.deps,s.incidents);
   expect(csv).toContain('SAMPLE incidents present');
   expect(csv).not.toContain('OpenAI: Partial outage');
   expect(hasSample(s)).toBe(true);
 });
 it('purge on live check keeps checked dep as real, drops all sample history/incidents',()=>{
   const s=sampleData();
   const p=purgeSample(s,['sample3']);
   expect(p.deps).toHaveLength(1);expect(p.deps[0].name).toBe('OpenAI');expect(p.deps[0].sample).toBeUndefined();
   expect(p.deps[0].features).toContain('AI chat'); // mapping survives
   expect(p.history.sample3).toEqual([]);expect(p.incidents).toEqual([]);
   expect(hasSample(p)).toBe(false);
 });
 it('purge on real add / check-all keeps all checked, drops the rest',()=>{
   const s=sampleData();
   expect(purgeSample(s).deps).toEqual([]); // real add: nothing kept
   const all=purgeSample(s,s.deps.map(d=>d.id));
   expect(all.deps).toHaveLength(6);expect(all.deps.every(d=>!d.sample)).toBe(true);
   expect(Object.values(all.history).flat()).toEqual([]);expect(all.incidents).toEqual([]);
 });
 it('real data survives purge; sample mixed in does not',()=>{
   const s=sampleData();const real=dep('r',['F']);
   const mixed={deps:[...s.deps,real],history:{...s.history,r:[chk(5,'none')]},incidents:[...s.incidents,inc(1,2,{depId:'r'})]};
   const p=purgeSample(mixed);
   expect(p.deps.map(d=>d.id)).toEqual(['r']);expect(p.history.r).toHaveLength(1);expect(p.incidents).toHaveLength(1);
 });
 it('blank data is truly blank; presets cover required',()=>{
   expect(blankData()).toEqual({deps:[],history:{},incidents:[]});
   expect(PRESETS.map(p=>p.name)).toEqual(expect.arrayContaining(['GitHub','Cloudflare','Discord','OpenAI','Vercel','Atlassian']));
 });
});

describe('time-weighted uptime (hand-checked)',()=>{
 const M=60000;
 it('weights by duration, not check count',()=>{
   // none 0-10m, major 10-20m, none 20-30m => 20/30 = 66.7 (count-weight would also be 66.7 here…)
   expect(uptimePct([chk(0,'none'),chk(10*M,'major'),chk(20*M,'none')],30*M)).toBe(66.7);
   // …but here count-weight lies: 9 quick none checks then 90m major.
   // none 0-10m total, major 10-100m => 10/100 = 10.0, not 90%.
   const checks=[...Array.from({length:9},(_,k)=>chk(k*M,'none')),chk(10*M,'major')];
   expect(uptimePct(checks,100*M)).toBe(10);
   // inverse: long up, brief blip => high uptime despite 1/2 checks down
   expect(uptimePct([chk(0,'none'),chk(99*M,'critical')],100*M)).toBe(99);
 });
 it('unknown segments and long gaps leave the denominator',()=>{
   // none 0-10, unknown 10-20 (excluded), major 20-30 => 10/20 = 50
   expect(uptimePct([chk(0,'none'),chk(10*M,'unknown'),chk(20*M,'major')],30*M)).toBe(50);
   // gap cap 2h: none at 0, next check 10h later major, now +10m.
   // none weighted min(10h,2h)=2h; major 10m => 120/130 = 92.3
   expect(uptimePct([chk(0,'none'),chk(600*M,'major')],610*M)).toBe(92.3);
   const d=uptimeDetail([chk(0,'none'),chk(600*M,'major')],610*M);
   expect(d.knownMs).toBe(130*M);expect(d.upMs).toBe(120*M);
 });
 it('insufficient / unknown / future / sample history is unknown, never 100 or 0',()=>{
   expect(uptimePct([],100*M)).toBeNull();
   expect(uptimePct([chk(0,'unknown')],100*M)).toBeNull();
   expect(uptimePct([chk(99*M+30000,'none')],100*M)).toBeNull(); // 30s observed < 60s minimum
   expect(uptimePct([chk(100*M,'none')],100*M)).toBeNull(); // zero observed
   expect(uptimePct([chk(200*M,'none')],100*M)).toBeNull(); // future only
   expect(uptimePct([chk(0,'none',{sample:true})],100*M)).toBeNull();
   expect(uptimePct([chk(0,'major')],100*M)).toBe(0); // genuinely observed down (capped 100m<2h)
 });
});

describe('MTTR validity',()=>{
 it('only real resolved with valid dates; future/invalid excluded + flagged',()=>{
   const now=100000000;
   expect(mttrMin([],now)).toBeNull();
   expect(mttrMin([inc(1000,null)],now)).toBeNull();
   expect(mttrMin([inc(0,60*60000),inc(0,120*60000),inc(0,null)],now)).toBe(90);
   expect(mttrMin([inc(0,60*60000,{sample:true})],now)).toBeNull();
   expect(mttrMin([inc(now+1000,now+2000)],now)).toBeNull(); // future
   expect(mttrMin([inc(5000,1000)],now)).toBeNull(); // reversed
   expect(incidentFlags(inc(now+1000,null),now)).toContain('starts in the future');
   expect(incidentFlags(inc(0,now+1000),now)).toContain('resolves in the future');
   expect(incidentFlags(inc(5000,1000),now)).toContain('resolved before/at start');
   expect(incidentFlags(inc(0,60*60000),now)).toEqual([]);
 });
});

describe('custom URL validation + SSRF guard',()=>{
 it('accepts base URL and feed URL, normalises',()=>{
   const base=validateCustomDependency({name:' Sentry ',statusUrl:'https://status.sentry.io',features:'Errors, Errors, Releases',owner:''},[]);
   expect(base.ok).toBe(true);
   if(base.ok){expect(base.dep.statusUrl).toBe('https://status.sentry.io/api/v2/status.json');expect(base.dep.pageUrl).toBe('https://status.sentry.io');expect(base.dep.features).toEqual(['Errors','Releases'])}
   const feed=validateCustomDependency({name:'Sentry',statusUrl:'https://status.sentry.io/api/v2/summary.json?x=1',features:'',owner:''},[]);
   expect(feed.ok&&feed.dep.statusUrl).toBe('https://status.sentry.io/api/v2/status.json');
   const sub=validateCustomDependency({name:'Sub',statusUrl:'https://example.com/status',features:'',owner:''},[]);
   expect(sub.ok&&sub.dep.statusUrl).toBe('https://example.com/status/api/v2/status.json');
 });
 it('rejects hostile URLs',()=>{
   const bad=['javascript:alert(1)','data:text/html,x','http://status.x.io','https://user:pass@status.x.io',
     'https://localhost/api/v2/status.json','https://127.0.0.1/api/v2/status.json','https://10.0.0.5/',
     'https://172.16.1.1/','https://192.168.1.1/','https://169.254.169.254/latest/meta-data/',
     'https://[::1]/','https://metadata.google.internal/','https://foo.local/','https://2130706433/',
     'https://status.x.io/other.json','not a url','https://nodot/'];
   for(const u of bad)expect(validateCustomDependency({name:'Bad',statusUrl:u,features:'',owner:''},[]).ok,u).toBe(false);
   expect(validateCustomDependency({name:'X',statusUrl:'https://status.x.io',features:'',owner:''},[]).ok).toBe(false);
   const s=sampleData();
   expect(validateCustomDependency({name:'GitHub',statusUrl:'https://example.com',features:'',owner:''},s.deps).ok).toBe(false);
   expect(validateCustomDependency({name:'GH2',statusUrl:PRESETS[0].statusUrl,features:'',owner:''},s.deps).ok).toBe(false);
   // edit-in-place: same dep may keep its own name/URL
   expect(validateCustomDependency({name:'GitHub',statusUrl:PRESETS[0].statusUrl,features:'',owner:''},s.deps,'sample0').ok).toBe(true);
 });
 it('safeHttpsUrl rejects javascript:/private/http links',()=>{
   expect(safeHttpsUrl('javascript:alert(1)')).toBe('');
   expect(safeHttpsUrl('http://example.com/x')).toBe('');
   expect(safeHttpsUrl('https://127.0.0.1/x')).toBe('');
   expect(safeHttpsUrl('https://status.example.com/incidents/1')).toBe('https://status.example.com/incidents/1');
 });
});

describe('real Statuspage history fetch + merge',()=>{
 const summary={status:{indicator:'minor',description:'Partially Degraded'},components:[{id:'c1',name:'API',status:'degraded_performance'}],
   incidents:[{id:'abc',name:'API latency',status:'investigating',impact:'minor',started_at:'2026-12-01T10:00:00Z',shortlink:'https://stspg.io/abc'}]};
 const history={incidents:[{id:'abc',name:'API latency',status:'resolved',impact:'minor',started_at:'2026-12-01T10:00:00Z',resolved_at:'2026-12-01T11:30:00Z',shortlink:'javascript:alert(1)'},
   {id:'old',name:'Old outage',status:'resolved',impact:'major',started_at:'2026-11-01T00:00:00Z',resolved_at:'2026-11-01T02:00:00Z'}]};
 it('derives summary/incidents URLs',()=>{
   expect(summaryUrl(PRESETS[0].statusUrl)).toBe('https://www.githubstatus.com/api/v2/summary.json');
   expect(incidentsUrl(PRESETS[0].statusUrl)).toBe('https://www.githubstatus.com/api/v2/incidents.json');
 });
 it('fetchLive merges summary+incidents deduped by id, provenance kept, hostile link dropped',async()=>{
   const fetchFn=vi.fn(async(url:string)=>({ok:true,url,json:async()=>url.includes('summary')?summary:history}));
   const r=await fetchLive(dep('d1'),1000,fetchFn as any);
   expect(r.indicator).toBe('minor');expect(r.components[0].status).toBe('minor');
   expect(r.incidents).toHaveLength(2); // abc once, not twice
   const abc=r.incidents.find(i=>i.externalId==='abc')!;
   expect(abc.resolvedAt).toBe(Date.parse('2026-12-01T11:30:00Z'));
   expect(abc.link).toBe('https://stspg.io/abc'); // summary https link kept; javascript: one in history rejected, never overwrites
   expect(abc.sourceUrl).toContain('incidents.json');expect(abc.checkedAt).toBe(r.checkedAt);
   expect(r.sourceUrl).toContain('summary.json');
   // re-check merge: same ids again => no duplicates, note preserved
   const noted=r.incidents.map(i=>i.externalId==='abc'?{...i,note:'our note'}:i);
   const again=mergeIncidents(noted,r.incidents);
   expect(again.incidents).toHaveLength(2);expect(again.added).toBe(0);
   expect(again.incidents.find(i=>i.externalId==='abc')!.note).toBe('our note');
 });
 it('incident-history failure is reported, status still real; total failure throws (=> unknown)',async()=>{
   const fetchFn=vi.fn(async(url:string)=>{
     if(url.includes('incidents'))return{ok:false,status:503,url,json:async()=>({})};
     return{ok:true,url,json:async()=>summary}});
   const r=await fetchLive(dep('d1'),1000,fetchFn as any);
   expect(r.indicator).toBe('minor');expect(r.incidentsError).toContain('Incident history unavailable');
   expect(r.incidents).toHaveLength(1); // unresolved from summary still present
   const dead=vi.fn(async()=>{throw new Error('network down')});
   await expect(fetchLive(dep('d1'),1000,dead as any)).rejects.toThrow(/network down/);
 });
 it('summary 404 falls back to status.json',async()=>{
   const fetchFn=vi.fn(async(url:string)=>{
     if(url.includes('summary'))return{ok:false,status:404,url,json:async()=>({})};
     if(url.includes('incidents'))return{ok:true,url,json:async()=>({incidents:[]})};
     return{ok:true,url,json:async()=>({status:{indicator:'none',description:'All Systems Operational'}})}});
   const r=await fetchLive(dep('d1'),1000,fetchFn as any);
   expect(r.indicator).toBe('none');expect(r.sourceUrl).toContain('status.json');
 });
 it('parseStatuspageIncidents skips junk, never invents dates',()=>{
   const out=parseStatuspageIncidents({incidents:[null,{name:'no date'},{id:'1',name:'Real',status:'investigating',impact:'critical',started_at:'2026-01-01T00:00:00Z'}]},'d','https://x.io/api/v2/incidents.json',123);
   expect(out).toHaveLength(1);expect(out[0].impact).toBe('critical');expect(out[0].resolvedAt).toBeNull();expect(out[0].checkedAt).toBe(123);
   expect(parseStatuspageIncidents(null,'d','u')).toEqual([]);
 });
 it('fetchStatus times out covering body, rejects non-JSON and private URLs',async()=>{
   const hang=vi.fn((_u:string,o:any)=>new Promise((_res,rej)=>{o.signal.addEventListener('abort',()=>{const e=new Error('aborted');e.name='AbortError';rej(e)})}));
   await expect(fetchStatus('https://x.io/api/v2/status.json',20,hang as any)).rejects.toThrow(/Timed out/);
   const html=vi.fn(async()=>({ok:true,json:async()=>{throw new Error('bad json')}}));
   await expect(fetchStatus('https://x.io/api/v2/status.json',1000,html as any)).rejects.toThrow(/did not return JSON/);
   await expect(fetchStatus('https://127.0.0.1/api/v2/status.json',1000,html as any)).rejects.toThrow(/Refused/);
   await expect(fetchStatus('javascript:alert(1)',1000,html as any)).rejects.toThrow(/Refused/);
 });
});

describe('dedupe, impact, exports, backup',()=>{
 it('incident dedupe: open incident and repeat titles; sample never blocks real',()=>{
   const base:Incident={id:'a',depId:'d1',title:'OpenAI: Partial outage',startedAt:1000000,resolvedAt:null,impact:'major',note:''};
   const again={...base,id:'b',startedAt:1000000+60000};
   expect(addIncidentDeduped([base],again).added).toBe(false);
   expect(addIncidentDeduped([{...base,sample:true}],again).added).toBe(true);
   const resolved={...base,resolvedAt:1000000+3600000};
   expect(addIncidentDeduped([resolved],{...again,startedAt:1000000+2*3600000}).added).toBe(false);
   expect(addIncidentDeduped([resolved],{...again,startedAt:1000000+7*3600000}).added).toBe(true);
   expect(dedupeIncidents([base,again,{...again,id:'c',startedAt:1000000+120000}])).toHaveLength(1);
   // same external id twice (re-import) dedupes even with different local ids
   const ext={...base,id:'sp1',externalId:'abc'};
   expect(dedupeIncidents([ext,{...ext,id:'sp2'}])).toHaveLength(1);
 });
 it('impact edges: unknown/operational/no-check/sample never hit; worst first',()=>{
   const deps=[dep('a',['F1']),dep('b',['F2']),dep('c',['F3']),dep('d',['F4']),dep('e',['F5']),dep('f',['F6'],{sample:true})];
   const hist={a:[chk(1,'unknown')],b:[chk(1,'none')],c:[chk(1,'maintenance')],d:[chk(1,'critical')],e:[],f:[chk(1,'critical',{sample:true})]};
   expect(impactedFeatures(deps,hist).map(i=>i.feature)).toEqual(['F4','F3']);
 });
 it('csv formula guard + hostile fields',()=>{
   const d=dep('a');d.name='=cmd';
   const csv=incidentsCsv([d],[inc(0,60000,{title:'+SUM(A1)',note:'@evil',link:'javascript:alert(1)'})]);
   expect(csv).toContain("'=cmd");expect(csv).toContain("'+SUM(A1)");expect(csv).toContain("'@evil");
   expect(csv).not.toContain('javascript:');
 });
 it('backup round-trips; hostile import sanitised + deduped',()=>{
   const state={deps:[dep('a',['F1'],{componentName:'API'})],
     history:{a:[chk(1000,'none',{sourceUrl:'https://status.example.com/api/v2/summary.json',components:[{id:'1',name:'API',status:'none',rawStatus:'operational'}]})]},
     incidents:[inc(1000,61000,{externalId:'abc',link:'https://status.example.com/incidents/abc'})]};
   const backup=makeBackup(state,5000);
   expect(backup).toMatchObject({app:'outagewire',appVersion:'0.3.0',containsSample:false});
   const back=parseBackup(JSON.stringify(backup));
   expect(back.ok).toBe(true);
   if(back.ok){expect(back.state.deps).toEqual(state.deps);expect(back.state.incidents[0].externalId).toBe('abc');
     expect(back.state.history.a[0].components?.[0].name).toBe('API')}
   // hostile: javascript feed, private feed, javascript incident link, dup external id
   const evil=parseBackup({app:'outagewire',deps:[
     {id:'e1',name:'Evil',statusUrl:'javascript:alert(1)',pageUrl:'javascript:alert(1)',features:[]},
     {id:'e2',name:'Priv',statusUrl:'https://169.254.169.254/api/v2/status.json',features:[]},
     {id:'ok',name:'Ok',statusUrl:'https://status.example.com/api/v2/status.json',pageUrl:'javascript:alert(1)',features:['F']}],
     history:{ok:[{at:1,indicator:'banana'}]},
     incidents:[{id:'i1',depId:'ok',title:'T',startedAt:1,resolvedAt:2,externalId:'x',link:'javascript:alert(1)'},
                {id:'i2',depId:'ok',title:'T',startedAt:1,resolvedAt:2,externalId:'x'}]});
   expect(evil.ok).toBe(true);
   if(evil.ok){expect(evil.state.deps.map(d=>d.id)).toEqual(['ok']);
     expect(evil.state.deps[0].pageUrl).toBe('https://status.example.com');
     expect(evil.state.history.ok[0].indicator).toBe('unknown');
     expect(evil.state.incidents).toHaveLength(1);expect(evil.state.incidents[0].link).toBeUndefined()}
   expect(parseBackup('not json').ok).toBe(false);
   expect(parseBackup({app:'other',deps:[]}).ok).toBe(false);
   // sample backup is labelled as such
   expect(makeBackup(sampleData()).containsSample).toBe(true);
   const sb=parseBackup(JSON.stringify(makeBackup(sampleData())));
   expect(sb.ok&&sb.containsSample).toBe(true);
 });
});
