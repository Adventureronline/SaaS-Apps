
import {describe,it,expect} from 'vitest';import {sample,analyze,parseCSV,toCSV,guard} from './lib';
describe('costledger',()=>{
 it('allocates and finds untagged/idle',()=>{const a=analyze(sample,'USD',{USD:1,EUR:.9});expect(a.byTeam[0].name).toBe('Platform');expect(a.untagged).toBe(420);expect(a.idleCost).toBe(420);expect(a.findings.some(f=>f.text.includes('old-worker'))).toBe(true)});
 it('parses bill csv with tags',()=>{const r=parseCSV('date,provider,service,resource,cost,currency,tags,utilization\n2026-12-01,AWS,EC2,vm1,100,USD,"team=core;env=prod",5');expect(r[0].team).toBe('core');expect(r[0].utilization).toBe(5)});
 it('unknown currency excluded',()=>{const a=analyze([{...sample[0],currency:'XYZ'}],'USD',{USD:1});expect(a.excluded).toBe(1);expect(a.total).toBe(0)});
 it('formula guard',()=>{expect(guard('=cmd')).toBe("'=cmd");expect(toCSV([{...sample[0],resource:'=x'}])).toContain("'=x")});
});
