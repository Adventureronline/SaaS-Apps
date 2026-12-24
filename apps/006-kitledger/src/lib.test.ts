import{describe,it,expect}from'vitest';
import{bookValueMinor,completedMonths,warrantyState,refreshReasons,isOverdueReturn,importAssets,toCsv,parseMac,macFlags,parseManuf,lookupOui,qrPayload,defaultSettings,isJunkSerial,type Asset}from'./lib';
const base=(p:Partial<Asset>):Asset=>({id:'x',tag:'KIT-0001',type:'laptop',make:'Dell',model:'X',serial:'ABC123',mac:'',assignee:'',department:'',location:'',status:'in-stock',condition:'good',purchaseDate:'2024-01-15',costMinor:120000,currency:'USD',warrantyEnd:'2027-01-14',expectedReturn:'',notes:'',history:[],...p});
describe('depreciation',()=>{
 it('straight line to salvage floor',()=>{
  expect(completedMonths('2024-01-15','2025-01-14')).toBe(11);
  expect(completedMonths('2024-01-15','2025-01-15')).toBe(12);
  // 120000, salvage 6000, life 36mo, 12mo -> 120000-38000=82000
  expect(bookValueMinor(base({}),defaultSettings,'2025-01-15')).toBe(82000);
  expect(bookValueMinor(base({}),defaultSettings,'2030-01-15')).toBe(6000);
  expect(bookValueMinor(base({costMinor:null}),defaultSettings)).toBeNull();
 });
});
describe('warranty/refresh/overdue',()=>{
 it('states',()=>{
  expect(warrantyState(base({warrantyEnd:''})).state).toBe('unknown');
  expect(warrantyState(base({warrantyEnd:'2026-01-01'}),'2026-12-24').state).toBe('expired');
  expect(warrantyState(base({warrantyEnd:'2027-02-01'}),'2026-12-24').state).toBe('expiring');
  expect(refreshReasons(base({purchaseDate:'2020-01-01',warrantyEnd:'2023-01-01'}),defaultSettings,'2026-12-24').length).toBe(2);
  expect(refreshReasons(base({status:'retired',purchaseDate:'2020-01-01'}),defaultSettings,'2026-12-24')).toEqual([]);
  expect(isOverdueReturn(base({status:'in-use',expectedReturn:'2026-12-01'}),'2026-12-24')).toBe(true);
  expect(isOverdueReturn(base({status:'in-stock',expectedReturn:'2026-12-01'}),'2026-12-24')).toBe(false);
 });
});
describe('csv import',()=>{
 const csv='tag,type,make,model,serial,assignee,cost,purchaseDate,warrantyEnd\nKIT-1000,laptop,Dell,Latitude,SN111,Alice,1000.50,2024-01-01,2027-01-01\nKIT-1001,monitor,LG,27,To be filled by O.E.M.,,300,2024-02-01,\nKIT-1002,laptop,HP,Elite,SN111,Bob,900,2024-01-01,\n';
 it('dedupe + junk serial + idempotent',()=>{
  const r=importAssets([],csv);
  expect(r.added).toBe(2);expect(r.skipped.length).toBe(1);expect(r.warnings.join()).toMatch(/placeholder/);
  expect(r.assets[0].costMinor).toBe(100050);expect(r.assets[0].status).toBe('in-use');
  const r2=importAssets(r.assets,csv);expect(r2.added).toBe(0);
 });
 it('tag/serial conflict blocked',()=>{
  const ex=[base({tag:'KIT-1',serial:'AAA'}),base({id:'y',tag:'KIT-2',serial:'BBB'})];
  const r=importAssets(ex,'tag,serial,make\nKIT-1,BBB,NewMake\n');
  expect(r.skipped[0].reason).toMatch(/conflict/);
 });
 it('roundtrip + formula guard',()=>{
  const out=toCsv([base({notes:'=cmd'})]);expect(out).toContain("'=cmd");
  const r=importAssets([],out);expect(r.assets[0].serial).toBe('ABC123');
 });
 it('junk detection',()=>{expect(isJunkSerial('00000000')).toBe(true);expect(isJunkSerial('5CD1234ABC')).toBe(false)});
});
describe('mac/oui',()=>{
 it('parse formats + randomized flag',()=>{
  expect(parseMac('3c22.fb00.0001')).toBe('3C:22:FB:00:00:01');
  expect(parseMac('F8-BC-12-00-00-01')).toBe('F8:BC:12:00:00:01');
  expect(parseMac('xyz')).toBeNull();
  expect(macFlags('DA:A6:32:00:00:01').locallyAdministered).toBe(true);
  expect(macFlags('DC:A6:32:00:00:01').locallyAdministered).toBe(false);
 });
 it('manuf parse + longest prefix',()=>{
  const map=parseManuf('# comment\n3C:22:FB\tApple\tApple, Inc.\n00:00:0C\tCisco\tCisco Systems, Inc\n');
  expect(lookupOui(map,'3C:22:FB:11:22:33')).toBe('Apple, Inc.');
  expect(lookupOui(map,'00:00:0C:11:22:33')).toBe('Cisco Systems, Inc');
  expect(lookupOui(map,'FF:FF:FF:11:22:33')).toBeNull();
 });
 it('qr payload has no personal data',()=>{expect(qrPayload(base({assignee:'Alice'}))).toBe('KITLEDGER:KIT-0001')});
});
