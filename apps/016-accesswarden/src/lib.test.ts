import{describe,it,expect}from'vitest';import{findings,parseCsv,reviewCsv,sample}from'./lib'
const now=new Date('2026-12-26')
describe('accesswarden',()=>{
 it('flags leaver, admin no MFA, dormant, external',()=>{const f=findings(sample,now);expect(f.some(x=>x.kind.includes('Leaver'))).toBe(true);expect(f.some(x=>x.kind==='Admin without MFA')).toBe(true);expect(f.some(x=>x.kind.includes('Dormant'))).toBe(true);expect(f[0].severity).toBe('high')})
 it('admin sprawl >3',()=>{const g=Array.from({length:4},(_,i)=>({...sample[0],id:'a'+i,email:`a${i}@c.com`}));expect(findings(g,now).some(x=>x.kind==='Admin sprawl')).toBe(true)})
 it('parses users CSV',()=>{const g=parseCsv('email,role,mfa,last_login,status\nx@c.com,admin,yes,2026-12-01,active\ny@c.com,member,no,2026-01-01,leaver','Slack');expect(g).toHaveLength(2);expect(g[0].admin&&g[0].mfa).toBe(true);expect(g[1].employment).toBe('leaver')})
 it('review csv formula guard',()=>{expect(reviewCsv([{...sample[0],email:'=evil'}])).toContain("'=evil")})
})
