import{describe,it,expect}from'vitest'
import{match,sampleBank,parseQuestions,exportCsv,stale}from'./lib'
describe('answerledger',()=>{
 it('matches encryption',()=>{const m=match('Is data encrypted at rest?',sampleBank,'2026-12-26');expect(m?.a.id).toBe('a1');expect(m!.score).toBeGreaterThanOrEqual(50)})
 it('gap for unknown ISO',()=>{expect(match('Do you hold ISO 27001 certification?',sampleBank,'2026-12-26')).toBeNull()})
 it('expired answers never matched',()=>{expect(match('incident response breach plan',sampleBank,'2026-12-26')).toBeNull();expect(stale(sampleBank[3],'2026-12-26')).toBe(true)})
 it('parse paste + csv',()=>{const q=parseQuestions('Access,Do you use MFA?\nPlain question here?');expect(q[0].section).toBe('Access');expect(q[1].section).toBe('General')})
 it('export guards formula + gap blank',()=>{const csv=exportCsv([{id:'1',text:'=cmd',section:'S',status:'gap',confidence:0}],sampleBank);expect(csv).toContain("'=cmd")})
})
