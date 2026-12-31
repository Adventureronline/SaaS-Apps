import {describe,it,expect} from 'vitest'
import {PRICES,cost,summarize,parseImport,switchSaving,estimate,toCSV,safeUrl} from './lib'
const r=(model:string,i:number,o:number,c=0)=>({id:model,date:'2026-12-31',model,feature:'chat',inputTokens:i,outputTokens:o,cachedTokens:c,calls:10})
describe('ModelMeter core',()=>{
 it('hand-checked cost with cache: sonnet 1M fresh? (2M in,1M cached,1M out)=2+0.1+10',()=>{expect(cost(r('claude-sonnet-5.6',2e6,1e6,1e6),PRICES)).toBeCloseTo(12.1,6)})
 it('unknown model stays unknown, never guessed',()=>{const s=summarize([r('no-such-model-xyz',1e6,1e6),r('gemini-2.5-flash-lite',1e6,1e6)],PRICES);expect(s.unknown).toHaveLength(1);expect(s.total).toBeCloseTo(.5,6)})
 it('CSV import aliases + hostile rows skipped',()=>{const x=parseImport('date,model,feature,requests,prompt_tokens,completion_tokens\n2026-12-31,gemini-3.5-flash-lite,chat,5,1000,200\n2026-02-30,gemini-3.5-flash-lite,chat,5,1000,200\n2026-12-31,,chat,5,-9,200');expect(x.rows).toHaveLength(1);expect(x.errors[0]).toContain('2')})
 it('JSON import + quoted CSV formula guard in export',()=>{const x=parseImport('[{"date":"2026-12-31","model":"gpt-5.4-mini","feature":"=cmd","input_tokens":1000000,"output_tokens":0}]');expect(x.rows).toHaveLength(1);expect(toCSV(x.rows,PRICES)).toContain('"\'=cmd"')})
 it('switch saving direction: sonnet->haiku saves, reverse costs more',()=>{const rows=[r('claude-sonnet-5.6',1e6,1e6)];expect(switchSaving(rows,PRICES,'claude-sonnet-5.6','claude-haiku-5.5')!.saving).toBeCloseTo(11.4,6);expect(switchSaving([r('claude-haiku-5.5',1e6,1e6)],PRICES,'claude-haiku-5.5','claude-sonnet-5.6')!.saving).toBeLessThan(0)})
 it('estimator: 1000 calls 2k/500 flash-lite = 0.6+1.25',()=>{expect(estimate(1000,2000,500,'gemini-3.5-flash-lite',PRICES)!.cost).toBeCloseTo(1.85,6);expect(estimate(-1,1,1,'gemini-3.5-flash-lite',PRICES)).toBeNull()})
 it('unsafe source links blocked',()=>{expect(safeUrl('javascript:alert(1)')).toBe('#');expect(safeUrl('https://example.com')).toContain('https')})
 it('cached clamped to input, negative tokens not negative cost',()=>{expect(cost(r('gemini-2.5-flash-lite',100,0,99999),PRICES)).toBeGreaterThanOrEqual(0)})
})
