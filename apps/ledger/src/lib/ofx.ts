/**
 * OFX and QFX bank statements (docs/ledger/SPEC.md 4.9): the SGML form of OFX 1.x (leaf tags with no
 * closing tag) and the XML form of OFX 2.x read the same way. Pure, so the server and the tests
 * agree. Amounts become whole cents (money in positive), dates `YYYY-MM-DD`.
 */
import { parseMoney, type Cents } from '@/lib/money';
import { isIsoDate } from '@/lib/dates';

export interface OfxLine {
  /** Position in the file, from 1, for problem messages. */
  readonly row: number;
  readonly postedOn: string;
  readonly amountCents: Cents;
  readonly description: string;
  readonly checkNumber: string | null;
  readonly fitid: string | null;
  readonly type: string | null;
}

export interface OfxProblem {
  readonly row: number;
  readonly message: string;
}

export interface OfxStatement {
  readonly lines: readonly OfxLine[];
  readonly problems: readonly OfxProblem[];
  /** The statement's ending balance (`LEDGERBAL`), when the file has one. */
  readonly endBalanceCents: Cents | null;
  readonly endDate: string | null;
  readonly currency: string | null;
  /** The last 4 digits of the account number in the file, when it has one. */
  readonly accountLast4: string | null;
  readonly kind: 'bank' | 'card' | null;
}

/** True when the text looks like OFX or QFX (SGML header or the XML processing instruction). */
export function looksLikeOfx(text: string): boolean {
  const head = text.slice(0, 2000).toUpperCase();
  return head.includes('OFXHEADER') || head.includes('<OFX>') || head.includes('<?OFX');
}

const decode = (value: string): string =>
  value
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .trim();

/** The value of the first leaf tag `<NAME>value` in a block (SGML or XML). */
export function ofxValue(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
  if (!match) return null;
  const value = decode(match[1] ?? '');
  return value === '' ? null : value;
}

/** `20261114`, `20261114120000`, `20261114120000.000[-5:EST]` to `2026-11-14`. Null when it is not a date. */
export function ofxDate(value: string | null): string | null {
  if (!value) return null;
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(value.trim());
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  return isIsoDate(iso) ? iso : null;
}

/** `-45.00`, `+1200`, `1,200.50` and the comma decimal some banks send (`-45,00`). */
export function ofxAmount(value: string | null): Cents | null {
  if (!value) return null;
  let raw = value.trim().replace(/^\+/, '');
  if (/^-?\d+,\d{1,2}$/.test(raw)) raw = raw.replace(',', '.');
  return parseMoney(raw);
}

/** Reads every transaction of an OFX or QFX file. Bad transactions are listed, never guessed. */
export function parseOfx(text: string): OfxStatement {
  const lines: OfxLine[] = [];
  const problems: OfxProblem[] = [];
  const blocks = text.split(/<STMTTRN>/i).slice(1);
  blocks.forEach((rawBlock, index) => {
    const block = rawBlock.split(/<\/STMTTRN>/i)[0] ?? rawBlock;
    const row = index + 1;
    const postedOn = ofxDate(ofxValue(block, 'DTPOSTED'));
    const amountCents = ofxAmount(ofxValue(block, 'TRNAMT'));
    if (!postedOn) {
      problems.push({ row, message: `Transaction ${row} has no date Ledger can read.` });
      return;
    }
    if (amountCents === null) {
      problems.push({ row, message: `Transaction ${row} has no amount Ledger can read.` });
      return;
    }
    if (amountCents === BigInt(0)) {
      problems.push({ row, message: `Transaction ${row} is for $0.00, so it is left out.` });
      return;
    }
    const name = ofxValue(block, 'NAME');
    const memo = ofxValue(block, 'MEMO');
    const description = [name, memo && memo !== name ? memo : null]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 500);
    lines.push({
      row,
      postedOn,
      amountCents,
      description: description || ofxValue(block, 'TRNTYPE') || 'Bank line',
      checkNumber: ofxValue(block, 'CHECKNUM'),
      fitid: ofxValue(block, 'FITID'),
      type: ofxValue(block, 'TRNTYPE'),
    });
  });
  const ledgerBal =
    /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|<\/CCSTMTRS>|$)/i.exec(text)?.[1] ?? '';
  const acct = ofxValue(text, 'ACCTID');
  const digits = acct?.replace(/\D/g, '') ?? '';
  const upper = text.toUpperCase();
  return {
    lines,
    problems,
    endBalanceCents: ofxAmount(ofxValue(ledgerBal, 'BALAMT')),
    endDate: ofxDate(ofxValue(ledgerBal, 'DTASOF')),
    currency: ofxValue(text, 'CURDEF')?.toUpperCase() ?? null,
    accountLast4: digits.length >= 4 ? digits.slice(-4) : null,
    kind:
      upper.includes('<CCSTMTRS>') || upper.includes('<CREDITCARDMSGSRSV1>')
        ? 'card'
        : upper.includes('<STMTRS>')
          ? 'bank'
          : null,
  };
}

/** Writes a small OFX 1.x statement (the seed's card statement and the tests). */
export function writeOfx(input: {
  readonly kind: 'bank' | 'card';
  readonly accountId: string;
  readonly currency: string;
  readonly start: string;
  readonly end: string;
  readonly endBalanceCents: Cents;
  readonly lines: readonly {
    readonly postedOn: string;
    readonly amountCents: Cents;
    readonly name: string;
    readonly fitid: string;
    readonly checkNumber?: string | null;
  }[];
}): string {
  const day = (iso: string) => iso.replaceAll('-', '');
  const money = (cents: Cents) => {
    const negative = cents < BigInt(0);
    const abs = negative ? -cents : cents;
    return `${negative ? '-' : ''}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
  };
  const clean = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const tx = input.lines
    .map((line) =>
      [
        '<STMTTRN>',
        `<TRNTYPE>${line.amountCents < BigInt(0) ? 'DEBIT' : 'CREDIT'}`,
        `<DTPOSTED>${day(line.postedOn)}120000`,
        `<TRNAMT>${money(line.amountCents)}`,
        `<FITID>${clean(line.fitid)}`,
        line.checkNumber ? `<CHECKNUM>${clean(line.checkNumber)}` : null,
        `<NAME>${clean(line.name.slice(0, 32))}`,
        '</STMTTRN>',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');
  const rs = input.kind === 'card' ? 'CCSTMTRS' : 'STMTRS';
  const msgs = input.kind === 'card' ? 'CREDITCARDMSGSRSV1' : 'BANKMSGSRSV1';
  const trnrs = input.kind === 'card' ? 'CCSTMTTRNRS' : 'STMTTRNRS';
  const acct =
    input.kind === 'card'
      ? `<CCACCTFROM>\n<ACCTID>${input.accountId}\n</CCACCTFROM>`
      : `<BANKACCTFROM>\n<BANKID>111000025\n<ACCTID>${input.accountId}\n<ACCTTYPE>CHECKING\n</BANKACCTFROM>`;
  return [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'ENCODING:USASCII',
    'CHARSET:1252',
    'COMPRESSION:NONE',
    'OLDFILEUID:NONE',
    'NEWFILEUID:NONE',
    '',
    '<OFX>',
    `<${msgs}>`,
    `<${trnrs}>`,
    '<TRNUID>1',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    `<${rs}>`,
    `<CURDEF>${input.currency}`,
    acct,
    '<BANKTRANLIST>',
    `<DTSTART>${day(input.start)}`,
    `<DTEND>${day(input.end)}`,
    tx,
    '</BANKTRANLIST>',
    '<LEDGERBAL>',
    `<BALAMT>${money(input.endBalanceCents)}`,
    `<DTASOF>${day(input.end)}`,
    '</LEDGERBAL>',
    `</${rs}>`,
    `</${trnrs}>`,
    `</${msgs}>`,
    '</OFX>',
    '',
  ].join('\n');
}
