import {describe,it,expect} from 'vitest';
import {coverage,parseCsv,exportCsv,sampleJobs,sampleDrills,sha256Hex} from './lib';
describe('vaultverify',()=>{
 it('coverage gaps: untested>30, checksum, RTO',()=>{const c=coverage(sampleJobs,sampleDrills);expect(c.verified).toBe(1);expect(c.pct).toBe(33);
   expect(c.findings.some(f=>f.gap.includes('untested'))).toBe(true);expect(c.findings.some(f=>f.gap.includes('checksum'))).toBe(true);
   expect(c.findings.some(f=>f.gap.includes('never'))).toBe(true);});
 it('csv import tolerant',()=>{const j=parseCsv('name,source,owner,rto\nDB backup,db1,Ops,120');expect(j[0].name).toBe('DB backup');expect(j[0].rtoTargetMin).toBe(120);});
 it('export formula guard',()=>{const j=[{...sampleJobs[0],name:'=evil'}];expect(exportCsv(j,[])).toContain("'=evil");});
 it('sha256 known vector',async()=>{expect(await sha256Hex(new TextEncoder().encode('abc').buffer as ArrayBuffer)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');});
});
