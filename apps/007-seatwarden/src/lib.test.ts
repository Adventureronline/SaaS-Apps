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
  it('ghost + leaver counted, active not', () => {
    const r = reconcile(sub, [mk('a', '2026-12-24'), mk('b', '2026-01-01'), mk('c', '2026-12-24', 'left'), mk('d', '')], 60, '2026-12-25');
    expect(r.activeUsers).toBe(1); expect(r.ghost.length).toBe(2); expect(r.leavers.length).toBe(1); expect(r.unused).toBe(46);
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
  it('ghost: threshold boundary, future/invalid/no date', () => {
    const r = reconcile(sub, [mk('edge', '2026-10-26'), mk('over', '2026-10-25'), mk('future', '2027-06-01'), mk('bad', '2026-02-31'), mk('none', '')], 60, '2026-12-25');
    expect(r.activeUsers).toBe(1); // exactly 60d idle is not ghost
    expect(r.ghost.map(a => a.person).sort()).toEqual(['bad', 'future', 'none', 'over']);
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
      expect(slack.activeUsers).toBe(34); expect(slack.ghost.length).toBe(6);
      expect(slack.leavers.length).toBe(4); expect(slack.unused).toBe(6);
      expect(slack.monthlyWasteMinor).toBe(16 * 1500);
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
