import {describe,it,expect} from 'vitest';
import {parseLogs,findings,parseGrants,diffGrants,exportCsv,SAMPLE_CLOUDTRAIL,SAMPLE_BEFORE,SAMPLE_AFTER} from './lib';
describe('GrantScope',()=>{
 it('parses CloudTrail and flags admin+public',()=>{const ev=parseLogs(SAMPLE_CLOUDTRAIL);expect(ev).toHaveLength(4);expect(ev[0].provider).toBe('AWS');const f=findings(ev);expect(f.filter(x=>x.severity==='HIGH').length).toBeGreaterThanOrEqual(3)});
 it('parses GCP protoPayload',()=>{const ev=parseLogs(JSON.stringify([{timestamp:'2026-12-26T10:00:00Z',protoPayload:{methodName:'SetIamPolicy',authenticationInfo:{principalEmail:'a@co.com'},resourceName:'projects/x',request:{policy:{bindings:[{role:'roles/owner',members:['user:ravi@agency.com']}]}}}}]));expect(ev[0].provider).toBe('GCP');expect(findings(ev)[0].severity).toBe('HIGH')});
 it('parses Azure activity log',()=>{const ev=parseLogs(JSON.stringify({value:[{eventTimestamp:'2026-12-26T10:00:00Z',caller:'admin@co.com',operationName:{value:'Microsoft.Authorization/roleAssignments/write'},resourceId:'/subscriptions/x',properties:{role:'Owner'}}]}));expect(ev[0].provider).toBe('Azure');expect(findings(ev).length).toBeGreaterThan(0)});
 it('parses CSV and diffs snapshots dormant admin',()=>{const ev=parseLogs('time,actor,action,target\n2026-12-26,ana,AttachUserPolicy,ravi');expect(ev).toHaveLength(1);const d=diffGrants(parseGrants(SAMPLE_BEFORE),parseGrants(SAMPLE_AFTER));expect(d.adminAdded).toHaveLength(1);expect(d.dormant).toHaveLength(1);expect(d.added).toHaveLength(2)});
 it('export guards formulas',()=>{const ev=parseLogs('time,actor,action,target\n2026-12-26,=cmd,AttachUserPolicy,ravi');expect(exportCsv(ev,findings(ev))).toContain("'=cmd")});
});
