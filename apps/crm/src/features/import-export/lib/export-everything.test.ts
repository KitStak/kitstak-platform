import { describe, expect, it } from 'vitest';
import {
  boardFileNames,
  centsText,
  csvFile,
  exportZipName,
  isoCell,
  readmeText,
  safeNamePart,
} from './export-everything';
import { zipStore } from './xlsx-writer';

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

  it('packs into a ZIP whose entries carry the file names', () => {
    const file = csvFile('members.csv', 'People', ['Name'], [['Ana']]);
    const zip = zipStore([{ name: file.name, data: file.data }]);
    expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(new TextDecoder().decode(zip.slice(30, 41))).toBe('members.csv');
  });
});
