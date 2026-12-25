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
