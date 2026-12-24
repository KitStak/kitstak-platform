import { describe, expect, it } from 'vitest';
import {
  boardFileNames,
  centsText,
  csvFile,
  csvHead,
  csvRows,
  exportZipName,
  isoCell,
  readmeText,
  safeNamePart,
} from './export-everything';
import { exportCell, projectItems, projectSubitems } from './export-format';
import { zipStore } from './xlsx-writer';
import type { ColumnDto, ItemDto, UserSummaryDto } from '@/server/services/contracts/dto';

const text = (bytes: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);

describe('export everything: pure parts', () => {
  it('writes a CSV file as UTF-8 with a BOM, a header row and CRLF line ends', () => {
    const file = csvFile('members.csv', 'People', ['Name', 'Email'], [['Ana', 'ana@example.com']]);
    expect([...file.data.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(text(file.data)).toBe('\ufeffName,Email\r\nAna,ana@example.com\r\n');
    expect(file.rows).toBe(1);
  });

  it('neutralises cells a spreadsheet would run as a formula, as the board export does', () => {
    const file = csvFile(
      'x.csv',
      'x',
      ['Name'],
      [
        ['=HYPERLINK("http://evil")'],
        ['+cmd'],
        ['-cmd'],
        ['@SUM(A1)'],
        ['\tcmd'],
        ['\rcmd'],
        ['+1 555 0100'],
      ],
    );
    const lines = text(file.data).slice(1).split('\r\n');
    expect(lines[1]).toBe('"\'=HYPERLINK(""http://evil"")"');
    expect(lines[2]).toBe("'+cmd");
    expect(lines[3]).toBe("'-cmd");
    expect(lines[4]).toBe("'@SUM(A1)");
    expect(text(file.data)).toContain("'\tcmd");
    expect(text(file.data)).toContain("'\rcmd");
    // A plain phone number cannot call a function and is left as typed.
    expect(text(file.data)).toContain('\r\n+1 555 0100\r\n');
  });

  it('keeps an empty table to its header row', () => {
    const file = csvFile('teams.csv', 'Teams', ['Team', 'Members'], []);
    expect(text(file.data)).toBe('\ufeffTeam,Members\r\n');
    expect(file.rows).toBe(0);
  });

  it('makes board names safe as file names', () => {
    expect(safeNamePart('Deals / Q1: "big" <ones>')).toBe('Deals Q1 big ones');
    expect(safeNamePart('../../etc/passwd')).toBe('etc passwd');
    expect(safeNamePart('   ')).toBe('Board');
    expect(safeNamePart('..')).toBe('Board');
    expect(safeNamePart('x'.repeat(200))).toHaveLength(80);
  });

  it('keeps two boards of one name apart and stays inside boards/', () => {
    const first = boardFileNames(0, 'Deals');
    const second = boardFileNames(1, 'Deals');
    expect(first).toEqual({ items: 'boards/001 Deals.csv', subitems: 'boards/001 Deals (subitems).csv' });
    expect(second.items).toBe('boards/002 Deals.csv');
    expect(boardFileNames(2, '..\\..\\evil').items).toBe('boards/003 evil.csv');
  });

  it('formats dates, money and the ZIP name', () => {
    expect(isoCell(new Date('2026-03-04T05:06:07.000Z'))).toBe('2026-03-04T05:06:07.000Z');
    expect(isoCell(null)).toBe('');
    expect(isoCell('2026-01-01T00:00:00.000Z')).toBe('2026-01-01T00:00:00.000Z');
    expect(centsText(BigInt(123456))).toBe('1234.56');
    expect(centsText(BigInt(5))).toBe('0.05');
    expect(centsText(BigInt('900719925474099312'))).toBe('9007199254740993.12');
    expect(exportZipName(new Date('2026-12-23T10:00:00Z'))).toBe('kitstak-crm-export-2026-12-23.zip');
  });

  it('lists every file in the README and says what is left out, with no long dashes', () => {
    const files = [
      csvFile('boards.csv', 'Index of the boards and their files', ['File'], [['boards/001 Deals.csv']]),
      csvFile('boards/001 Deals.csv', 'Items of the board "Deals"', ['Item ID'], [['a'], ['b']]),
    ];
    const readme = readmeText({ orgName: 'Acme', exportedAt: new Date('2026-12-23T10:00:00Z'), files });
    expect(readme).toContain('Organization: Acme');
    expect(readme).toContain('boards.csv: Index of the boards and their files (1 rows)');
    expect(readme).toContain('one file per board, 1 files');
    expect(readme).toContain('Anything in the trash');
    expect(readme).toContain('Archived boards, groups and items');
    expect(readme).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('says the export is complete, or which files are cut short or not exported', () => {
    const at = new Date('2026-12-23T10:00:00Z');
    const whole = readmeText({
      orgName: 'Acme',
      exportedAt: at,
      files: [{ name: 'members.csv', about: 'People', rows: 2 }],
    });
    expect(whole).toContain('This export is complete: every file holds all of its rows.');
    expect(whole).not.toContain('NOT COMPLETE');
    const cut = readmeText({
      orgName: 'Acme',
      exportedAt: at,
      files: [
        { name: 'members.csv', about: 'People', rows: 2, state: 'complete' },
        { name: 'boards/001 Deals.csv', about: 'Items of the board "Deals"', rows: 500, state: 'cut' },
        { name: 'boards/002 Leads.csv', about: 'Items of the board "Leads"', rows: 0, state: 'skipped' },
        { name: 'updates.csv', about: 'Updates and replies on items', rows: 0, state: 'skipped' },
      ],
    });
    expect(cut).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(cut).not.toContain('This export is complete');
    expect(cut).toContain('  members.csv: People (2 rows)');
    expect(cut).toContain('  updates.csv: Updates and replies on items (NOT EXPORTED)');
    expect(cut).toContain('    boards/001 Deals.csv: CUT SHORT after 500 rows');
    expect(cut).toContain('    boards/002 Leads.csv: NOT EXPORTED');
    expect(cut).not.toMatch(/[\u2013\u2014]|--/);
  });

  it('writes a file in pieces to the same bytes as in one go', () => {
    const header = ['Name', 'Note'];
    const rows = [
      ['Ana', '=1+1'],
      ['Bo', 'two\r\nlines'],
      ['Cy', ''],
    ];
    const whole = text(csvFile('a.csv', 'A', header, rows).data);
    expect(csvHead(header) + csvRows(rows.slice(0, 1)) + csvRows(rows.slice(1))).toBe(whole);
    expect(csvHead(header) + csvRows([])).toBe(text(csvFile('a.csv', 'A', header, []).data));
  });

  it('packs into a ZIP whose entries carry the file names', () => {
    const file = csvFile('members.csv', 'People', ['Name'], [['Ana']]);
    const zip = zipStore([{ name: file.name, data: file.data }]);
    expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(new TextDecoder().decode(zip.slice(30, 41))).toBe('members.csv');
  });

  it('lists the teams assigned to a people cell, for items and subitems, when the team names are given', () => {
    const column = { key: 'owner', title: 'Owner', type: 'people', settings: {} } as unknown as ColumnDto;
    const item = (values: Record<string, unknown>) =>
      ({
        id: 'i1',
        name: 'Deal',
        groupId: 'g1',
        parentItemId: null,
        values,
        computed: {},
      }) as unknown as ItemDto;
    const users = new Map([['u1', { id: 'u1', name: 'Ana', email: 'ana@example.com' } as UserSummaryDto]]);
    const teams = new Map([['t1', 'Sales']]);
    const teamOnly = item({ owner: { ids: [], teamIds: ['t1'] } });
    const mixed = item({ owner: { ids: ['u1'], teamIds: ['t1', 'unknown-team'] } });

    expect(exportCell(column, teamOnly, { users, teams })).toBe('Sales');
    expect(exportCell(column, mixed, { users, teams })).toBe('Ana, Sales');
    expect(
      projectItems({ columns: [column], items: [teamOnly], groups: [], ctx: { users, teams } }).rows,
    ).toEqual([['Deal', '', 'Sales', '']]);
    expect(projectSubitems([column], [teamOnly], new Map(), { users, teams }).rows).toEqual([
      ['', 'Deal', 'Sales'],
    ]);
    // Without the team names (the single board export) the cell reads as it did before.
    expect(exportCell(column, teamOnly, { users })).toBe('');
    expect(exportCell(column, mixed, { users })).toBe('Ana');
  });
});
