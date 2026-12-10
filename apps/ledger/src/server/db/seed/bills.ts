/**
 * Seed step 5 (docs/ledger/SPEC.md 11, 4.7): four months of bills and payments for the kitstak org,
 * through the domain layer, as the people who would do it: the bookkeeper (finance@) enters bills and
 * records payments, the approver (ops.manager@) approves them, so the approve vs pay rule holds
 * (two people can approve bills: the owner and the approver).
 *
 *   weekly Brightway Staffing bills (temp agency, hours at $19.75; the same core vendor Crew's temps
 *     belong to), sized like the crew Crew schedules (about four temps, 150 to 172 hours a week; a
 *     week Crew approved bills exactly Crew's hours); the last one, for last week, waits for approval.
 *     With Crew it bills 16.00 hours more than Crew approved for the Crew week that holds last Monday
 *     (the 4.7.3 story, 412 against 396 at a bigger shop); without Crew it bills 176.00 and the check
 *     reads "Connect Crew";
 *   monthly rent (Maple Industrial) and power (City Power and Light); freight each week (Bluewater);
 *   monthly packaging (Ridgeway), one bill matched to a WMS purchase order line and over by 40 units
 *     (the receipt match flags it) when the warehouse has the order;
 *   Clearline Waste is trusted for auto approval under $500.00, so its small bill approves on entry;
 *   3 bills waiting for approval, 2 scheduled, 1 vendor credit partly applied, older bills paid by
 *     check one at a time and in one pay run.
 * Numbers come from a seeded generator, dates are relative to today, so a second run ends the same.
 */
import { sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { orgToday } from '@/server/domain/invoices';
import { createBill, type BillLineInput } from '@/server/domain/bills';
import { applyVendorCredit, approveBill, scheduleBill } from '@/server/domain/bill-approval';
import { recordBillPayment, runPayRun } from '@/server/domain/bill-payments';
import { uploadBillFile } from '@/server/domain/attachments';
import { postManualEntry } from '@/server/domain/journal';
import { apAgingReport, apBalanceAsOf, apAgingInputs } from '@/server/domain/payables-reads';
import { agePayables } from '@/lib/calc/ap-aging';
import { searchPoLines } from '@/server/domain/wms-purchase-orders';
import { addDays, formatIsoDate, isoOf } from '@/lib/dates';
import { readAgencyHours } from '@/server/domain/crew-hours';
import { centsToInput, mulQuantityPrice } from '@/lib/money';

export interface BillsSeedResult {
  readonly bills: number;
  readonly payments: number;
  readonly waiting: number;
  readonly scheduled: number;
  readonly receiptMatched: boolean;
  readonly checks: Readonly<Record<string, boolean>>;
}

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function billPdf(title: string, lines: readonly string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText(title, { x: 30, y: 255, size: 16, font: bold });
  lines.forEach((line, index) => page.drawText(line, { x: 30, y: 220 - index * 18, size: 11, font }));
  return doc.save();
}

/** Monday of the week that holds `iso`. */
function mondayOf(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((day + 6) % 7));
}

/** The story without Crew: the agency billed 176.00 hours for last week (16 more than a usual week). */
const STORY_HOURS = '176.00';
/** With Crew the agency bills this many hours more than Crew approved (SPEC 4.7.3: 412 against 396). */
const STORY_GAP_HUNDREDTHS = 1600;

/**
 * The hours on last week's agency bill: 16.00 more than Crew approved for the Crew week that holds
 * last Monday when Crew has approved hours for this agency, else 176.00.
 */
async function agencyHoursForLastWeek(
  owner: DomainContext,
  vendorId: string,
  monday: string | undefined,
): Promise<string> {
  if (!monday) return STORY_HOURS;
  const crew = await readAgencyHours(owner, { vendorId, weekStart: monday });
  if (!crew.available) return STORY_HOURS;
  const [whole = '0', part = '00'] = crew.hours.split('.');
  const hundredths = Number(whole) * 100 + Number(part.padEnd(2, '0').slice(0, 2));
  if (!Number.isFinite(hundredths) || hundredths <= 0) return STORY_HOURS;
  const billed = hundredths + STORY_GAP_HUNDREDTHS;
  return `${Math.floor(billed / 100)}.${String(billed % 100).padStart(2, '0')}`;
}

/** The hours Crew approved for this agency in the Crew week that holds `monday`, when Crew has any; else null. */
async function crewApprovedHours(
  owner: DomainContext,
  vendorId: string,
  monday: string,
): Promise<string | null> {
  const crew = await readAgencyHours(owner, { vendorId, weekStart: monday });
  if (!crew.available) return null;
  const value = Number(crew.hours);
  return Number.isFinite(value) && value > 0 ? value.toFixed(2) : null;
}

export async function seedBills(
  owner: DomainContext,
  bookkeeper: DomainContext,
  approver: DomainContext,
): Promise<BillsSeedResult> {
  return withOrg(owner.orgId, async () => {
    const orgId = owner.orgId;
    const today = await orgToday(owner);
    const random = generator(20261201);
    const between = (low: number, high: number) => Math.round(low + random() * (high - low));
    const rows = await db.execute<{ key: string; id: string }>(
      sql`select number as key, id from ledger.accounts where org_id = ${orgId}::uuid
          union all select lower(name), id from core.vendors where org_id = ${orgId}::uuid and archived_at is null and deleted_at is null`,
    );
    const id = new Map(rows.rows.map((row) => [row.key, row.id]));
    const vendor = (name: string) => id.get(name.toLowerCase())!;
    const account = (number: string) => id.get(number)!;
    const [agency, maple, power, bluewater, ridgeway, clearline] = [
      'Brightway Staffing',
      'Maple Industrial Properties',
      'City Power and Light',
      'Bluewater Freight',
      'Ridgeway Packaging',
      'Clearline Waste',
    ].map(vendor);
    if (!agency || !maple || !power || !bluewater || !ridgeway || !clearline)
      throw new Error('Seed vendors are missing. Run the setup step first.');

    // Who approves what, and the auto approve rule for one trusted vendor.
    await db.execute(
      sql`update ledger.vendor_profiles set default_approver_id = ${approver.userId}::uuid where org_id = ${orgId}::uuid`,
    );
    await db.execute(
      sql`update ledger.vendor_profiles set auto_approve = true where org_id = ${orgId}::uuid and vendor_id = ${clearline}::uuid`,
    );
    await db.execute(
      sql`update ledger.settings set auto_approve_below_cents = 50000 where org_id = ${orgId}::uuid`,
    );

    const made: { id: string; number: string; vendorId: string; billDate: string; totalCents: bigint }[] = [];
    const enter = async (
      vendorId: string,
      billDate: string,
      lines: readonly BillLineInput[],
      extra: {
        vendorRef?: string;
        memo?: string;
        approve?: boolean;
        agencyWeekStart?: string;
        billedHours?: string;
        kind?: 'bill' | 'vendor_credit';
      } = {},
    ) => {
      const saved = await createBill(
        bookkeeper,
        {
          kind: extra.kind ?? 'bill',
          vendorId,
          vendorRef: extra.vendorRef ?? null,
          billDate,
          dueDate: null,
          termsId: null,
          memo: extra.memo ?? null,
          agencyWeekStart: extra.agencyWeekStart ?? null,
          billedHours: extra.billedHours ?? null,
          lines,
        },
        { submit: { approverId: approver.userId } },
      );
      if (extra.approve !== false && saved.status === 'draft') await approveBill(approver, saved.id);
      const total = lines.reduce(
        (sum, line) =>
          sum +
          (line.quantity && line.unitPrice
            ? mulQuantityPrice(line.quantity, line.unitPrice)
            : (line.amountCents ?? BigInt(0))),
        BigInt(0),
      );
      const row = { id: saved.id, number: saved.number, vendorId, billDate, totalCents: total };
      made.push(row);
      return row;
    };

    const start = addDays(today, -119);
    const thisMonday = mondayOf(today);
    // Money in the bank before the first bill, so Pay bills shows a believable balance. The opening
    // date and opening balances of SPEC 7.2 replace this once the migration flow exists.
    await postManualEntry(owner, {
      date: addDays(start, -1),
      memo: 'Cash on hand when Ledger started',
      lines: [
        { accountId: account('1000'), debitCents: BigInt(32_000_000), creditCents: BigInt(0), memo: null },
        { accountId: account('3000'), debitCents: BigInt(0), creditCents: BigInt(32_000_000), memo: null },
      ],
    });
    const weeks: string[] = [];
    for (let monday = mondayOf(start); monday < thisMonday; monday = addDays(monday, 7)) weeks.push(monday);

    // Weekly temp labor and freight. The last week's agency bill waits for approval (16 hours over Crew).
    const lastWeekHours = await agencyHoursForLastWeek(owner, agency, weeks.at(-1));
    for (const [index, monday] of weeks.entries()) {
      const last = index === weeks.length - 1;
      // Always draw, so the freight that follows stays the same whether or not Crew answers.
      const drawn = `${between(150, 172)}.${random() < 0.5 ? '00' : '50'}`;
      const hours = last ? lastWeekHours : ((await crewApprovedHours(owner, agency, monday)) ?? drawn);
      const billDate = addDays(monday, 7);
      await enter(
        agency,
        billDate,
        [
          {
            description: `Temp labor, week of ${formatIsoDate(monday)}`,
            accountId: account('5100'),
            quantity: hours,
            unitPrice: '19.75',
            amountCents: null,
            unitLabel: 'hour',
          },
        ],
        {
          vendorRef: `BS-${monday.replace(/-/g, '')}`,
          agencyWeekStart: monday,
          billedHours: hours,
          approve: !last,
        },
      );
      if (!last) {
        const freight = between(52000, 141000);
        await enter(
          bluewater,
          addDays(monday, 5),
          [
            {
              description: 'Outbound freight, LTL',
              accountId: account('5300'),
              quantity: null,
              unitPrice: null,
              amountCents: BigInt(freight),
            },
          ],
          { vendorRef: `BW-${index + 4410}` },
        );
      }
    }

    // Rent and power on the first of each of the last four months.
    const thisMonth = isoOf(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1);
    for (let back = 3; back >= 0; back -= 1) {
      const year = Number(thisMonth.slice(0, 4));
      const month = Number(thisMonth.slice(5, 7)) - back;
      const first = month >= 1 ? isoOf(year, month, 1) : isoOf(year - 1, month + 12, 1);
      if (first > today) continue;
      await enter(
        maple,
        first,
        [
          {
            description: 'Warehouse rent, 1200 Industrial Blvd',
            accountId: account('6000'),
            quantity: null,
            unitPrice: null,
            amountCents: BigInt(850000),
          },
        ],
        { vendorRef: `MIP-${first.slice(0, 7)}` },
      );
      await enter(
        power,
        addDays(first, 4),
        [
          {
            description: 'Electric service',
            accountId: account('6100'),
            quantity: null,
            unitPrice: null,
            amountCents: BigInt(between(118000, 164000)),
          },
        ],
        { vendorRef: `CPL-${first.slice(0, 7)}` },
      );
    }

    // Packaging each month; the latest one is matched to a warehouse purchase order and over by 40 units.
    for (let back = 3; back >= 1; back -= 1) {
      await enter(
        ridgeway,
        addDays(today, -back * 30),
        [
          {
            description: 'Shipping boxes, 12 by 12 by 8',
            accountId: account('5200'),
            quantity: String(between(1500, 2600)),
            unitPrice: '0.6400',
            amountCents: null,
            unitLabel: 'each',
          },
          {
            description: 'Stretch film, 18 in',
            accountId: account('5200'),
            quantity: String(between(20, 36)),
            unitPrice: '24.5000',
            amountCents: null,
            unitLabel: 'roll',
          },
        ],
        { vendorRef: `RP-${5500 + back}` },
      );
    }
    const [poLine] = await searchPoLines(owner, 'HRB-FLTR-100', 1);
    const packagingLines: BillLineInput[] = [
      {
        description: 'Shipping boxes, 12 by 12 by 8',
        accountId: account('5200'),
        quantity: '1800',
        unitPrice: '0.6400',
        amountCents: null,
        unitLabel: 'each',
      },
    ];
    if (poLine) {
      const billed = String(poLine.receivedQty + 40);
      const price = poLine.unitCostCents ? centsToInput(poLine.unitCostCents) : '3.78';
      packagingLines.push({
        description: `${poLine.productName ?? 'Paper filters'} for Harbor Roast`,
        accountId: account('5200'),
        quantity: billed,
        unitPrice: price,
        amountCents: null,
        unitLabel: 'case',
        wmsPoLineId: poLine.id,
        wmsPoCode: poLine.poCode,
      });
    }
    const packaging = await enter(ridgeway, addDays(today, -3), packagingLines, {
      vendorRef: 'RP-5521',
      memo: 'Filters came in on the Harbor Roast purchase order.',
      approve: false,
    });
    const pdf = await billPdf('Ridgeway Packaging  Invoice RP-5521', [
      'Bill to: KitStak Fulfillment',
      `Date: ${addDays(today, -3)}`,
      'Shipping boxes 12x12x8, 1800 at 0.64',
      poLine ? `${poLine.productName ?? 'Filters'}, ${poLine.receivedQty + 40}` : '',
      'Terms: Net 30',
    ]);
    await uploadBillFile(bookkeeper, {
      billId: packaging.id,
      name: 'ridgeway-rp-5521.pdf',
      contentType: 'application/pdf',
      bytes: pdf,
    });

    // A third bill waiting for approval, and a small waste bill the auto approve rule approves.
    await enter(
      clearline,
      addDays(today, -2),
      [
        {
          description: 'Dumpster swap and haul, two pulls',
          accountId: account('6950'),
          quantity: null,
          unitPrice: null,
          amountCents: BigInt(68500),
        },
      ],
      { vendorRef: 'CW-8812', approve: false },
    );
    await enter(
      clearline,
      addDays(today, -9),
      [
        {
          description: 'Cardboard recycling pickup',
          accountId: account('6950'),
          quantity: null,
          unitPrice: null,
          amountCents: BigInt(18500),
        },
      ],
      { vendorRef: 'CW-8790' },
    );

    // A vendor credit for returned film, applied in part to an open Ridgeway bill.
    const credit = await enter(
      ridgeway,
      addDays(today, -20),
      [
        {
          description: 'Returned stretch film, 4 rolls damaged',
          accountId: account('5200'),
          quantity: '4',
          unitPrice: '24.5000',
          amountCents: null,
          unitLabel: 'roll',
        },
      ],
      { vendorRef: 'RP-CM-118', kind: 'vendor_credit' },
    );

    // Pay what is old enough: one by one for rent and power, then a pay run for labor and freight.
    const open = await db.execute<{
      id: string;
      vendor_id: string;
      balance: string;
      due: string;
      kind: string;
      pay_on: string | null;
    }>(
      sql`select id, vendor_id, balance_cents::text as balance, coalesce(due_date, bill_date)::text as due, kind, pay_on::text from ledger.bills
           where org_id = ${orgId}::uuid and status in ('approved', 'scheduled') and deleted_at is null order by coalesce(due_date, bill_date), number`,
    );
    const ridgewayOpen = open.rows.find((row) => row.kind === 'bill' && row.vendor_id === ridgeway);
    if (ridgewayOpen) await applyVendorCredit(bookkeeper, credit.id, ridgewayOpen.id, BigInt(6000));
    let payments = 0;
    const checking = account('1000');
    const card = account('2100');
    const old = open.rows.filter((row) => row.kind === 'bill' && row.due < addDays(today, -6));
    for (const row of old.filter((bill) => bill.vendor_id === maple || bill.vendor_id === power)) {
      const due = row.due;
      await recordBillPayment(bookkeeper, {
        vendorId: row.vendor_id,
        paidOn: due,
        accountId: row.vendor_id === power ? card : checking,
        method: row.vendor_id === power ? 'card' : 'ach',
        reference: null,
        memo: null,
        applications: [{ billId: row.id, amountCents: BigInt(row.balance) }],
      });
      payments += 1;
    }
    const runItems = old.filter(
      (bill) => bill.vendor_id === agency || bill.vendor_id === bluewater || bill.vendor_id === clearline,
    );
    const byWeek = new Map<string, typeof runItems>();
    for (const row of runItems) {
      const week = mondayOf(row.due);
      byWeek.set(week, [...(byWeek.get(week) ?? []), row]);
    }
    for (const items of byWeek.values()) {
      // Paid on the latest due date of the week's bills: on or after every bill date, never after today.
      const latest = items.reduce((max, row) => (row.due > max ? row.due : max), items[0]!.due);
      const run = await runPayRun(bookkeeper, {
        paidOn: latest > today ? today : latest,
        accountId: checking,
        method: 'check',
        memo: null,
        items: items.map((row) => ({ billId: row.id, amountCents: BigInt(row.balance) })),
      });
      payments += run.payments.length;
    }

    // Two scheduled bills among what is left to pay.
    const left = await db.execute<{ id: string; due: string }>(
      sql`select id, coalesce(due_date, bill_date)::text as due from ledger.bills where org_id = ${orgId}::uuid and kind = 'bill' and status = 'approved' and deleted_at is null order by coalesce(due_date, bill_date) desc, number limit 2`,
    );
    for (const row of left.rows)
      await scheduleBill(bookkeeper, row.id, row.due > today ? row.due : addDays(today, 3));

    // Checks: AP aging equals AP for several dates, the receipt match flags the over billed line, the queue is as planned.
    const dates = [today, addDays(today, -15), addDays(today, -45), addDays(today, -90)];
    let agingTies = true;
    for (const date of dates) {
      const { bills, credits } = await apAgingInputs(owner, date);
      const aged = agePayables(bills, credits, date);
      if (aged.totalCents !== (await apBalanceAsOf(owner, date))) agingTies = false;
    }
    const report = await apAgingReport(owner, today);
    const flagged = await db.execute<{ flagged: boolean | null }>(
      sql`select (checks -> 'receipt' ->> 'flagged')::boolean as flagged from ledger.bills where org_id = ${orgId}::uuid and id = ${packaging.id}::uuid`,
    );
    const counts = await db.execute<{ waiting: number; scheduled: number; credits: number; auto: number }>(
      sql`select count(*) filter (where status = 'draft' and approval_requested_at is not null)::int as waiting, count(*) filter (where status = 'scheduled')::int as scheduled,
                 count(*) filter (where kind = 'vendor_credit' and status <> 'void')::int as credits, count(*) filter (where auto_approved)::int as auto
            from ledger.bills where org_id = ${orgId}::uuid and deleted_at is null`,
    );
    const count = counts.rows[0]!;
    return {
      bills: made.length,
      payments,
      waiting: count.waiting,
      scheduled: count.scheduled,
      receiptMatched: Boolean(poLine),
      checks: {
        apAgingEqualsAp: agingTies && report.totalCents === report.booksCents,
        receiptFlagsOverBilledLine: poLine ? flagged.rows[0]?.flagged === true : true,
        threeWaiting: count.waiting === 3,
        twoScheduled: count.scheduled === 2,
        oneVendorCredit: count.credits === 1,
        autoApprovedOne: count.auto === 1,
      },
    };
  });
}
