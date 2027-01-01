import{describe,it,expect}from'vitest';
import{bookValueMinor,completedMonths,warrantyState,refreshReasons,isOverdueReturn,importAssets,toCsv,parseMac,macFlags,classifyMac,parseManuf,lookupOui,qrPayload,parseQrPayload,defaultSettings,isJunkSerial,samples,normalizeAsset,normalizeDate,addMonthsISO,nextTag,collectEverUsedTags,tagWasEverUsed,detectImportPreset,csvHeaders,mapAssetType,mapStatus,realAssets,purgeSamples,fleetBookValueMinor,makeBackup,parseBackup,startStocktake,recordStocktakeScan,stocktakeSummary,finishStocktake,stocktakeCsv,normalizeStocktakeSession,type Asset}from'./lib';
const base=(p:Partial<Asset>):Asset=>({id:'x',tag:'KIT-0001',name:'',source:'',checkedAt:'',type:'laptop',make:'Dell',model:'X',serial:'ABC123',mac:'',assignee:'',department:'',location:'',status:'in-stock',condition:'good',purchaseDate:'2024-01-15',costMinor:120000,currency:'USD',warrantyEnd:'2027-01-14',expectedReturn:'',notes:'',history:[],...p});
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
 it('nextTag never fills a gap (gap may be a retired label)',()=>{expect(nextTag([base({tag:'KIT-0002'})])).toBe('KIT-0003')});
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

describe('tag allocation: retired numbers never reused',()=>{
 it('gap, retired and deleted numbers are all skipped',()=>{
  expect(nextTag([])).toBe('KIT-0001');
  expect(nextTag([base({tag:'KIT-0001'}),base({id:'y',tag:'KIT-0003'})])).toBe('KIT-0004'); // 0002 gap not reused
  expect(nextTag([base({tag:'KIT-0005',status:'retired'})])).toBe('KIT-0006');
  expect(nextTag([],['KIT-0007'])).toBe('KIT-0008'); // deleted asset, only ever-used record remains
  expect(nextTag([base({tag:'KIT-9999'})])).toBe('KIT-10000');
  expect(nextTag([base({tag:'LAPTOP-42'})])).toBe('KIT-0001'); // foreign tags do not burn KIT numbers
 });
 it('ever-used collection keeps retired, excludes samples, only grows',()=>{
  const ever=collectEverUsedTags([base({tag:'KIT-0002',status:'retired'}),base({id:'s',tag:'KIT-0001',sample:true})],['KIT-0009']);
  expect(ever).toEqual(['KIT-0002','KIT-0009']);
  expect(tagWasEverUsed('kit 0002',ever)).toBe(true);
  expect(tagWasEverUsed('KIT-0001',ever)).toBe(false); // sample tag was never a real label
 });
 it('import allocation skips ever-used and warns on reappearing retired tag',()=>{
  const r=importAssets([],'make,model,serial\nDell,X,SN1\n','import',{everUsedTags:['KIT-0001','KIT-0002']});
  expect(r.assets[0].tag).toBe('KIT-0003');
  const r2=importAssets([],'tag,serial\nKIT-0001,SN9\n','import',{everUsedTags:['KIT-0001']});
  expect(r2.warnings.join()).toMatch(/used before/);
 });
});
describe('import presets: Intune / Jamf / Snipe-IT',()=>{
 const intune='Device name,Serial number,User,Model,Manufacturer,Operating system,Wi-Fi MAC,Enrollment date,Compliance\nALICE-LAPTOP,5CD1234ABC,alice@example.com,Latitude 5440,Dell,Windows,3C:22:FB:00:00:01,2025-06-01,Compliant\nBOB-IPHONE,F2LX1234ABCD,bob@example.com,iPhone 15,Apple,iOS,3C:22:FB:00:00:02,2025-06-02,Compliant\n';
 it('detects and maps Intune, provenance stamped, enrollment is not purchase',()=>{
  expect(detectImportPreset(csvHeaders(intune))).toBe('intune');
  const r=importAssets([],intune,'import',{now:'2027-01-01T10:00:00.000Z'});
  expect(r.preset).toBe('intune');expect(r.added).toBe(2);
  expect(r.assets[0].name).toBe('ALICE-LAPTOP');expect(r.assets[0].assignee).toBe('alice@example.com');
  expect(r.assets[0].make).toBe('Dell');expect(r.assets[0].mac).toBe('3C:22:FB:00:00:01');
  expect(r.assets[0].purchaseDate).toBe(''); // enrollment date never becomes purchase date
  expect(r.assets[0].warrantyEnd).toBe(''); // unknown stays unknown
  expect(r.assets[0].source).toBe('Microsoft Intune export');expect(r.assets[0].checkedAt).toBe('2027-01-01T10:00:00.000Z');
  expect(r.assets[0].status).toBe('in-use');
  expect(r.assets[1].type).toBe('phone');
  const r2=importAssets(r.assets,intune);expect(r2.added).toBe(0); // re-import dedupes by serial
 });
 const jamf='Computer Name,Serial Number,Username,Real Name,Model,Asset Tag,Department,Building,Room,MAC Address,Last Check-in\nCarol MacBook,C02XL123J1H0,carol,Carol Danvers,MacBook Pro 14,KIT-0200,Engineering,HQ,Floor 3,3C:22:FB:00:00:03,2026-12-30\n';
 it('detects and maps Jamf (Apple make, real name, building/room, asset tag)',()=>{
  expect(detectImportPreset(csvHeaders(jamf))).toBe('jamf');
  const r=importAssets([],jamf);
  expect(r.preset).toBe('jamf');expect(r.assets[0].tag).toBe('KIT-0200');
  expect(r.assets[0].make).toBe('Apple');expect(r.assets[0].type).toBe('laptop');
  expect(r.assets[0].assignee).toBe('Carol Danvers');expect(r.assets[0].department).toBe('Engineering');
  expect(r.assets[0].location).toBe('HQ — Floor 3');expect(r.assets[0].purchaseDate).toBe('');
  expect(importAssets(r.assets,jamf).added).toBe(0);
 });
 const snipe='Asset Tag,Name,Serial,Model,Manufacturer,Category,Assigned To,Status Label,Location,Purchase Date,Purchase Cost,Warranty,Notes\nKIT-0300,Dan Laptop,SN300,ThinkPad T14,Lenovo,Laptops,Dan Reyes,Deployed,HQ,2024-01-15,"$1,150.00",36, Dock included\nKIT-0301,Spare Monitor,SN301,27UP850,LG,Monitors,Store Room,Ready to Deploy,Store,2024-02-01,449,24,\nKIT-0302,Old Phone,SN302,Galaxy A54,Samsung,Mobile Phones,,Archived,Store,2021-01-01,379,24,\n';
 it('detects and maps Snipe-IT (category/status synonyms, warranty months, explicit status wins)',()=>{
  expect(detectImportPreset(csvHeaders(snipe))).toBe('snipe-it');
  const r=importAssets([],snipe);
  expect(r.preset).toBe('snipe-it');expect(r.added).toBe(3);
  expect(r.assets[0].type).toBe('laptop');expect(r.assets[0].status).toBe('in-use');
  expect(r.assets[0].costMinor).toBe(115000);expect(r.assets[0].warrantyEnd).toBe('2027-01-14'); // 36 months from purchase, minus a day
  expect(r.assets[1].type).toBe('monitor');expect(r.assets[1].status).toBe('in-stock'); // assigned to a room, not a person
  expect(r.assets[2].type).toBe('phone');expect(r.assets[2].status).toBe('retired'); // Archived
  expect(importAssets(r.assets,snipe).added).toBe(0);
 });
 it('warranty months without purchase date stays unknown; generic file stays generic',()=>{
  const r=importAssets([],'Asset Tag,Assigned To,Status Label,Warranty\nKIT-1,Alice,Deployed,36\n');
  expect(r.assets[0].warrantyEnd).toBe('');expect(r.warnings.join()).toMatch(/month count/);
  expect(detectImportPreset(csvHeaders('tag,make,serial\nKIT-1,Dell,SN1\n'))).toBe('generic');
  expect(mapAssetType('Laptops')).toBe('laptop');expect(mapAssetType('banana')).toBeNull();
  expect(mapStatus('Ready to Deploy')).toBe('in-stock');expect(mapStatus('banana')).toBeNull();
 });
 it('preset numeric id is not mistaken for an asset tag; MAC dedupe when serial is junk',()=>{
  const jamfId='ID,Computer Name,Serial Number,Username,MAC Address\n42,NoSerial Mac,To be filled by O.E.M.,erin,3C:22:FB:00:00:09\n';
  const r=importAssets([],jamfId);
  expect(r.assets[0].tag).toBe('KIT-0001'); // allocated, not "42"
  expect(r.assets[0].serial).toBe('');
  const r2=importAssets(r.assets,jamfId);expect(r2.added).toBe(0); // deduped by MAC
 });
});
describe('samples: purge on first real data, never in totals/exports unlabelled',()=>{
 it('first real import clears samples; later import beside real data does not',()=>{
  const withSamples=samples('2027-01-01');
  const r=importAssets(withSamples,'tag,make,serial\nKIT-1000,Dell,SN1000\n');
  expect(r.samplesPurged).toBe(8);expect(r.assets.length).toBe(1);expect(r.assets[0].sample).toBeFalsy();
  const mixed=[base({tag:'KIT-1000'}),...samples('2027-01-01')];
  const r2=importAssets(mixed,'tag,make,serial\nKIT-1001,HP,SN1001\n');
  expect(r2.samplesPurged).toBe(0);expect(r2.assets.filter(a=>a.sample).length).toBe(8);
  expect(purgeSamples(mixed).removed).toBe(8);expect(realAssets(mixed).length).toBe(1);
 });
 it('fleet book value excludes samples and unknown is null, never 0',()=>{
  const onlySamples=fleetBookValueMinor(samples('2027-01-01'),defaultSettings,'2027-01-01');
  expect(onlySamples.totalMinor).toBeNull();expect(onlySamples.known).toBe(0);
  const unknownCost=fleetBookValueMinor([base({costMinor:null})],defaultSettings,'2027-01-01');
  expect(unknownCost.totalMinor).toBeNull();expect(unknownCost.unknown).toBe(1);
  const partial=fleetBookValueMinor([base({}),base({id:'y',tag:'KIT-0002',costMinor:null})],defaultSettings,'2025-01-15');
  expect(partial.totalMinor).toBe(82000);expect(partial.unknown).toBe(1);
 });
 it('CSV export labels samples and carries provenance; re-import keeps the label',()=>{
  const csv=toCsv([base({source:'Snipe-IT export',checkedAt:'2027-01-01T10:00:00.000Z'}),base({id:'s',tag:'KIT-0002',serial:'SMP1',sample:true})]);
  expect(csv).toContain('SAMPLE');expect(csv).toContain('Snipe-IT export');
  const r=importAssets([],csv);
  expect(r.assets.find(a=>a.tag==='KIT-0002')?.sample).toBe(true);
  expect(r.assets.find(a=>a.tag==='KIT-0001')?.sample).toBeFalsy();
 });
});
describe('backup round-trip',()=>{
 it('export -> restore preserves assets, settings, provenance and ever-used tags',()=>{
  const assets=[base({source:'Jamf export',checkedAt:'2027-01-01T10:00:00.000Z'}),base({id:'y',tag:'KIT-0003',serial:'SN3',status:'retired'})];
  const backup=makeBackup(assets,{...defaultSettings,currency:'EUR'},['KIT-0002'],'IT — Sam','2027-01-01T12:00:00.000Z');
  const restored=parseBackup(JSON.stringify(backup),[]);
  expect(restored?.assets.length).toBe(2);expect(restored?.settings.currency).toBe('EUR');
  expect(restored?.assets[0].source).toBe('Jamf export');
  expect(restored?.everUsedTags).toEqual(['KIT-0001','KIT-0002','KIT-0003']); // deleted 0002 carried
  expect(nextTag(restored!.assets,restored!.everUsedTags)).toBe('KIT-0004');
  expect(restored?.actor).toBe('IT — Sam');
 });
 it('hostile backup: duplicate tags/ids, malformed rows, prior ever-used never shrinks',()=>{
  const hostile=JSON.stringify({app:'KitVault',assets:[base({}),base({serial:'OTHER'}),{nope:true},base({id:'x',tag:'KIT-0009',serial:'SN9'})],settings:{currency:'usd!',salvagePct:9999}});
  const r=parseBackup(hostile,['KIT-0050']);
  expect(r?.assets.length).toBe(2);expect(r?.skipped).toBe(2);
  expect(new Set(r!.assets.map(a=>a.id)).size).toBe(2);
  expect(r?.everUsedTags).toContain('KIT-0050');
  expect(r?.settings.salvagePct).toBe(100);
  expect(parseBackup('not json')).toBeNull();expect(parseBackup({assets:'nope'})).toBeNull();
 });
});
describe('stocktake',()=>{
 const fleet=[base({tag:'KIT-0001',serial:'SN1',assignee:'Alice'}),base({id:'b',tag:'KIT-0002',serial:'SN2'}),base({id:'c',tag:'KIT-0003',serial:'SN3',status:'retired'}),base({id:'s',tag:'KIT-0004',serial:'SMP4',sample:true})];
 it('seen / duplicate / unexpected / missing, samples and retired never expected',()=>{
  let session=startStocktake(fleet,'2027-01-01T09:00:00.000Z');
  expect(session.expectedTags).toEqual(['KIT-0001','KIT-0002']);
  let r=recordStocktakeScan(session,fleet,'KITVAULT:KIT-0001');session=r.session;expect(r.outcome).toBe('seen');
  r=recordStocktakeScan(session,fleet,'kitledger:KIT-0001');session=r.session;expect(r.outcome).toBe('duplicate');
  r=recordStocktakeScan(session,fleet,'SN2');session=r.session;expect(r.outcome).toBe('seen'); // serial scan
  r=recordStocktakeScan(session,fleet,'KIT-9999');session=r.session;expect(r.outcome).toBe('unexpected');
  r=recordStocktakeScan(session,fleet,'KIT-0003');session=r.session;expect(r.outcome).toBe('unexpected');expect(r.message).toMatch(/retired/);
  r=recordStocktakeScan(session,fleet,'KIT-0004');session=r.session;expect(r.message).toMatch(/SAMPLE/);
  r=recordStocktakeScan(session,fleet,'  ');expect(r.outcome).toBe('empty');
  const sum=stocktakeSummary(session,fleet);
  expect(sum.seen.length).toBe(2);expect(sum.missing.length).toBe(0);expect(sum.unexpected.length).toBe(3);
  expect(sum.pctSeen).toBe(100);expect(sum.complete).toBe(false); // unexpected items mean not clean
 });
 it('finish stamps seen provenance, missing keeps status, finish is idempotent, export is formula-safe',()=>{
  let session=startStocktake(fleet,'2027-01-01T09:00:00.000Z');
  session=recordStocktakeScan(session,fleet,'KIT-0001').session;
  session=recordStocktakeScan(session,fleet,'=cmd|calc').session; // hostile scanned code
  const done=finishStocktake(session,fleet,'IT — Sam','2027-01-01T11:00:00.000Z');
  const seen=done.assets.find(a=>a.tag==='KIT-0001')!,missing=done.assets.find(a=>a.tag==='KIT-0002')!;
  expect(seen.source).toBe('Stocktake');expect(seen.checkedAt).toBe('2027-01-01T11:00:00.000Z');
  expect(seen.history.at(-1)?.event).toBe('stocktake-seen');
  expect(missing.status).toBe('in-stock'); // not auto-lost
  expect(missing.history.at(-1)?.event).toBe('stocktake-missing');
  const again=finishStocktake(done.session,done.assets,'IT — Sam','2027-01-02T11:00:00.000Z');
  expect(again.assets.find(a=>a.tag==='KIT-0001')!.history.length).toBe(seen.history.length);
  const late=recordStocktakeScan(done.session,done.assets,'KIT-0002');expect(late.outcome).toBe('finished');
  const csv=stocktakeCsv(done.session,done.assets);
  expect(csv).toContain('missing-not-seen');expect(csv).toContain("'=cmd|calc");expect(csv).not.toContain('\n=cmd');
 });
 it('empty stocktake is unknown, never 100% complete; session survives normalize round-trip',()=>{
  const session=startStocktake(samples('2027-01-01'));
  const sum=stocktakeSummary(session,samples('2027-01-01'));
  expect(sum.expected).toBe(0);expect(sum.pctSeen).toBeNull();expect(sum.complete).toBe(false);
  const restored=normalizeStocktakeSession(JSON.parse(JSON.stringify(session)));
  expect(restored?.expectedTags).toEqual([]);
  expect(normalizeStocktakeSession({expectedTags:'nope'})).toBeNull();
  expect(normalizeStocktakeSession(null)).toBeNull();
 });
});
