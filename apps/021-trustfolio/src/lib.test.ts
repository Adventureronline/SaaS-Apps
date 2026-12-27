import { describe, it, expect } from 'vitest';
import { findings, readiness, exportHtml, parseStatus, itemsCsv, sampleItems, effectiveStatus } from './lib';
const now = new Date('2026-12-27T00:00:00Z');
describe('trustfolio', () => {
  it('expired excluded from export, draft excluded, html escaped', () => {
    const items = sampleItems().map(i => ({...i, title: i.title.replace('(SAMPLE)','')}));
    const html = exportHtml('<Acme & Co>', items, { GitHub: 'none — All Systems Operational' }, now);
    expect(html).toContain('&lt;Acme &amp; Co&gt;');
    expect(html).not.toContain('Old penetration test');
    expect(html).not.toContain('Email delivery');
    expect(html).toContain('SOC 2 Type II');
    expect(html).toContain('Live service status');
  });
  it('findings flag expired, no evidence, expiring', () => {
    const f = findings(sampleItems(), now);
    expect(f.some(x => x.level==='high' && /expired/.test(x.text))).toBe(true);
    expect(f.some(x => /no evidence/.test(x.text))).toBe(true);
  });
  it('readiness and effective status', () => {
    const items = sampleItems();
    expect(readiness(items, now)).toBeGreaterThan(0);
    expect(effectiveStatus({...items[0], expires:'2020-01-01'}, now)).toBe('expired');
  });
  it('parseStatus never guesses operational', () => {
    expect(parseStatus({status:{indicator:'none',description:'All Systems Operational'}}).indicator).toBe('none');
    expect(parseStatus({}).indicator).toBe('unknown');
    expect(parseStatus({status:{indicator:'banana'}}).indicator).toBe('unknown');
  });
  it('csv formula guard', () => {
    const items = sampleItems(); items[0].title = '=cmd';
    expect(itemsCsv(items)).toContain('"\'=cmd"');
  });
});
