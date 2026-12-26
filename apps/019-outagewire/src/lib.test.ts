import {describe,it,expect,vi} from 'vitest';
import {parseStatus,normalizeIndicator,impactedFeatures,uptimePct,mttrMin,incidentsCsv,sampleData,blankData,PRESETS,validateCustomDependency,fetchStatus,addIncidentDeduped,dedupeIncidents,Incident} from './lib';
describe('outagewire',()=>{
 it('parses statuspage indicator',()=>{expect(parseStatus({status:{indicator:'major',description:'Partial outage'}})).toEqual({indicator:'major',description:'Partial outage'});expect(parseStatus({}).indicator).toBe('unknown')});
 it('parse is forgiving but never guesses operational',()=>{
   expect(parseStatus({status:{indicator:' MAJOR ',description:' x '}})).toEqual({indicator:'major',description:'x'});
   expect(parseStatus({status:{indicator:'operational'}}).indicator).toBe('none');
   expect(parseStatus({status:{indicator:'partial_outage'}}).indicator).toBe('major');
   expect(parseStatus({status:{indicator:'banana'}}).indicator).toBe('unknown');
   expect(parseStatus(null).indicator).toBe('unknown');
   expect(parseStatus('<html>404</html>').indicator).toBe('unknown');
   expect(parseStatus({components:[{status:'operational'},{status:'major_outage'}]}).indicator).toBe('major');
   expect(normalizeIndicator(undefined)).toBe('unknown');
 });
 it('impact map from sample',()=>{const s=sampleData();const imp=impactedFeatures(s.deps,s.history);expect(imp.map(i=>i.feature)).toContain('AI chat');expect(imp.map(i=>i.feature)).toContain('CDN');expect(imp[0].indicator).toBe('major')});
 it('sample is relative, rich and labelled',()=>{
   const now=Date.now();const s=sampleData(now);
   expect(s.deps).toHaveLength(6);expect(s.deps.every(d=>d.sample)).toBe(true);
   expect(s.history.sample3).toHaveLength(48);
   expect(Math.max(...Object.values(s.history).flat().map(c=>c.at))).toBe(now);
   expect(s.incidents.filter(i=>!i.resolvedAt)).toHaveLength(2);
   expect(s.incidents.length).toBeGreaterThanOrEqual(5);
   expect(uptimePct(s.history.sample0)).toBe(97.9);
   // resolved durations 90, 90, 52, 45 -> mean 69.25 -> 69
   expect(mttrMin(s.incidents)).toBe(69);
 });
 it('csv formula guard',()=>{const s=sampleData();s.incidents[0].title='=cmd';expect(incidentsCsv(s.deps,s.incidents)).toContain("'=cmd")});
 it('presets cover required',()=>{expect(PRESETS.map(p=>p.name)).toEqual(expect.arrayContaining(['GitHub','Cloudflare','Discord','OpenAI','Vercel','Atlassian']))});
 it('blank data is truly blank',()=>{expect(blankData()).toEqual({deps:[],history:{},incidents:[]})});
 it('custom dependency validation',()=>{
   const s=sampleData();
   const good=validateCustomDependency({name:' Sentry ',statusUrl:'https://status.sentry.io/api/v2/status.json?x=1',features:'Errors, Errors, Releases',owner:''},s.deps);
   expect(good.ok).toBe(true);if(good.ok){expect(good.dep.name).toBe('Sentry');expect(good.dep.statusUrl).toBe('https://status.sentry.io/api/v2/status.json');expect(good.dep.pageUrl).toBe('https://status.sentry.io');expect(good.dep.features).toEqual(['Errors','Releases']);expect(good.dep.owner).toBe('Platform')}
   expect(validateCustomDependency({name:'X',statusUrl:'https://status.x.io/api/v2/status.json',features:'',owner:''},[]).ok).toBe(false); // name too short
   expect(validateCustomDependency({name:'Http',statusUrl:'http://status.x.io/api/v2/status.json',features:'',owner:''},[]).ok).toBe(false);
   expect(validateCustomDependency({name:'Page',statusUrl:'https://status.x.io/',features:'',owner:''},[]).ok).toBe(false); // human page, not JSON feed
   expect(validateCustomDependency({name:'Junk',statusUrl:'not a url',features:'',owner:''},[]).ok).toBe(false);
   expect(validateCustomDependency({name:'Creds',statusUrl:'https://user:pass@status.x.io/api/v2/status.json',features:'',owner:''},[]).ok).toBe(false);
   expect(validateCustomDependency({name:'GitHub',statusUrl:'https://example.com/api/v2/status.json',features:'',owner:''},s.deps).ok).toBe(false); // duplicate name
   expect(validateCustomDependency({name:'GH2',statusUrl:PRESETS[0].statusUrl,features:'',owner:''},s.deps).ok).toBe(false); // duplicate URL
 });
 it('fetchStatus times out covering body, and rejects non-JSON',async()=>{
   const hang=vi.fn((_u:string,o:any)=>new Promise((_res,rej)=>{o.signal.addEventListener('abort',()=>{const e=new Error('aborted');e.name='AbortError';rej(e)})}));
   await expect(fetchStatus('https://x.io/api/v2/status.json',20,hang as any)).rejects.toThrow(/Timed out after 0s|Timed out/);
   const html=vi.fn(async()=>({ok:true,json:async()=>{throw new Error('bad json')}}));
   await expect(fetchStatus('https://x.io/api/v2/status.json',1000,html as any)).rejects.toThrow(/did not return JSON/);
   const http404=vi.fn(async()=>({ok:false,status:404,json:async()=>({})}));
   await expect(fetchStatus('https://x.io/api/v2/status.json',1000,http404 as any)).rejects.toThrow(/HTTP 404/);
   const good=vi.fn(async()=>({ok:true,json:async()=>({status:{indicator:'none',description:'All Systems Operational'}})}));
   const r=await fetchStatus('https://x.io/api/v2/status.json',1000,good as any);
   expect(r.indicator).toBe('none');expect(r.latencyMs).toBeGreaterThanOrEqual(0);
 });
 it('incident dedupe: open incident and repeat titles',()=>{
   const base:Incident={id:'a',depId:'d1',title:'OpenAI: Partial outage',startedAt:1000000,resolvedAt:null,impact:'major',note:''};
   const again={...base,id:'b',startedAt:1000000+60000};
   expect(addIncidentDeduped([base],again).added).toBe(false);
   const resolved={...base,resolvedAt:1000000+3600000};
   expect(addIncidentDeduped([resolved],{...again,startedAt:1000000+2*3600000}).added).toBe(false); // same title <6h
   expect(addIncidentDeduped([resolved],{...again,startedAt:1000000+7*3600000}).added).toBe(true);
   expect(addIncidentDeduped([base],{...again,depId:'d2'}).added).toBe(true);
   expect(dedupeIncidents([base,again,{...again,id:'c',startedAt:1000000+120000}])).toHaveLength(1);
 });
 it('impact/MTTR edges: unknown and operational never count as hit',()=>{
   const dep=(id:string,features:string[])=>({id,name:id,provider:id,statusUrl:'https://x.io/api/v2/status.json',pageUrl:'https://x.io',features,owner:'P',criticality:'high' as const});
   const chk=(indicator:any)=>[{at:1,indicator,description:'',latencyMs:1,error:''}];
   const deps=[dep('a',['F1']),dep('b',['F2']),dep('c',['F3']),dep('d',['F4']),dep('e',['F5'])];
   const hist={a:chk('unknown'),b:chk('none'),c:chk('maintenance'),d:chk('critical'),e:[]};
   expect(impactedFeatures(deps,hist).map(i=>i.feature)).toEqual(['F4','F3']); // worst first, unknown/none/no-check excluded
   expect(uptimePct(chk('unknown'))).toBeNull();
   const inc=(startedAt:number,resolvedAt:number|null):Incident=>({id:'x'+startedAt,depId:'a',title:'t',startedAt,resolvedAt,impact:'major',note:''});
   expect(mttrMin([])).toBeNull();
   expect(mttrMin([inc(1000,null)])).toBeNull(); // open only
   expect(mttrMin([inc(1000,1000),inc(5000,1000)])).toBeNull(); // zero/negative durations ignored, not averaged in
   expect(mttrMin([inc(0,60*60000),inc(0,120*60000),inc(0,null)])).toBe(90);
   // same-title pair straddling a fixed 6h clock boundary still dedupes
   const boundary=6*3600000;
   expect(dedupeIncidents([inc(boundary-60000,boundary),inc(boundary+60000,null)])).toHaveLength(1);
   expect(parseStatus({status:'major'}).indicator).toBe('unknown');
   expect(parseStatus({components:['junk',null,{status:'banana'}]}).indicator).toBe('unknown');
 });
});
