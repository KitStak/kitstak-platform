/** The pure parts of "Export everything" (T-26): cells, reference headers, the ZIP name and README.txt. */
import { describe, expect, it } from 'vitest';
import { toCsv } from './csv/write';
import { buildReadme, everythingFileName, exportCell, labelHeader } from './export-everything';

const line = (cells: readonly unknown[], numeric = false): string =>
  toCsv(['a'], [cells.map((cell) => exportCell(cell, numeric))], { bom: false, lineEnd: 'lf' }).split(
    '\n',
  )[1]!;

describe('exportCell', () => {
  it('writes empty, dates, numbers and yes or no plainly', () => {
    expect(line([null, undefined])).toBe(',');
    expect(line([new Date(Date.UTC(2026, 11, 2, 14, 30))])).toBe('2026-12-02T14:30:00.000Z');
    expect(line([new Date(Number.NaN)])).toBe('');
    expect(line([-45, 12, true, false])).toBe('-45,12,yes,no');
  });

  it('guards every text that a spreadsheet could run as a formula', () => {
    expect(line(['=1+1'])).toBe("'=1+1");
    expect(line(['+15550101'])).toBe("'+15550101");
    expect(line(['-2+3'])).toBe("'-2+3");
    expect(line(['@SUM(A1)'])).toBe("'@SUM(A1)");
    expect(line([`${String.fromCharCode(9)}x`])).toBe(`'${String.fromCharCode(9)}x`);
    expect(line(['-87.650000'])).toBe("'-87.650000");
    expect(line([['=HYPERLINK("x")', 'late']])).toBe(`"'=HYPERLINK(""x""); late"`);
  });

  it('keeps a negative amount of a numeric column a number, and still guards other text there', () => {
    expect(line(['-87.650000', '12.5'], true)).toBe('-87.650000,12.5');
    expect(line(['-1+cmd'], true)).toBe("'-1+cmd");
  });

  it('writes lists joined and structured values as JSON', () => {
    expect(line([[1, 2, 3]])).toBe('1; 2; 3');
    expect(line([[]])).toBe('');
    expect(line([{ city: 'Austin' }])).toBe('"{""city"":""Austin""}"');
    expect(line([[{ date: '2026-12-02', minutes: 480 }]])).toBe(
      '"[{""date"":""2026-12-02"",""minutes"":480}]"',
    );
  });
});

describe('labelHeader', () => {
  it('names the readable column beside an id', () => {
    expect(labelHeader('person_id', 'number')).toBe('person_number');
    expect(labelHeader('home_site_id', 'code')).toBe('home_site_code');
    expect(labelHeader('approved_by', 'name')).toBe('approved_by_name');
  });
});

describe('everythingFileName', () => {
  it('is safe in a header whatever the slug holds', () => {
    expect(everythingFileName('Acme Kitting', '2026-12-02')).toBe('crew-acme-kitting-2026-12-02.zip');
    expect(everythingFileName('"; rm', '2026-12-02')).toBe('crew-rm-2026-12-02.zip');
    expect(everythingFileName('', '2026-12-02')).toBe('crew-workspace-2026-12-02.zip');
  });
});

describe('buildReadme', () => {
  const text = buildReadme({
    orgName: 'Acme Kitting',
    madeAt: new Date(Date.UTC(2026, 11, 2, 14, 30)),
    files: [
      { name: 'people.csv', about: 'Everyone who works here.', rows: 2 },
      { name: 'sites.csv', about: 'Your sites.', rows: 1 },
    ],
    leftOut: ['Pay files are for payroll, so they are left out.'],
  });

  it('lists every file with its row count and what was left out for this reader', () => {
    expect(text).toContain('Workspace: Acme Kitting');
    expect(text).toContain('  people.csv  2 rows. Everyone who works here.');
    expect(text).toContain('  sites.csv   1 row. Your sites.');
    expect(text).toContain('  Pay files are for payroll, so they are left out.');
    expect(text.endsWith('\r\n')).toBe(true);
  });

  it('follows the copy rules', () => {
    expect(text).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('says the export is complete when every file is', () => {
    expect(text).toContain('This export is complete: every file holds all of its rows.');
    expect(text).not.toContain('NOT COMPLETE');
  });

  it('says plainly when the export is not complete, and which files are cut short or not exported', () => {
    const cut = buildReadme({
      orgName: 'Acme Kitting',
      madeAt: new Date(Date.UTC(2026, 11, 2, 14, 30)),
      files: [
        { name: 'people.csv', about: 'Everyone who works here.', rows: 2, state: 'complete' },
        { name: 'punches.csv', about: 'Every punch.', rows: 3000, state: 'cut' },
        { name: 'sites.csv', about: 'Your sites.', rows: 0, state: 'skipped' },
      ],
      leftOut: [],
    });
    expect(cut).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(cut).not.toContain('This export is complete');
    expect(cut).toContain('  people.csv   2 rows. Everyone who works here.');
    expect(cut).toContain('  punches.csv  CUT SHORT after 3000 rows. Every punch.');
    expect(cut).toContain('  sites.csv    NOT EXPORTED. Your sites.');
    expect(cut).not.toMatch(/[\u2013\u2014]|--/);
  });
});
