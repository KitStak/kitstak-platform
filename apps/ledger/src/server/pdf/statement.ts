/**
 * The customer statement PDF (docs/ledger/SPEC.md 4.13): the shop leads, then the customer, the
 * statement date, every open invoice with what is left and days past due (lines in dispute marked),
 * credits, the aging summary and the total due, then how to pay. Same rows, same PDF.
 */
import 'server-only';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { AGING_BUCKETS, AGING_BUCKET_LABELS } from '@/lib/calc/aging';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import type { StatementDocument } from '@/server/domain/statements';
import { pdfText } from './invoice';

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 48;
const INK = rgb(0.04, 0.09, 0.16);
const MUTED = rgb(0.36, 0.4, 0.46);
const RULE = rgb(0.85, 0.84, 0.8);
const WARN = rgb(0.72, 0.36, 0.02);
const BAND = rgb(0.96, 0.95, 0.92);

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

function addressLines(address: StatementDocument['shop']['address']): string[] {
  if (!address) return [];
  const place = [address.city, [address.region, address.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
  return [address.line1, place, address.country].filter((part): part is string =>
    Boolean(part && part.trim()),
  );
}

const COL = { number: MARGIN + 4, date: 170, due: 250, days: 360, balance: PAGE_W - MARGIN - 4 } as const;

function header(c: Ctx): void {
  c.page.drawRectangle({ x: MARGIN, y: c.y - 6, width: PAGE_W - 2 * MARGIN, height: 18, color: BAND });
  text(c, 'Invoice', COL.number, c.y, { bold: true, size: 8 });
  text(c, 'Date', COL.date, c.y, { bold: true, size: 8 });
  text(c, 'Due', COL.due, c.y, { bold: true, size: 8 });
  text(c, 'Days past due', COL.days, c.y, { bold: true, size: 8 });
  text(c, 'Open', COL.balance, c.y, { bold: true, size: 8, align: 'right' });
  c.y -= 20;
}

function room(c: Ctx, needed: number, withHeader: boolean): void {
  if (c.y - needed >= MARGIN + 36) return;
  c.page = c.pdf.addPage([PAGE_W, PAGE_H]);
  c.y = PAGE_H - MARGIN;
  if (withHeader) header(c);
}

export async function renderStatementPdf(doc: StatementDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const day = new Date(`${doc.asOf}T12:00:00Z`);
  pdf.setTitle(pdfText(`Statement for ${doc.customer.name} from ${doc.shop.name}`));
  pdf.setAuthor(pdfText(doc.shop.name));
  pdf.setCreator('KitStak Ledger');
  pdf.setProducer('KitStak Ledger');
  pdf.setCreationDate(day);
  pdf.setModificationDate(day);
  const c: Ctx = {
    pdf,
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    page: pdf.addPage([PAGE_W, PAGE_H]),
    y: PAGE_H - MARGIN,
  };
  const money = (cents: string) => formatCents(cents, doc.currency);

  let left = c.y;
  text(c, doc.shop.name, MARGIN, left, { size: 14, bold: true });
  left -= 14;
  for (const line of addressLines(doc.shop.address)) {
    text(c, line, MARGIN, left, { color: MUTED });
    left -= 12;
  }
  let right = c.y;
  text(c, 'STATEMENT', PAGE_W - MARGIN, right, { size: 18, bold: true, align: 'right' });
  right -= 22;
  for (const [label, value] of [
    ['As of', formatIsoDate(doc.asOf)],
    ['Customer', doc.customer.code],
    ['Open', money(doc.totalCents)],
  ] as const) {
    text(c, label, PAGE_W - MARGIN - 150, right, { color: MUTED });
    text(c, value, PAGE_W - MARGIN, right, { align: 'right', bold: true });
    right -= 13;
  }

  c.y = Math.min(left, right) - 18;
  text(c, 'Statement for', MARGIN, c.y, { size: 8, bold: true, color: MUTED });
  c.y -= 13;
  text(c, doc.customer.name, MARGIN, c.y, { size: 11, bold: true });
  c.y -= 13;
  for (const line of [doc.customer.contactName, ...addressLines(doc.customer.address)].filter(
    (part): part is string => Boolean(part),
  )) {
    text(c, line, MARGIN, c.y);
    c.y -= 12;
  }
  c.y -= 14;

  header(c);
  for (const invoice of doc.invoices) {
    const disputed = BigInt(invoice.disputedCents) > BigInt(0);
    room(c, disputed ? 26 : 16, true);
    text(c, invoice.number, COL.number, c.y);
    text(c, formatIsoDate(invoice.issueDate), COL.date, c.y);
    text(c, formatIsoDate(invoice.dueDate ?? invoice.issueDate), COL.due, c.y);
    text(c, invoice.daysPastDue > 0 ? String(invoice.daysPastDue) : 'Not yet due', COL.days, c.y, {
      color: invoice.daysPastDue > 0 ? WARN : MUTED,
      bold: invoice.daysPastDue > 30,
    });
    text(c, money(invoice.balanceCents), COL.balance, c.y, { align: 'right' });
    if (disputed) {
      c.y -= 11;
      text(c, `In dispute: ${money(invoice.disputedCents)}`, COL.number, c.y, {
        size: 7.5,
        bold: true,
        color: WARN,
      });
    }
    c.y -= 6;
    c.page.drawLine({
      start: { x: MARGIN, y: c.y + 2 },
      end: { x: PAGE_W - MARGIN, y: c.y + 2 },
      thickness: 0.5,
      color: RULE,
    });
    c.y -= 10;
  }
  if (doc.invoices.length === 0) {
    text(c, 'Nothing is open. Thank you.', COL.number, c.y, { color: MUTED });
    c.y -= 18;
  }
  for (const credit of doc.credits) {
    room(c, 16, false);
    text(c, credit.label, COL.number, c.y);
    text(c, formatIsoDate(credit.date), COL.date, c.y);
    text(c, `(${money(credit.leftCents)})`, COL.balance, c.y, { align: 'right' });
    c.y -= 16;
  }

  // The aging summary in one band, then the total due.
  room(c, 80, false);
  c.y -= 6;
  const width = (PAGE_W - 2 * MARGIN) / AGING_BUCKETS.length;
  c.page.drawRectangle({ x: MARGIN, y: c.y - 24, width: PAGE_W - 2 * MARGIN, height: 36, color: BAND });
  AGING_BUCKETS.forEach((bucket, index) => {
    const x = MARGIN + width * index + 6;
    text(c, bucket === 'current' ? 'Not yet due' : `${AGING_BUCKET_LABELS[bucket]} days`, x, c.y, {
      size: 7.5,
      color: MUTED,
    });
    text(c, money(doc.buckets[bucket]), x, c.y - 14, { bold: true });
  });
  c.y -= 44;
  if (BigInt(doc.creditsCents) > BigInt(0)) {
    text(c, 'Credits', PAGE_W - MARGIN - 250, c.y, { color: MUTED });
    text(c, `(${money(doc.creditsCents)})`, COL.balance, c.y, { align: 'right' });
    c.y -= 15;
  }
  text(c, 'Total due', PAGE_W - MARGIN - 250, c.y, { bold: true, size: 10 });
  text(c, money(doc.totalCents), COL.balance, c.y, { align: 'right', bold: true, size: 11 });
  c.y -= 24;

  if (doc.shop.remitText) {
    room(c, 40, false);
    text(c, 'How to pay', MARGIN, c.y, { size: 8, bold: true, color: MUTED });
    c.y -= 12;
    for (const part of pdfText(doc.shop.remitText).split('\n')) {
      text(c, part, MARGIN, c.y);
      c.y -= 11;
    }
  }

  const pages = pdf.getPages();
  pages.forEach((page, index) => {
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
