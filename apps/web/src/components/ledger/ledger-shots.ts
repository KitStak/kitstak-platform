/**
 * Screenshot slots on /ledger: real Ledger screens of the seeded kitstak org (light theme, 1440 wide
 * at 2x, or 390 wide for the narrow slot), each in public/ledger/shots/<slot>.webp with its `file`,
 * `width`, `height` and `alt`. A slot whose `file` is null shows its ShotPlaceholder frame instead.
 * Ledger went live before the captures; src/lib/go-live.test.ts checks every slot that has a file.
 */
import type { AppShotSlot } from '../product/app-shot';

export const LEDGER_SHOTS = {
  hero: {
    screen: 'Money home',
    note: 'What you are owed, what is due, and how close the month is.',
    file: '/ledger/shots/hero.webp',
    width: 1600,
    height: 1000,
    alt: 'Ledger Home: what customers owe and what is past due by age, cash in checking and on the card, and the list of what needs you.',
    rows: 7,
  },
  invoices: {
    screen: 'Draft invoice',
    note: 'A month of WMS bill lines for one client, ready to send.',
    file: '/ledger/shots/invoices.webp',
    width: 1600,
    height: 1000,
    alt: 'A draft invoice for Harbor Roast Collective with pick and pack, receiving, shipping and storage lines from its October WMS bill, totaling $904.98.',
    rows: 6,
  },
  collections: {
    screen: 'Aging',
    note: 'Open invoices by customer and bucket.',
    file: '/ledger/shots/collections.webp',
    width: 1600,
    height: 1000,
    alt: 'The Collections page: each customer with money open, split into aging buckets, with past due amounts, promises and the last reminder.',
  },
  bills: {
    screen: 'Bills',
    note: 'Vendor bills waiting for approval and payment.',
    file: '/ledger/shots/bills.webp',
    width: 1600,
    height: 1000,
    alt: 'The Bills list: vendor bills with their due dates, amounts and status, waiting for approval or payment.',
  },
  expenses: {
    screen: 'Expense',
    note: 'A receipt photo tagged to a job.',
    file: '/ledger/shots/expenses.webp',
    width: 780,
    height: 1688,
    alt: 'An expense on a phone: a Home Depot receipt for $86.40 paid with own money, waiting for its approver, with Approve and Send back.',
    shape: 'narrow',
    rows: 4,
  },
  bank: {
    screen: 'Reconcile',
    note: 'Bank lines matched to invoices and bills.',
    file: '/ledger/shots/bank.webp',
    width: 1600,
    height: 1000,
    alt: 'The checking account page: statement lines matched to payments, deposits and bills, and the few left to match.',
    rows: 6,
  },
  close: {
    screen: 'Close the month',
    note: 'The checklist, the accruals and the lock.',
    file: '/ledger/shots/close.webp',
    width: 1600,
    height: 1000,
    alt: 'Closing November: the checklist of steps with what still blocks the month, the accrual review and the tasks.',
  },
  stack: {
    screen: 'Earned vs billed',
    note: 'Pulse’s earned revenue beside what was billed and collected.',
    file: '/ledger/shots/stack.webp',
    width: 1600,
    height: 1000,
    alt: 'The Earned vs billed report: each Pulse job with what was earned, what was invoiced and what is not billed yet.',
  },
} as const satisfies Readonly<Record<string, AppShotSlot>>;
