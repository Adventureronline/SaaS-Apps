import { describe, expect, it, vi } from 'vitest';
import { enrichAll, EolResult } from './live';
import { Tracked } from './lib';

const mk = (p: Partial<Tracked>): Tracked => ({
  id: Math.random().toString(36).slice(2), name: 'Node.js', provider: '', kind: 'runtime', version: '22.11.0',
  deprecatedDate: '', sunsetDate: '', replacement: '', sourceUrl: '', owner: '', status: 'watching',
  notes: '', checklist: [], history: [], lastChecked: '', createdAt: '', updatedAt: '', ...p,
});
const result = (slug: string, cycles: EolResult['cycles']): EolResult =>
  ({ product: slug, cycles, sourceUrl: `https://endoflife.date/${slug}`, checkedAt: '2027-01-01T00:00:00Z' });

describe('enrich-all bulk live check', () => {
  it('groups by product (one fetch per slug), progress reported, samples/done skipped', async () => {
    const fetchFn = vi.fn(async (slug: string) => result(slug, [{ cycle: '22', eol: '2027-04-30' }, { cycle: '20', eol: '2026-04-30' }]));
    const progress: number[] = [];
    const items = [mk({ version: '22.11.0' }), mk({ version: '20.11.0' }),
      mk({ name: 'SampleNode', sample: true }), mk({ status: 'done' })];
    const s = await enrichAll(items, { fetchFn, delayMs: 0, onProgress: p => progress.push(p.done) });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(s).toMatchObject({ checked: 2, dated: 2, failed: 0, skipped: 2 });
    expect(s.items.filter(i => i.sunsetDate === '2027-04-30')).toHaveLength(1);
    expect(s.items.filter(i => i.lastChecked)).toHaveLength(2);
    expect(progress[progress.length - 1]).toBe(2);
  });
  it('a failed fetch is unknown for its group and never crashes the run', async () => {
    const fetchFn = vi.fn(async (slug: string) => {
      if (slug === 'python') throw new Error('HTTP 503');
      return result(slug, [{ cycle: '22', eol: '2027-04-30' }]);
    });
    const items = [mk({ name: 'Python', version: '3.11.9', sunsetDate: '' }), mk({})];
    const s = await enrichAll(items, { fetchFn, delayMs: 0 });
    expect(s).toMatchObject({ dated: 1, failed: 1 });
    const py = s.items.find(i => i.name === 'Python')!;
    expect(py.sunsetDate).toBe('');        // unknown, not safe, not invented
    expect(py.lastChecked).toBe('');       // failure does not fake a check
  });
  it('no-source and no-cycle are counted unknown, stop is honoured', async () => {
    const fetchFn = vi.fn(async (slug: string) => result(slug, [{ cycle: '3.11', eol: '2027-10-31' }]));
    const items = [mk({ name: 'lodash', version: '4.17.21' }), mk({ name: 'Python', version: '3.99.0' })];
    const s = await enrichAll(items, { fetchFn, delayMs: 0 });
    expect(s).toMatchObject({ noSource: 1, noCycle: 1, dated: 0 });
    const stopped = await enrichAll([mk({}), mk({ name: 'Python', version: '3.11.9' })],
      { fetchFn, delayMs: 0, shouldStop: () => true });
    expect(stopped.stopped).toBe(true);
    expect(stopped.checked).toBe(0);
  });
});
