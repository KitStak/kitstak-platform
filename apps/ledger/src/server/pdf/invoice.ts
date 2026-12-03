/**
 * The invoice and credit note PDF (docs/ledger/SPEC.md 4.5.8), made on demand with `pdf-lib` from
 * stored rows: the shop's logo, name and address lead; then the customer, number, dates, terms and
 * PO; the lines; tax by rate as the sum of its lines; total, paid so far and the balance; payment
 * instructions; and a small "Sent with KitStak Ledger" line when the shop keeps it on. Same rows,
 * same PDF, every time (no clock, no random id in the file: the creation date is the issue date).
 */
import 'server-only';
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { formatIsoDate } from '@/lib/dates';
import { priceText, quantityText, ratePercent } from '@/lib/calc/invoice-math';
import { formatCents, toCents } from '@/lib/money';
import type { InvoiceDocument } from '@/server/domain/invoice-document';

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 48;
const INK = rgb(0.04, 0.09, 0.16);
const MUTED = rgb(0.36, 0.4, 0.46);
const RULE = rgb(0.85, 0.84, 0.8);
const STAMP = rgb(0.78, 0.06, 0.18);

/** Standard PDF fonts speak WinAnsi: keep Latin 1 and swap the rest for a plain look alike. */
export function pdfText(value: string | null | undefined): string {
  const swapped = (value ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, ' ')
    .replace(/\u2026/g, '...')
    .replace(/[\r\t]/g, ' ');
  let out = '';
  for (const char of swapped) {
    const code = char.codePointAt(0) ?? 0;
    out += (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || char === '\n' ? char : '?';
  }
  return out;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of pdfText(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      // A single word longer than the column is cut.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    out.push(line);
  }
  return out;
}

function addressLines(
  address: { line1?: string; city?: string; region?: string; postalCode?: string; country?: string } | null,
): string[] {
  if (!address) return [];
  const place = [address.city, [address.region, address.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
  return [address.line1, place, address.country].filter((part): part is string =>
    Boolean(part && part.trim()),
  );
}

interface Ctx {
  readonly pdf: PDFDocument;
  readonly regular: PDFFont;
  readonly bold: PDFFont;
  page: PDFPage;
  y: number;
}

function text(
  c: Ctx,
  value: string,
  x: number,
  y: number,
  options: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; align?: 'left' | 'right' } = {},
): void {
  const size = options.size ?? 9;
  const font = options.bold ? c.bold : c.regular;
  // One line: a line break typed in another app would make the PDF library refuse the text.
  const clean = pdfText(value).replace(/\s*\n\s*/g, ' ');
  const width = font.widthOfTextAtSize(clean, size);
  c.page.drawText(clean, {
    x: options.align === 'right' ? x - width : x,
    y,
    size,
    font,
    color: options.color ?? INK,
  });
}

const COL = {
  desc: MARGIN,
  descWidth: 262,
  qty: 380,
  price: 450,
  tax: 500,
  amount: PAGE_W - MARGIN,
} as const;

function tableHeader(c: Ctx): void {
  c.page.drawRectangle({
    x: MARGIN,
    y: c.y - 6,
    width: PAGE_W - 2 * MARGIN,
    height: 18,
    color: rgb(0.96, 0.95, 0.92),
  });
  text(c, 'Description', COL.desc + 4, c.y, { bold: true, size: 8 });
  text(c, 'Quantity', COL.qty, c.y, { bold: true, size: 8, align: 'right' });
  text(c, 'Price', COL.price, c.y, { bold: true, size: 8, align: 'right' });
  text(c, 'Tax', COL.tax, c.y, { bold: true, size: 8, align: 'right' });
  text(c, 'Amount', COL.amount - 4, c.y, { bold: true, size: 8, align: 'right' });
  c.y -= 22;
}

function newPage(c: Ctx, doc: InvoiceDocument): void {
  c.page = c.pdf.addPage([PAGE_W, PAGE_H]);
  c.y = PAGE_H - MARGIN;
  text(c, `${titleOf(doc)} ${doc.number ?? 'draft'} continued`, MARGIN, c.y, { size: 9, color: MUTED });
  c.y -= 24;
  tableHeader(c);
}

function ensureRoom(c: Ctx, doc: InvoiceDocument, needed: number, header = true): void {
  if (c.y - needed >= MARGIN + 36) return;
  if (header) newPage(c, doc);
  else {
    c.page = c.pdf.addPage([PAGE_W, PAGE_H]);
    c.y = PAGE_H - MARGIN;
  }
}

async function drawLogo(c: Ctx, doc: InvoiceDocument): Promise<number> {
  const logo = doc.shop.logo;
  if (!logo) return 0;
  try {
    const image =
      logo.contentType === 'image/png' ? await c.pdf.embedPng(logo.data) : await c.pdf.embedJpg(logo.data);
    const scale = Math.min(140 / image.width, 48 / image.height, 1);
    const height = image.height * scale;
    c.page.drawImage(image, { x: MARGIN, y: c.y - height + 12, width: image.width * scale, height });
    return height + 6;
  } catch {
    // A logo that cannot be read is left out; the shop name still leads.
    return 0;
  }
}

/** "Invoice", "Credit note" or "Estimate". */
function titleOf(doc: InvoiceDocument): string {
  if (doc.estimate) return 'Estimate';
  return doc.kind === 'invoice' ? 'Invoice' : 'Credit note';
}

/** The PDF bytes for one document. */
export async function renderInvoicePdf(doc: InvoiceDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const title = titleOf(doc);
  const issued = new Date(`${doc.issueDate}T12:00:00Z`);
  pdf.setTitle(pdfText(`${title} ${doc.number ?? 'draft'} from ${doc.shop.name}`));
  pdf.setAuthor(pdfText(doc.shop.name));
  pdf.setCreator('KitStak Ledger');
  pdf.setProducer('KitStak Ledger');
  pdf.setCreationDate(issued);
  pdf.setModificationDate(issued);
  const c: Ctx = {
    pdf,
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    page: pdf.addPage([PAGE_W, PAGE_H]),
    y: PAGE_H - MARGIN,
  };

  // The shop leads.
  const logoHeight = await drawLogo(c, doc);
  let left = c.y - logoHeight;
  text(c, doc.shop.name, MARGIN, left, { size: 14, bold: true });
  left -= 14;
  for (const line of addressLines(doc.shop.address)) {
    text(c, line, MARGIN, left, { color: MUTED });
    left -= 12;
  }

  // Title and facts on the right.
  let right = c.y;
  text(c, title.toUpperCase(), PAGE_W - MARGIN, right, { size: 18, bold: true, align: 'right' });
  right -= 22;
  const facts: [string, string][] = [
    ['Number', doc.number ?? 'Draft'],
    [
      doc.estimate ? 'Estimate date' : doc.kind === 'invoice' ? 'Invoice date' : 'Date',
      formatIsoDate(doc.issueDate),
    ],
  ];
  if (doc.estimate?.expiresOn) facts.push(['Good until', formatIsoDate(doc.estimate.expiresOn)]);
  if (doc.kind === 'invoice' && !doc.estimate && doc.dueDate)
    facts.push(['Due date', formatIsoDate(doc.dueDate)]);
  if (doc.kind === 'invoice' && !doc.estimate && doc.termsName) facts.push(['Terms', doc.termsName]);
  if (doc.poNumber) facts.push(['PO number', doc.poNumber]);
  if (doc.creditForNumber) facts.push(['Credit for', doc.creditForNumber]);
  for (const [label, value] of facts) {
    text(c, label, PAGE_W - MARGIN - 150, right, { color: MUTED });
    text(c, value, PAGE_W - MARGIN, right, { align: 'right', bold: true });
    right -= 13;
  }

  // The customer.
  c.y = Math.min(left, right) - 18;
  text(c, doc.estimate ? 'Prepared for' : doc.kind === 'invoice' ? 'Bill to' : 'Credit to', MARGIN, c.y, {
    size: 8,
    bold: true,
    color: MUTED,
  });
  c.y -= 13;
  text(c, doc.customer.name, MARGIN, c.y, { size: 11, bold: true });
  c.y -= 13;
  for (const line of [doc.customer.billingContactName, ...addressLines(doc.customer.billingAddress)].filter(
    (part): part is string => Boolean(part),
  )) {
    text(c, line, MARGIN, c.y);
    c.y -= 12;
  }
  c.y -= 14;

  // Lines.
  tableHeader(c);
  for (const line of doc.lines) {
    const descLines = wrap(line.description, c.regular, 9, COL.descWidth);
    const extra = (line.serviceDate ? 1 : 0) + (line.inDispute ? 1 : 0);
    ensureRoom(c, doc, (descLines.length + extra) * 11 + 8);
    const top = c.y;
    descLines.forEach((part, index) => text(c, part, COL.desc + 4, top - index * 11));
    if (line.serviceDate)
      text(c, `Service date ${formatIsoDate(line.serviceDate)}`, COL.desc + 4, top - descLines.length * 11, {
        size: 7.5,
        color: MUTED,
      });
    if (line.inDispute)
      text(c, 'In dispute', COL.desc + 4, top - (descLines.length + (line.serviceDate ? 1 : 0)) * 11, {
        size: 7.5,
        bold: true,
        color: STAMP,
      });
    if (line.showQuantity) {
      text(c, quantityText(line.quantity), COL.qty, top, { align: 'right' });
      text(c, priceText(line.unitPrice), COL.price, top, { align: 'right' });
    }
    text(c, line.rateMillionths === null ? '' : ratePercent(line.rateMillionths), COL.tax, top, {
      align: 'right',
      color: MUTED,
    });
    text(c, formatCents(line.amountCents, doc.currency), COL.amount - 4, top, { align: 'right' });
    c.y = top - (descLines.length + extra) * 11 - 6;
    c.page.drawLine({
      start: { x: MARGIN, y: c.y + 2 },
      end: { x: PAGE_W - MARGIN, y: c.y + 2 },
      thickness: 0.5,
      color: RULE,
    });
    c.y -= 10;
  }
  if (doc.lines.length === 0) {
    text(c, 'No lines yet.', COL.desc + 4, c.y, { color: MUTED });
    c.y -= 18;
  }

  // Totals, with tax per rate as the sum of its lines.
  const paid = toCents(doc.appliedCents) + toCents(doc.creditedCents) + toCents(doc.writtenOffCents);
  const totals: { label: string; value: string; bold?: boolean }[] = doc.discount
    ? [
        { label: 'Subtotal', value: formatCents(doc.discount.itemsSubtotalCents, doc.currency) },
        { label: doc.discount.label, value: formatCents(doc.discount.amountCents, doc.currency) },
        { label: 'Subtotal after discount', value: formatCents(doc.subtotalCents, doc.currency) },
      ]
    : [{ label: 'Subtotal', value: formatCents(doc.subtotalCents, doc.currency) }];
  for (const rate of doc.taxByRate)
    totals.push({
      label: `${rate.name} on ${formatCents(rate.baseCents, doc.currency)}`,
      value: formatCents(rate.taxCents, doc.currency),
    });
  totals.push({ label: 'Total', value: formatCents(doc.totalCents, doc.currency), bold: true });
  if (doc.status !== 'draft' && doc.status !== 'void' && !doc.estimate) {
    if (doc.kind === 'invoice') {
      totals.push({ label: 'Paid so far', value: formatCents(paid, doc.currency) });
      totals.push({ label: 'Balance due', value: formatCents(doc.balanceCents, doc.currency), bold: true });
    } else {
      totals.push({ label: 'Credit used', value: formatCents(doc.appliedCents, doc.currency) });
      totals.push({ label: 'Credit left', value: formatCents(doc.balanceCents, doc.currency), bold: true });
    }
  }
  ensureRoom(c, doc, totals.length * 15 + 10, false);
  for (const row of totals) {
    text(c, row.label, PAGE_W - MARGIN - 250, c.y, { bold: row.bold, color: row.bold ? INK : MUTED });
    text(c, row.value, COL.amount - 4, c.y, { align: 'right', bold: row.bold, size: row.bold ? 10 : 9 });
    c.y -= 15;
  }
  c.y -= 10;

  // Memo and payment instructions.
  for (const [label, body] of [
    ['Note', doc.memo],
    [
      doc.kind === 'invoice' && !doc.estimate ? 'How to pay' : null,
      doc.kind === 'invoice' && !doc.estimate ? doc.shop.remitText : null,
    ],
  ] as const) {
    if (!label || !body) continue;
    const lines = wrap(body, c.regular, 9, PAGE_W - 2 * MARGIN);
    ensureRoom(c, doc, lines.length * 11 + 16, false);
    text(c, label, MARGIN, c.y, { size: 8, bold: true, color: MUTED });
    c.y -= 12;
    for (const line of lines) {
      text(c, line, MARGIN, c.y);
      c.y -= 11;
    }
    c.y -= 8;
  }

  // Stamps and the foot of every page.
  const pages = pdf.getPages();
  pages.forEach((page, index) => {
    if (doc.status === 'void' || doc.status === 'draft') {
      const word = doc.status === 'void' ? 'VOID' : 'DRAFT';
      page.drawText(word, {
        x: 150,
        y: 330,
        size: 110,
        font: c.bold,
        color: doc.status === 'void' ? STAMP : MUTED,
        opacity: 0.16,
        rotate: degrees(30),
      });
    }
    const foot = [
      doc.shop.footer ? 'Sent with KitStak Ledger' : '',
      pages.length > 1 ? `Page ${index + 1} of ${pages.length}` : '',
    ]
      .filter(Boolean)
      .join('    ');
    if (foot) page.drawText(foot, { x: MARGIN, y: 26, size: 7.5, font: c.regular, color: MUTED });
  });
  return pdf.save({ useObjectStreams: false });
}
