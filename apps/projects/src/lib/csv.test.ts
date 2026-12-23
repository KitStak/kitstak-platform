/** The CSV writer behind "Export everything": quoting, the formula guard, the byte order mark. */
import { describe, expect, it } from 'vitest';
import { csvCell, csvFile, csvLine, csvText, guardFormula, isFormulaLike } from './csv';

const TAB = String.fromCharCode(9);
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);

describe('guardFormula', () => {
  it('puts one apostrophe before a text a spreadsheet would run', () => {
    for (const text of [
      '=1+1',
      '+1 555 0100',
      '-2+3',
      '@SUM(A1)',
      `${TAB}=1`,
      `${CR}=1`,
      '=HYPERLINK("x")',
    ]) {
      expect(isFormulaLike(text)).toBe(true);
      expect(guardFormula(text)).toBe(`'${text}`);
    }
  });

  it('leaves plain text, empty text and plain numbers alone', () => {
    for (const text of ['', 'Pack kits', 'a=b', '2026-12-01', '-12.5', '-7', '42', 'x@example.com']) {
      expect(isFormulaLike(text)).toBe(false);
      expect(guardFormula(text)).toBe(text);
    }
  });

  it('guards a minus that is not a plain number', () => {
    expect(guardFormula('-1+cmd')).toBe("'-1+cmd");
    expect(guardFormula('- call the client')).toBe("'- call the client");
    expect(guardFormula('-1e5')).toBe("'-1e5");
  });
});

describe('csvText', () => {
  it('writes each kind of value as text', () => {
    expect(csvText(null)).toBe('');
    expect(csvText(undefined)).toBe('');
    expect(csvText(true)).toBe('true');
    expect(csvText(12.5)).toBe('12.5');
    expect(csvText(Number.NaN)).toBe('');
    expect(csvText(BigInt('900719925474099312'))).toBe('900719925474099312');
    expect(csvText(new Date(Date.UTC(2026, 11, 2, 14, 30)))).toBe('2026-12-02T14:30:00.000Z');
    expect(csvText(new Date(Number.NaN))).toBe('');
    expect(csvText(['a', 'b'])).toBe('["a","b"]');
    expect(csvText({ cents: BigInt(5), name: 'x' })).toBe('{"cents":"5","name":"x"}');
    expect(csvText(new Uint8Array([1, 2]))).toBe('');
  });
});

describe('csvCell', () => {
  it('quotes commas, quotes, line breaks and outer spaces', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(`one${LF}two`)).toBe(`"one${LF}two"`);
    expect(csvCell(`one${CR}${LF}two`)).toBe(`"one${CR}${LF}two"`);
    expect(csvCell(' padded ')).toBe('" padded "');
  });

  it('guards text and keeps real numbers as numbers', () => {
    expect(csvCell('=cmd|calc')).toBe("'=cmd|calc");
    expect(csvCell('=1,2')).toBe('"\'=1,2"');
    expect(csvCell(`${TAB}=1`)).toBe(`"'${TAB}=1"`);
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(BigInt(-5))).toBe('-5');
    expect(csvCell('-5.250')).toBe('-5.250');
  });

  it('writes a list or an object as JSON, which never starts with a trigger', () => {
    expect(csvCell({ note: '=1+1' })).toBe('"{""note"":""=1+1""}"');
    expect(csvCell(['=1'])).toBe('"[""=1""]"');
  });
});

describe('csvFile', () => {
  it('starts with a byte order mark and ends every line with CRLF', () => {
    const file = csvFile(['id', 'name'], [csvLine(['1', 'Ada']), csvLine(['2', '=x'])]);
    expect(file.charCodeAt(0)).toBe(0xfeff);
    expect(file.slice(1)).toBe(`id,name${CR}${LF}1,Ada${CR}${LF}2,'=x${CR}${LF}`);
  });

  it('writes the header alone for an empty file', () => {
    expect(csvFile(['id'], []).slice(1)).toBe(`id${CR}${LF}`);
  });
});
