import{describe,it,expect}from'vitest'
import{score,sample,parseDmarc,parseCsv,toCsv}from'./lib'
describe('vendorscope',()=>{
 it('sample stripe trusted, oldchat critical',()=>{const s=sample();expect(score(s[0]).score).toBeGreaterThanOrEqual(90);expect(score(s[2]).score).toBeLessThan(40);expect(score(s[2]).reasons.join()).toContain('expired')})
 it('dmarc parse',()=>{expect(parseDmarc(['v=DMARC1; p=reject'])).toBe('reject');expect(parseDmarc([])).toBe('missing');expect(parseDmarc(['v=DMARC1; p=none'])).toBe('none')})
 it('csv import/export guard',()=>{const v=parseCsv('name,domain,owner,criticality,reviewDue,evidence,evidenceExpiry,qtotal,qanswered\nAcme,acme.com,IT,high,2027-01-01,SOC 2,2027-06-01,10,10');expect(v).toHaveLength(1);expect(toCsv(v)).toContain('Acme')})
 it('no evidence deduction transparent',()=>{const v=sample()[0];v.evidence=[];expect(score(v).reasons.join()).toContain('-25')})
})
