import{describe,it,expect}from'vitest';import*as L from'./lib';
describe('classify',()=>{it('up/degraded/down',()=>{expect(L.classify(200,200,100,2000,true).state).toBe('up');expect(L.classify(200,200,3000,2000,true).state).toBe('degraded');expect(L.classify(503,200,100,2000,true).state).toBe('down');expect(L.classify(200,200,100,2000,false).state).toBe('degraded')});
it('error class',()=>{expect(L.errorClass(new Error('Failed to fetch'),false)).toContain('CORS');expect(L.errorClass(new Error('x'),true)).toBe('timeout')})});
describe('incidents',()=>{it('open close mttr',()=>{let inc=L.applyCheck('up',{at:0,state:'down',latencyMs:null,status:503,error:'HTTP 503',mode:'full'},[],'a');expect(inc).toHaveLength(1);inc=L.applyCheck('down',{at:3600000,state:'up',latencyMs:10,status:200,error:'',mode:'full'},inc,'a');expect(inc[0].closedAt).toBe(3600000);expect(L.mttr(inc)).toBe(60)});
it('no duplicate open',()=>{let inc=L.applyCheck(undefined,{at:0,state:'down',latencyMs:null,status:null,error:'x',mode:'full'},[],'a');inc=L.applyCheck('down',{at:1,state:'down',latencyMs:null,status:null,error:'x',mode:'full'},inc,'a');expect(inc).toHaveLength(1)})});
describe('uptime/csv/presets',()=>{it('uptime',()=>{const c=[0,1,2,3].map(i=>({at:i,state:i<3?'up':'down',latencyMs:1,status:200,error:'',mode:'full'} as L.Check));expect(L.uptime(c,0)).toBe(75);expect(L.uptime([],0)).toBeNull()});
it('csv roundtrip + formula guard',()=>{const s=L.samples(1000);const csv=L.toCsv([{...s.items[0],name:'=evil'}]);expect(csv).toContain("'=evil");const back=L.parseCsv(L.toCsv(s.items));expect(back).toHaveLength(4);expect(back[0].url).toContain('githubstatus')});
it('presets https',()=>{expect(L.PRESETS.every(p=>p.url.startsWith('https://'))).toBe(true);expect(L.PRESETS.length).toBeGreaterThanOrEqual(6)});
it('samples labelled',()=>{const s=L.samples();expect(s.items.every(i=>i.sample)).toBe(true);expect(Object.values(s.history).flat().every(c=>c.sample)).toBe(true)})});
describe('claude rules',()=>{const mk=(s:L.State,at:number):L.Check=>({at,state:s,latencyMs:1,status:200,error:'',mode:'full'});
it('suspect/down/recovering',()=>{expect(L.displayState([mk('down',0)])).toBe('SUSPECT');expect(L.displayState([mk('down',0),mk('down',1),mk('down',2)])).toBe('DOWN');expect(L.displayState([mk('down',0),mk('down',1),mk('down',2),mk('up',3)])).toBe('RECOVERING')});
it('url guards',()=>{expect(L.validateUrl('https://user:pass@x.com')).toContain('credentials');expect(L.validateUrl('http://169.254.169.254/')).toContain('blocked');expect(L.validateUrl('http://localhost:8080')).toContain('opt-in');expect(L.validateUrl('http://localhost:8080',true)).toBe('');expect(L.redactUrl('https://x.com/?token=abc&a=1')).toContain('REDACTED')});
it('percentile weighted',()=>{expect(L.percentile([10,20,30,40],50)).toBe(20);expect(L.percentile([10,20,30,40],95)).toBe(40);const w=L.weightedUptime([mk('up',0),mk('down',60000)],0,120000,60000);expect(w.pct).toBe(50)})});

describe('state machine neutrals',()=>{const mk=(s:L.State,at:number,status=200):L.Check=>({at,state:s,latencyMs:1,status,error:'',mode:'full'});
it('degraded/429 do not reset a down streak',()=>{expect(L.displayState([mk('down',0),mk('down',1),mk('degraded',2,429),mk('down',3)])).toBe('DOWN')});
it('degraded latest shows DEGRADED unless underlying DOWN',()=>{expect(L.displayState([mk('up',0),mk('degraded',1)])).toBe('DEGRADED');expect(L.displayState([mk('down',0),mk('down',1),mk('down',2),mk('degraded',3,429)])).toBe('DOWN')});
it('recovering only after a real DOWN, neutrals skipped',()=>{expect(L.displayState([mk('down',0),mk('up',1)])).toBe('UP');expect(L.displayState([mk('down',0),mk('down',1),mk('down',2),mk('up',3),mk('degraded',4),mk('up',5)])).toBe('UP');expect(L.displayState([mk('down',0),mk('down',1),mk('down',2),mk('up',3)])).toBe('RECOVERING')});
it('429 expected is up; lone degraded opens no incident',()=>{expect(L.classify(429,429,50,2000,true).state).toBe('up');expect(L.applyCheck('up',mk('degraded',0),[],'a')).toHaveLength(0)});
it('streakStart skips neutrals',()=>{expect(L.streakStart([mk('up',0),mk('down',10),mk('degraded',20,429),mk('down',30)])).toBe(10)})});
describe('uptime honesty',()=>{const mk=(s:L.State,at:number,status=200):L.Check=>({at,state:s,latencyMs:1,status,error:'',mode:'full'});
it('429 excluded, slow degraded counts against',()=>{const c=[mk('up',0),mk('degraded',60000,429),mk('degraded',120000),mk('up',180000)];expect(L.uptime(c,0)).toBe(66.7);
 const w=L.weightedUptime(c,0,240000,60000);expect(w.pct).toBe(66.7)});});
describe('ssrf forms',()=>{it('blocks mapped/reserved/subdomain forms',()=>{
 expect(L.validateUrl('http://[::ffff:127.0.0.1]/')).toContain('opt-in');
 expect(L.validateUrl('http://[::ffff:169.254.169.254]/',true)).toContain('blocked');
 expect(L.validateUrl('http://[fd00:ec2::254]/',true)).toContain('blocked');
 expect(L.validateUrl('http://foo.localhost:8080/')).toContain('opt-in');
 expect(L.validateUrl('http://0.0.0.0/')).toContain('blocked');
 expect(L.validateUrl('http://[fe80::1]/',true)).toContain('blocked');
 expect(L.validateUrl('https://example.com/health')).toBe('')});
it('csv import drops guarded rows, keeps allowLocal opt-in',()=>{
 const csv='name,provider,url,method,expected,keyword,timeoutMs,intervalMin,owner,criticality,slowMs,allowLocal\n'+
 'meta,x,http://169.254.169.254/,GET,200,,8000,5,,normal,2000,false\n'+
 'lan,x,http://192.168.1.5/health,GET,200,,8000,5,,normal,2000,false\n'+
 'lan-ok,x,http://192.168.1.5/health,GET,200,,8000,5,,normal,2000,true\n'+
 'pub,x,https://example.com/health,GET,200,,8000,5,,normal,2000,false';
 const back=L.parseCsv(csv);expect(back.map(i=>i.name)).toEqual(['lan-ok','pub']);expect(back[0].allowLocal).toBe(true)})});
describe('samples relative + coherent',()=>{it('12h at 5-min interval ending just before now',()=>{
 const now=Date.UTC(2026,11,26,12,0,0);const s=L.samples(now);
 for(const it of s.items){const h=s.history[it.id];expect(h).toHaveLength(145);expect(h[h.length-1].at).toBe(now-2*60000);
  expect(h[1].at-h[0].at).toBe(5*60000)}
 const discord=s.history[s.items[2].id];const downs=discord.filter(c=>c.state==='down');
 expect(downs.length).toBeGreaterThanOrEqual(3);
 expect(s.incidents[0].openedAt).toBe(downs[0].at); // opens at first 503
 expect(s.incidents[0].closedAt!).toBeGreaterThan(downs[downs.length-1].at);
 expect(L.displayState(discord)).toBe('UP');
 expect(L.displayState(s.history[s.items[3].id])).toBe('DEGRADED'); // OpenAI slow now
 // v0.3.0: sample history is excluded from uptime/MTTR entirely
 const w=L.weightedUptime(discord,now-864e5,now,5*60000);
 expect(w.pct).toBeNull();expect(w.coverage).toBe(0);
 expect(L.mttr(s.incidents)).toBeNull()})});

describe('advance v0.3.0',()=>{
 it('sample excluded from uptime even mixed with real checks',()=>{
  const s=L.samples(100000000);const h=s.history[s.items[0].id];
  const real:L.Check={at:100000000,state:'down',latencyMs:null,status:503,error:'x',mode:'full'};
  expect(L.uptime([...h,real],0)).toBe(0); // only the real down counts
  expect(L.uptime(h,0)).toBeNull()});
 it('purgeSamples keeps checked monitor converted, drops other sample',()=>{
  const s=L.samples();const out=L.purgeSamples(s,s.items[1].id);
  expect(out.items).toHaveLength(1);expect(out.items[0].sample).toBe(false);
  expect(Object.values(out.history).flat()).toHaveLength(0);expect(out.incidents).toHaveLength(0);
  expect(L.hasSample(out)).toBe(false)});
 it('webhook url validation hostile',()=>{
  expect(L.validateWebhookUrl('javascript:alert(1)')).not.toBe('');
  expect(L.validateWebhookUrl('data:text/plain,x')).not.toBe('');
  expect(L.validateWebhookUrl('https://user:pass@hooks.example.com/x')).toContain('credentials');
  expect(L.validateWebhookUrl('http://169.254.169.254/hook')).toContain('blocked');
  expect(L.validateWebhookUrl('http://192.168.1.5/hook')).not.toBe('');
  expect(L.validateWebhookUrl('https://hooks.example.com/services/abc')).toBe('')});
 it('webhook payload carries no secrets',()=>{
  const it0={...L.PRESETS[0],id:'x',url:'https://x.com/health?token=supersecret'};
  const payload=JSON.stringify(L.buildAlertPayload(it0,'DOWN',{at:0,state:'down',latencyMs:1,status:503,error:'fail ?token=supersecret',mode:'full'}));
  expect(payload).not.toContain('supersecret');expect(payload).toContain('REDACTED')});
 it('backup round-trip + dedupe + junk rejected',()=>{
  const s=L.samples();const back=L.parseBackup(JSON.stringify(L.makeBackup(s)));
  expect(back!.items).toHaveLength(4);expect(L.makeBackup(s).sample).toBe(true);
  const dup=L.parseBackup(JSON.stringify({items:[s.items[0],s.items[0]],history:{},incidents:[]}));
  expect(dup!.items).toHaveLength(1);
  expect(L.parseBackup('not json')).toBeNull();expect(L.parseBackup('{"x":1}')).toBeNull()});
 it('csv dedupe + sample labelled in export',()=>{
  const s=L.samples();const csv=L.toCsv(s.items);expect(csv).toContain('SAMPLE');
  const twice=L.parseCsv(csv+'\n'+csv.split('\n')[1]);expect(twice).toHaveLength(4)});
 it('edit-in-place preserves id, clears sample flag',()=>{
  const s=L.samples();const out=L.editIntegration(s.items,s.items[0].id,{name:'Renamed'});
  expect(out[0].id).toBe(s.items[0].id);expect(out[0].name).toBe('Renamed');expect(out[0].sample).toBe(false)});
 it('statuspage directory presets are https status APIs',()=>{
  const sp=L.PRESETS.filter(p=>p.url.includes('/api/v2/status.json'));
  expect(sp.length).toBeGreaterThanOrEqual(10);expect(sp.every(p=>p.url.startsWith('https://'))).toBe(true)});
});
