import {describe,it,expect} from 'vitest';
import {parseStatus,impactedFeatures,uptimePct,mttrMin,incidentsCsv,sampleData,PRESETS} from './lib';
describe('outageledger',()=>{
 it('parses statuspage indicator',()=>{expect(parseStatus({status:{indicator:'major',description:'Partial outage'}})).toEqual({indicator:'major',description:'Partial outage'});expect(parseStatus({}).indicator).toBe('unknown')});
 it('impact map from sample',()=>{const s=sampleData();const imp=impactedFeatures(s.deps,s.history);expect(imp.map(i=>i.feature)).toContain('AI chat');expect(imp.map(i=>i.feature)).toContain('CDN')});
 it('uptime and mttr',()=>{const s=sampleData();expect(uptimePct(s.history.sample0)).toBe(100);expect(mttrMin(s.incidents)).toBe(90)});
 it('csv formula guard',()=>{const s=sampleData();s.incidents[0].title='=cmd';expect(incidentsCsv(s.deps,s.incidents)).toContain("'=cmd")});
 it('presets cover required',()=>{expect(PRESETS.map(p=>p.name)).toEqual(expect.arrayContaining(['GitHub','Cloudflare','Discord','OpenAI','Vercel']))});
});
