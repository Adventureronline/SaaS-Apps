import{describe,it,expect}from'vitest';
import{bookValueMinor,completedMonths,warrantyState,refreshReasons,isOverdueReturn,importAssets,toCsv,parseMac,macFlags,classifyMac,parseManuf,lookupOui,qrPayload,parseQrPayload,defaultSettings,isJunkSerial,samples,normalizeAsset,normalizeDate,addMonthsISO,nextTag,type Asset}from'./lib';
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
  expect(classifyMac('FF:FF:FF:FF:FF:FF')).toBe('broadcast');
  expect(classifyMac('01:00:5E:00:00:FB')).toBe('multicast');
  expect(classifyMac('DA:A6:32:00:00:01')).toBe('locally-administered');
  expect(classifyMac('00:00:00:00:00:00')).toBe('zero');
  expect(classifyMac('3C:22:FB:00:00:01')).toBe('global');
 });
 it('manuf parse + longest prefix',()=>{
  const map=parseManuf('# comment\n3C:22:FB\tApple\tApple, Inc.\n00:00:0C\tCisco\tCisco Systems, Inc\n');
  expect(lookupOui(map,'3C:22:FB:11:22:33')).toBe('Apple, Inc.');
  expect(lookupOui(map,'00:00:0C:11:22:33')).toBe('Cisco Systems, Inc');
  expect(lookupOui(map,'FF:FF:FF:11:22:33')).toBeNull();
 });
 it('qr payload has no personal data',()=>{expect(qrPayload(base({assignee:'Alice'}))).toBe('KITVAULT:KIT-0001');expect(parseQrPayload('KITVAULT:KIT-0001')).toBe('KIT-0001');expect(parseQrPayload('kitledger:KIT-0001')).toBe('KIT-0001');expect(parseQrPayload('KIT-0001')).toBeNull()});
});

describe('dates/depreciation guards',()=>{
 it('invalid and future dates stay unknown, never active/full-value',()=>{
  expect(normalizeDate('2024/02/29')).toBe('2024-02-29');
  expect(normalizeDate('2023-02-29')).toBe('');
  expect(normalizeDate('15/01/2024')).toBe('');
  expect(warrantyState(base({warrantyEnd:'15/01/2024'}),'2026-01-01').state).toBe('unknown');
  expect(bookValueMinor(base({purchaseDate:'2999-01-01'}),defaultSettings,'2026-01-01')).toBeNull();
  expect(bookValueMinor(base({costMinor:-5}),defaultSettings,'2026-01-01')).toBeNull();
  expect(bookValueMinor(base({}),{...defaultSettings,salvagePct:500},'2025-01-15')).toBeLessThanOrEqual(120000);
  expect(completedMonths('2024-01-31','2024-02-29')).toBe(1);
  expect(addMonthsISO('2024-01-31',1)).toBe('2024-02-29');
  expect(refreshReasons(base({condition:'damaged',purchaseDate:'2025-01-01',warrantyEnd:'2028-01-01'}),defaultSettings,'2026-01-01')).toEqual(['condition: damaged']);
 });
 it('nextTag fills the first gap',()=>{expect(nextTag([base({tag:'KIT-0002'})])).toBe('KIT-0001')});
});
describe('csv hardening',()=>{
 it('partial sheet does not reset fields it does not mention',()=>{
  const ex=[base({tag:'KIT-1',type:'laptop',status:'in-use',assignee:'Alice',condition:'fair',currency:'EUR'})];
  const r=importAssets(ex,'tag,make\nKIT-1,Lenovo\n');
  expect(r.assets[0].make).toBe('Lenovo');expect(r.assets[0].type).toBe('laptop');
  expect(r.assets[0].status).toBe('in-use');expect(r.assets[0].condition).toBe('fair');expect(r.assets[0].currency).toBe('EUR');
 });
 it('junk serial / bad status / bad date / negative cost never overwrite',()=>{
  const ex=[base({tag:'KIT-1',serial:'REAL123',status:'in-use',warrantyEnd:'2027-01-01',costMinor:100000})];
  const r=importAssets(ex,'tag,serial,status,warrantyEnd,cost\nKIT-1,To be filled by O.E.M.,banana,15/01/2027,-50\n');
  expect(r.assets[0].serial).toBe('REAL123');expect(r.assets[0].status).toBe('in-use');
  expect(r.assets[0].warrantyEnd).toBe('2027-01-01');expect(r.assets[0].costMinor).toBe(100000);
  expect(r.warnings.length).toBeGreaterThanOrEqual(3);
 });
 it('quoted commas, BOM, CRLF and formula guard with leading space',()=>{
  const r=importAssets([],'\uFEFFtag,make,notes\r\nKIT-9,"Dell, Inc","line1\nline2"\r\n');
  expect(r.assets[0].make).toBe('Dell, Inc');expect(r.assets[0].notes).toContain('line2');
  expect(toCsv([base({notes:' =cmd'})])).toContain("' =cmd");
  expect(toCsv([base({notes:'a\rb'})])).toContain('"a\rb"');
 });
 it('mac rejects garbage and odd lengths',()=>{
  expect(parseMac('ZZ3C22FB')).toBeNull();expect(parseMac('3C22FB00')).toBeNull();
  expect(parseMac('3C22FB')).toBe('3C:22:FB:00:00:00');
  const map=parseManuf('00:1B:C5:00:00/36\tVendor36\tVendor36 Inc\n00:1B:C5:00:10/36\tOther36\tOther36 Ltd\n');
  expect(lookupOui(map,'00:1B:C5:00:02:33')).toBe('Vendor36 Inc');
  expect(lookupOui(map,'00:1B:C5:00:12:33')).toBe('Other36 Ltd');
 });
});
describe('samples + restore normalization',()=>{
 it('sample dates are relative to the given today',()=>{
  const s=samples('2026-12-26');
  expect(s.length).toBe(8);expect(s.every(a=>a.sample)).toBe(true);
  expect(s.some(a=>isOverdueReturn(a,'2026-12-26'))).toBe(true);
  expect(s.some(a=>warrantyState(a,'2026-12-26').state==='expiring')).toBe(true);
  expect(s.some(a=>warrantyState(a,'2026-12-26').state==='expired')).toBe(true);
  expect(s.some(a=>refreshReasons(a,defaultSettings,'2026-12-26').length>0)).toBe(true);
  expect(s.some(a=>a.warrantyEnd==='')).toBe(true);
  const later=samples('2030-06-15');
  expect(later[1].expectedReturn).not.toBe(s[1].expectedReturn);
  expect(isOverdueReturn(later[1],'2030-06-15')).toBe(true);
 });
 it('malformed backup rows are coerced or dropped',()=>{
  expect(normalizeAsset(null)).toBeNull();expect(normalizeAsset({})).toBeNull();
  const a=normalizeAsset({tag:'KIT-1',status:'banana',type:'rocket',history:'nope',costMinor:-1,warrantyEnd:'junk'});
  expect(a?.status).toBe('in-stock');expect(a?.type).toBe('other');expect(a?.history).toEqual([]);
  expect(a?.costMinor).toBeNull();expect(a?.warrantyEnd).toBe('');
 });
});
