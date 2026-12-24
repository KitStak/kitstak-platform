import { describe, expect, it } from 'vitest';
import { everythingReadme, type ReadmeFile } from './export-readme';

const text = (files: readonly ReadmeFile[], dates: { from?: string; to?: string } = {}) =>
  everythingReadme({ workspace: 'acme', madeAt: new Date('2026-12-23T10:00:00Z'), files, ...dates });

describe('README.txt of the Pulse export (F-207)', () => {
  it('says that a whole export is complete', () => {
    const readme = text([{ name: 'clients.csv', rows: 3, state: 'complete' }]);
    expect(readme).toContain('This export is complete.');
    expect(readme).toContain('clients.csv: 3 rows');
    expect(readme).not.toContain('NOT');
  });

  it('names every file that is cut, skipped or failed, each with its own reason', () => {
    const readme = text([
      { name: 'clients.csv', rows: 3, state: 'complete' },
      { name: 'production.csv', rows: 200_000, state: 'cut' },
      { name: 'costs.csv', rows: 0, state: 'failed' },
      { name: 'goals.csv', rows: 0, state: 'skipped' },
    ]);
    expect(readme).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(readme).toContain('production.csv: 200000 rows (cut at 200,000 rows)');
    expect(readme).toContain('costs.csv: NOT EXPORTED because of an error');
    expect(readme).toMatch(/^goals\.csv: NOT EXPORTED$/m);
    expect(readme).toContain('Every other file is complete.');
    expect(readme).not.toContain('This export is complete');
    expect(readme).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('gives only the reason that applies', () => {
    const readme = text([{ name: 'costs.csv', rows: 0, state: 'failed' }]);
    expect(readme).not.toContain('3.5 GB');
    expect(readme).not.toContain('200,000');
  });

  it('says when there was nothing to export, and which dates were asked', () => {
    expect(text([])).toContain('There were no rows to export.');
    expect(text([], { from: '2026-01-01' })).toContain('Dates: 2026-01-01 to today');
  });
});
