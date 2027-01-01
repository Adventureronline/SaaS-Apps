import { describe, it, expect } from 'vitest';
import { reconcile, monthlyPerSeat, convertMinor, importSubs, importAssigns, parseDate, realizedTotal, duplicateCategories, type Sub, type Assign } from './lib';
const sub: Sub = { id: '1', tool: 'Slack', vendor: 'Salesforce', category: 'Chat', seatsBought: 50, pricePerSeatMinor: 1500, cycle: 'monthly', currency: 'USD', renewalDate: '2027-01-15', noticeDays: 30, owner: 'IT', notes: '' };
const mk = (p: string, last: string, st: Assign['status'] = 'active'): Assign => ({ id: p, tool: 'Slack', person: p, email: '', lastActive: last, status: st, role: '' });
describe('reconciliation', () => {
  it('brief example: 50 seats, 38 active, 12 waste = $180/mo', () => {
    const a = [...Array(38)].map((_, i) => mk('p' + i, '2026-12-20'));
    const r = reconcile(sub, a, 60, '2026-12-25');
    expect(r.unused).toBe(12); expect(r.reclaimable).toBe(12); expect(r.monthlyWasteMinor).toBe(18000);
  });
  it('ghost + leaver counted, unknown never ghost/waste', () => {
    const r = reconcile(sub, [mk('a', '2026-12-24'), mk('b', '2026-01-01'), mk('c', '2026-12-24', 'left'), mk('d', '')], 60, '2026-12-25');
    expect(r.activeUsers).toBe(1); expect(r.ghost.length).toBe(1); expect(r.unknown.length).toBe(1);
    expect(r.leavers.length).toBe(1); expect(r.unused).toBe(46);
    expect(r.reclaimable).toBe(46 + 1 + 1); // unknown seat excluded from waste
  });
  it('renewal + notice dates', () => {
    const r = reconcile(sub, [], 60, '2026-12-25');
    expect(r.renewalIn).toBe(21); expect(r.noticeBy).toBe('2026-12-16'); expect(r.noticePassed).toBe(true);
  });
  it('annual normalized monthly', () => {
    expect(monthlyPerSeat({ ...sub, cycle: 'annual', pricePerSeatMinor: 18000 })).toBe(1500);
  });
  it('duplicate categories', () => {
    expect(duplicateCategories([sub, { ...sub, id: '2', tool: 'Teams' }, { ...sub, id: '3', tool: 'Figma', category: 'Design' }])).toEqual({ chat: ['Slack', 'Teams'] });
  });
});
describe('FX', () => {
  const rates = { INR: 92.89, EUR: 0.93502, GBP: 0.78278 }; // live 2026-12-24
  it('USD->INR', () => expect(convertMinor(1500, 'USD', 'INR', rates)).toBeCloseTo(139335));
  it('EUR->USD cross', () => expect(convertMinor(10000, 'EUR', 'USD', rates)).toBeCloseTo(10695, -1));
  it('same currency identity, missing rate null', () => {
    expect(convertMinor(500, 'GBP', 'GBP', {})).toBe(500);
    expect(convertMinor(500, 'EUR', 'INR', {})).toBeNull();
  });
});
describe('CSV import', () => {
  it('billed CSV tolerant headers + dedupe + annual', () => {
    const csv = 'Product,Licences,Price per seat,Billing,Currency,Renewal date\nSlack,50,15,monthly,USD,2027-01-15\nSlack,50,15,monthly,USD,2027-01-15\nFigma,20,180,annual,USD,15/03/2027';
    const r = importSubs(csv, []);
    expect(r.items.length).toBe(2); expect(r.dupes).toBe(1);
    expect(r.items[1].cycle).toBe('annual'); expect(r.items[1].renewalDate).toBe('2027-03-15');
    expect(importSubs(csv, r.items).items.length).toBe(0); // idempotent
  });
  it('users CSV leaver + dedupe by email', () => {
    const csv = 'Tool,User,Email,Last login,Status\nSlack,Asha,asha@x.com,2026-12-20,active\nSlack,Asha,asha@x.com,2026-12-20,active\nSlack,Old,old@x.com,2026-06-01,left';
    const r = importAssigns(csv, []);
    expect(r.items.length).toBe(2); expect(r.dupes).toBe(1); expect(r.items[1].status).toBe('left');
  });
  it('dates day-first + ISO', () => { expect(parseDate('05/06/2027')).toBe('2027-06-05'); expect(parseDate('2027-06-05')).toBe('2027-06-05'); });
});
describe('savings', () => {
  it('realized yearly total', () => expect(realizedTotal([{ id: '1', tool: 'Slack', person: 'x', seats: 12, monthlyMinorHome: 18000, date: '2026-12-25', evidence: '' }])).toBe(216000));
});

import { isValidISODate, isFxStale, parseMoneyMinor, parseCount, parseCurrency, fmtMoney, makeSamples, dedupeAssigns, csvCell } from './lib';
describe('advance audit regressions', () => {
  it('waste never exceeds spend when over-assigned', () => {
    const a = [...Array(15)].map((_, i) => mk('g' + i, '2025-01-01'));
    const r = reconcile({ ...sub, seatsBought: 10 }, a, 60, '2026-12-25');
    expect(r.overAssigned).toBe(5); expect(r.reclaimable).toBe(10);
    expect(r.monthlyWasteMinor).toBe(r.monthlySpendMinor);
  });
  it('minor units stay integer: annual + FX rounding', () => {
    expect(monthlyPerSeat({ ...sub, cycle: 'annual', pricePerSeatMinor: 10000 })).toBe(833);
    expect(convertMinor(833, 'USD', 'INR', { INR: 92.89 })).toBe(77377);
    expect(Number.isInteger(convertMinor(1, 'EUR', 'GBP', { EUR: 0.93502, GBP: 0.78278 })!)).toBe(true);
    expect(convertMinor(500, 'EUR', 'INR', { EUR: 0, INR: 92.89 })).toBeNull();
    expect(convertMinor(500, 'EUR', 'INR', { EUR: NaN, INR: 92.89 })).toBeNull();
  });
  it('fmtMoney shows cents, never rounds $15.50 to $16', () => {
    expect(fmtMoney(1550, 'USD')).toBe('$15.50');
    expect(fmtMoney(1500, 'USD')).toBe('$15');
    expect(fmtMoney(-1550, 'USD')).toBe('-$15.50');
  });
  it('ghost: threshold boundary; future/invalid/no date = unknown, never ghost', () => {
    const r = reconcile(sub, [mk('edge', '2026-10-26'), mk('over', '2026-10-25'), mk('future', '2027-06-01'), mk('bad', '2026-02-31'), mk('none', '')], 60, '2026-12-25');
    expect(r.activeUsers).toBe(1); // exactly 60d idle is not ghost
    expect(r.ghost.map(a => a.person)).toEqual(['over']);
    expect(r.unknown.map(a => a.person).sort()).toEqual(['bad', 'future', 'none']);
  });
  it('duplicate person rows count as one seat, freshest wins', () => {
    const dup = [{ ...mk('Asha', '2026-01-01'), email: 'asha@x.com' }, { ...mk('Asha', '2026-12-24'), id: 'a2', email: 'ASHA@x.com' }];
    expect(dedupeAssigns(dup).length).toBe(1);
    const r = reconcile(sub, dup, 60, '2026-12-25');
    expect(r.assigned).toBe(1); expect(r.activeUsers).toBe(1);
  });
  it('strict dates: Feb 31 rejected, month-first only when day-first impossible', () => {
    expect(isValidISODate('2027-02-31')).toBe(false);
    expect(parseDate('31/02/2027')).toBe('');
    expect(parseDate('06/25/2027')).toBe('2027-06-25');
    expect(parseDate('15 Mar 2027')).toBe('2027-03-15');
    expect(parseDate('not a date')).toBe('');
  });
  it('FX stale by rate age, not fetch time', () => {
    expect(isFxStale('2026-12-24', '2026-12-26')).toBe(false); // weekend-old ECB rate
    expect(isFxStale('2026-12-24', '2026-12-29')).toBe(true);
    expect(isFxStale('', '2026-12-26')).toBe(true);
    expect(isFxStale('2027-01-01', '2026-12-26')).toBe(true);
  });
  it('money/count/currency parsing traps', () => {
    expect(parseMoneyMinor('1,299.00')).toBe(129900);
    expect(parseMoneyMinor('₹650')).toBe(65000);
    expect(parseMoneyMinor('15,50')).toBe(1550);
    expect(parseMoneyMinor('-5')).toBeNull(); // never flipped positive
    expect(parseMoneyMinor('1.5e3')).toBeNull();
    expect(parseCount('1,000')).toBe(1000);
    expect(parseCount('50.5')).toBeNull();
    expect(parseCurrency('Rs')).toBe('INR');
    expect(parseCurrency('US Dollar')).toBe('USD');
    expect(parseCurrency('JPY')).toBeNull();
  });
  it('CSV headers with units/suffixes + warnings, unknown currency flagged', () => {
    const csv = 'Product,Total seats,Price per seat (USD),Currency,Renewal date\nSlack,"1,000","1,299.00",JPY,31/02/2027';
    const r = importSubs(csv, []);
    expect(r.items[0].seatsBought).toBe(1000);
    expect(r.items[0].pricePerSeatMinor).toBe(129900);
    expect(r.items[0].renewalDate).toBe('');
    expect(r.warnings.join(' ')).toMatch(/JPY/);
    expect(r.warnings.join(' ')).toMatch(/renewal date/);
  });
  it('assign dedupe: person-only vs email row, reclaimed does not block rejoin, fresher dupe updates', () => {
    const csv = 'Tool,User,Email address,Last active date,Status\nSlack,Asha,,2026-01-01,active\nSlack,Asha,asha@x.com,2026-12-24,active';
    const r = importAssigns(csv, []);
    expect(r.items.length).toBe(1); expect(r.dupes).toBe(1);
    expect(r.items[0].lastActive).toBe('2026-12-24'); // fresher evidence kept
    const rejoined = importAssigns(csv, [{ ...mk('Asha', '2026-01-01'), email: 'asha@x.com', reclaimed: '2026-06-01' }]);
    expect(rejoined.items.length).toBe(1);
  });
  it('csvCell neutralizes leading-space formula', () => {
    expect(csvCell(' =SUM(A1)')).toBe("' =SUM(A1)");
  });
  it('samples are relative to load day and internally consistent', () => {
    for (const today of ['2026-12-26', '2027-06-15']) {
      const { subs, assigns } = makeSamples(today);
      expect(subs.length).toBe(5);
      expect(subs.every(x => x.sample)).toBe(true);
      const recons = subs.map(x => reconcile(x, assigns, 60, today));
      const slack = recons[0];
      expect(slack.activeUsers).toBe(34); expect(slack.ghost.length).toBe(5); expect(slack.unknown.length).toBe(1);
      expect(slack.leavers.length).toBe(4); expect(slack.unused).toBe(6);
      expect(slack.monthlyWasteMinor).toBe(15 * 1500); // 6 unused + 5 ghost + 4 leaver; unknown excluded
      expect(recons[3].noticePassed).toBe(true);        // Zoom
      expect(recons[4].renewalIn).toBe(9);              // Notion urgent but actionable
      expect(recons[4].noticePassed).toBe(false);
      expect(duplicateCategories(subs)).toEqual({ chat: ['Slack', 'Microsoft Teams'] });
      expect(assigns.every(a => a.email.endsWith('@example.com'))).toBe(true);
    }
  });
});

import { parseFxV2, parseFxV1 } from './lib';
describe('live FX payloads (shapes verified live 2026-12-26)', () => {
  it('v2 array, oldest date wins', () => {
    const fx = parseFxV2([
      { date: '2026-12-26', base: 'USD', quote: 'EUR', rate: 0.93534 },
      { date: '2026-12-26', base: 'USD', quote: 'GBP', rate: 0.78216 },
      { date: '2026-12-24', base: 'USD', quote: 'INR', rate: 92.78 }]);
    expect(fx).toEqual({ rates: { EUR: 0.93534, GBP: 0.78216, INR: 92.78 }, date: '2026-12-24' });
    // real seat amounts at those live rates, integer minor units
    expect(convertMinor(1500, 'USD', 'INR', fx!.rates)).toBe(139170);   // $15.00 Slack seat
    expect(convertMinor(650, 'EUR', 'INR', fx!.rates)).toBe(64476);     // €6.50 Teams seat
    expect(convertMinor(1199, 'GBP', 'INR', fx!.rates)).toBe(142226);   // £11.99 Zoom seat
    expect(convertMinor(65000, 'INR', 'USD', fx!.rates)).toBe(701);      // ₹650 Notion seat
  });
  it('v2/v1 junk rejected', () => {
    expect(parseFxV2([{ date: '2026-12-26', base: 'USD', quote: 'INR', rate: 92.78 }])).toBeNull();
    expect(parseFxV2('nope')).toBeNull();
    expect(parseFxV1({ base: 'USD', date: '2026-12-24', rates: { EUR: 0.93502, GBP: 0.78278, INR: 92.89 } })?.date).toBe('2026-12-24');
    expect(parseFxV1({ base: 'EUR', date: '2026-12-24', rates: { EUR: 1, GBP: 1, INR: 1 } })).toBeNull();
    expect(parseFxV1({ base: 'USD', date: '2026-02-31', rates: { EUR: 1, GBP: 1, INR: 1 } })).toBeNull();
  });
});

import { detectPreset, importPresetAssigns, parseLeavers, matchLeavers, buildRenewalIcs,
  totalsByCurrency, convertedTotals, serializeBackup, parseBackup, purgeSamples, hasSamples } from './lib';
describe('v0.3 advance: vendor presets', () => {
  it('Google Workspace export: names, last sign-in, Never/suspended = unknown not ghost', () => {
    const csv = 'First Name [Required],Last Name [Required],Email Address [Required],Status,Last Sign In,Org Unit Path\n' +
      'Asha,Sharma,asha@co.com,Active,"Dec 20, 2026",/Staff\n' +
      'Old,Timer,old@co.com,Active,"Jun 1, 2026",/Staff\n' +
      'New,Joiner,new@co.com,Active,Never,/Staff\n' +
      'Sus,Pended,sus@co.com,Suspended,"Dec 24, 2026",/Staff';
    expect(detectPreset(csv.split('\n')[0].split(','))).toBe('google');
    const r = importPresetAssigns(csv, []);
    expect(r.preset).toBe('google'); expect(r.items.length).toBe(4);
    expect(r.items[0]).toMatchObject({ tool: 'Google Workspace', person: 'Asha Sharma', lastActive: '2026-12-20', status: 'active' });
    expect(r.items[2].lastActive).toBe(''); expect(r.items[3].status).toBe('unknown');
    const gw = { ...sub, tool: 'Google Workspace', seatsBought: 4 };
    const rec = reconcile(gw, r.items, 60, '2026-12-25');
    expect(rec.activeUsers).toBe(2); expect(rec.ghost.length).toBe(1); expect(rec.unknown.length).toBe(1);
    expect(importPresetAssigns(csv, r.items).items.length).toBe(0); // re-import dedupes
    expect(importAssigns(csv, []).items.length).toBe(4); // auto-detected via generic import too
  });
  it('Microsoft 365 license export: one seat per assigned product, blocked = unknown', () => {
    const csv = 'User Principal Name,Display Name,Last Activity Date,Assigned Products,Block credential\n' +
      'asha@co.com,Asha Sharma,2026-12-20,Microsoft 365 E3; Visio Plan 2,FALSE\n' +
      'gone@co.com,Gone Person,,Microsoft 365 E3,TRUE';
    const r = importPresetAssigns(csv, []);
    expect(r.preset).toBe('m365'); expect(r.items.length).toBe(3);
    expect(r.items.map(a => a.tool).sort()).toEqual(['Microsoft 365 E3', 'Microsoft 365 E3', 'Visio Plan 2']);
    expect(r.items.find(a => a.person === 'Gone Person')!.status).toBe('unknown');
    expect(r.items.find(a => a.person === 'Gone Person')!.lastActive).toBe('');
    expect(r.warnings.join(' ')).toMatch(/no price/);
  });
  it('Okta app assignment + user export shapes', () => {
    const csv = 'Application,User,Email,Status,Last Login\nSlack,asha@co.com,asha@co.com,ACTIVE,2026-12-24T10:00:00Z\n' +
      'Slack,old@co.com,old@co.com,DEPROVISIONED,2026-01-01T10:00:00Z';
    const r = importPresetAssigns(csv, []);
    expect(r.preset).toBe('okta'); expect(r.items.length).toBe(2);
    expect(r.items[0]).toMatchObject({ tool: 'Slack', status: 'active', lastActive: '2026-12-24' });
    expect(r.items[1].status).toBe('unknown'); // deprovisioned != proven leaver
    const users = 'login,email,firstName,lastName,status,lastLogin\nasha@co.com,asha@co.com,Asha,Sharma,ACTIVE,2026-12-24';
    const r2 = importPresetAssigns(users, [], 'Okta');
    expect(r2.preset).toBe('okta'); expect(r2.items[0].person).toBe('Asha Sharma');
    expect(detectPreset(['Tool', 'User', 'Email'])).toBeNull(); // generic CSV not claimed as preset
  });
});
describe('v0.3 advance: HR leaver cross-match', () => {
  const assigns: Assign[] = [
    { id: '1', tool: 'Slack', person: 'Asha Sharma', email: 'asha@co.com', lastActive: '2026-12-24', status: 'active', role: '' },
    { id: '2', tool: 'Slack', person: 'Rohan Patel', email: 'rohan@co.com', lastActive: '2026-12-24', status: 'active', role: '' },
    { id: '3', tool: 'Figma', person: 'Asha Sharma', email: 'asha@co.com', lastActive: '2026-12-24', status: 'active', role: '' },
    { id: '4', tool: 'Slack', person: 'Re Claimed', email: 're@co.com', lastActive: '', status: 'left', role: '', reclaimed: '2026-12-01' }];
  const subs: Sub[] = [sub, { ...sub, id: '2', tool: 'Figma', pricePerSeatMinor: 18000, cycle: 'annual' }];
  it('paste + CSV parse, dedupe, flag with money; active employee never flagged', () => {
    const paste = parseLeavers('asha@co.com, 2026-12-01\nasha@co.com\n\nre@co.com 2026-11-01\nfuture@co.com, 2027-06-01');
    expect(paste.items.length).toBe(3); expect(paste.dupes).toBe(1);
    const m = matchLeavers(assigns, paste.items, subs, '2026-12-25');
    expect(m.length).toBe(2); // Asha on Slack + Figma; reclaimed seat and active Rohan excluded
    expect(m.map(x => x.tool).sort()).toEqual(['Figma', 'Slack']);
    expect(m.find(x => x.tool === 'Slack')!.monthlyMinor).toBe(1500);
    expect(m.find(x => x.tool === 'Figma')!.monthlyMinor).toBe(1500); // annual normalized
    expect(m.some(x => x.assign.person === 'Rohan Patel')).toBe(false); // inverse
    const csv = parseLeavers('Email,Name,Last Day\nrohan@co.com,Rohan Patel,31/02/2027');
    expect(csv.items[0].leaveDate).toBe(''); // impossible date = unknown, warned
    expect(csv.warnings.join(' ')).toMatch(/not understood/);
    const up = matchLeavers(assigns, parseLeavers('rohan@co.com, 2027-06-01').items, subs, '2026-12-25');
    expect(up[0].upcoming).toBe(true);
  });
});
describe('v0.3 advance: FX totals, sample purge, ICS, backup', () => {
  it('no converted total without real rates; per-currency always; sample excluded', () => {
    const recons = [reconcile(sub, [], 60, '2026-12-25'),
      reconcile({ ...sub, id: '2', tool: 'Notion', currency: 'INR', pricePerSeatMinor: 65000, seatsBought: 10 }, [], 60, '2026-12-25')];
    expect(convertedTotals(recons, 'INR', {})).toBeNull(); // FX unknown, no fake/partial total
    expect(totalsByCurrency(recons)).toEqual([
      { currency: 'INR', spendMinor: 650000, wasteMinor: 650000 },
      { currency: 'USD', spendMinor: 75000, wasteMinor: 75000 }]);
    expect(convertedTotals(recons, 'INR', { INR: 90 })!.spendMinor).toBe(650000 + 75000 * 90);
    expect(convertedTotals([recons[1]], 'INR', {})!.spendMinor).toBe(650000); // home-only needs no FX
    const sm = makeSamples('2026-12-25');
    expect(hasSamples(sm.subs, sm.assigns)).toBe(true);
    expect(purgeSamples(sm.subs)).toEqual([]); expect(purgeSamples(sm.assigns)).toEqual([]);
  });
  it('ICS: escaping, DTSTAMP, notice alarm, sample label, unknown renewal skipped', () => {
    const evil = { ...sub, tool: 'Slack; Pro, Inc\\x', renewalDate: '2027-01-15', noticeDays: 30 };
    const sample = { ...sub, id: '9', tool: 'Zoom', renewalDate: '2027-02-01', sample: true };
    const noDate = { ...sub, id: '10', tool: 'Ghost', renewalDate: '' };
    const ics = buildRenewalIcs([evil, sample, noDate].map(x => reconcile(x, [], 60, '2026-12-25')),
      new Date('2026-12-25T10:20:30Z'));
    expect(ics).toContain('DTSTAMP:20261225T102030Z');
    expect(ics).toContain('SUMMARY:Slack\\; Pro\\, Inc\\\\x renewal');
    expect(ics).toContain('TRIGGER:-P30D');
    expect(ics).toContain('[SAMPLE] Zoom renewal');
    expect(ics).not.toContain('Ghost renewal');
    expect(ics.split('\r\n').every(l => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(ics.endsWith('\r\n')).toBe(true);
  });
  it('backup round-trip preserves everything; hostile backup sanitized', () => {
    const state = { subs: [sub], assigns: [mk('Asha', '2026-12-24')], savings: [],
      leavers: [{ id: 'l1', person: 'Asha', email: 'asha@co.com', leaveDate: '2026-12-01' }],
      threshold: 90, home: 'EUR' as const,
      fx: { rates: { INR: 90, EUR: 0.93 }, date: '2026-12-24', fetched: '2026-12-25', source: 'Frankfurter v2', checkedAt: '2026-12-25T10:00:00Z' },
      manualRate: '', manualCurrency: '' as const };
    const back = parseBackup(serializeBackup(state))!;
    expect(back.subs).toEqual(state.subs); expect(back.leavers).toEqual(state.leavers);
    expect(back.fx).toEqual(state.fx); expect(back.threshold).toBe(90); expect(back.home).toBe('EUR');
    expect(parseBackup('{"subs":[],"assigns":[],"savings":[],"__proto__":{"x":1},"evil":"=cmd"}')!.subs).toEqual([]);
    expect(parseBackup('not json')).toBeNull();
    expect(parseBackup('{"subs":[{"tool":"X","seatsBought":-5,"currency":"JPY","renewalDate":"2027-02-31"}],"assigns":[],"savings":[]}')!.subs[0])
      .toMatchObject({ seatsBought: 0, currency: 'USD', renewalDate: '' });
    // old backup without leavers still restores
    expect(parseBackup('{"subs":[],"assigns":[],"savings":[]}')!.leavers).toEqual([]);
  });
});
