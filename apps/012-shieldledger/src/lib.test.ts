import{describe,it,expect}from'vitest';import{sample,score,gaps,grade,parseImport,toCsv,dmarcVerdict}from'./lib';
describe('shield',()=>{it('score transparent',()=>{expect(score(sample())).toBe(51);expect(grade(51)).toBe('At risk')});
it('gaps ranked by lost points',()=>{expect(gaps(sample())[0].lost).toBeGreaterThanOrEqual(gaps(sample())[1].lost)});
it('import csv evidence',()=>{const r=parseImport('id,status,evidence\nmfa,yes,Okta enforced\ndmarc,no,missing',sample());expect(r.matched).toBe(2);expect(r.updated[0].evidence).toContain('Okta')});
it('csv formula guard',()=>{const c=sample();c[0].evidence='=cmd';expect(toCsv(c)).toContain("'=cmd")});
it('dmarc verdict',()=>{expect(dmarcVerdict(['v=DMARC1; p=reject']).status).toBe('yes');expect(dmarcVerdict([]).status).toBe('no')})});
