/**
 * The "Do something" rows of the command palette, as data (UX-04). Each row names the rights it
 * needs, and `paletteActionsFor` leaves out what the person may not do. The palette draws what
 * this returns, so a new action cannot be shown to someone who lacks its right. Pure module:
 * icons live in the palette.
 */
import type { LedgerRight } from '@/lib/permissions';
import { routes } from '@/lib/routes';

export type PaletteActionId =
  | 'new-invoice'
  | 'record-payment'
  | 'new-bill'
  | 'pay-bills'
  | 'approve-bills'
  | 'new-expense'
  | 'approve-expenses'
  | 'pay-people-back'
  | 'import-statement'
  | 'close-month'
  | 'accounting-tool'
  | 'import-file';

export interface PaletteAction {
  readonly id: PaletteActionId;
  readonly label: string;
  readonly href: string;
  /** The person needs any one of these rights. */
  readonly needs: readonly LedgerRight[];
  readonly keywords: readonly string[];
}

export const PALETTE_ACTIONS: readonly PaletteAction[] = [
  {
    id: 'new-invoice',
    label: 'New invoice',
    href: routes.newInvoice(),
    needs: ['invoice:write'],
    keywords: ['invoice', 'bill a customer'],
  },
  {
    id: 'record-payment',
    label: 'Record payment',
    href: routes.newPayment(),
    needs: ['payment:record'],
    keywords: ['payment received', 'check'],
  },
  {
    id: 'new-bill',
    label: 'New bill',
    href: routes.newBill(),
    needs: ['bill:enter'],
    keywords: ['vendor bill', 'enter a bill'],
  },
  {
    id: 'pay-bills',
    label: 'Pay bills',
    href: routes.payBills(),
    needs: ['bill:pay'],
    keywords: ['pay run', 'bills to pay', 'checks'],
  },
  {
    id: 'approve-bills',
    label: 'Bills waiting for approval',
    href: '/bills?tab=waiting',
    needs: ['bill:approve'],
    keywords: ['approve', 'approval queue'],
  },
  {
    id: 'new-expense',
    label: 'New expense',
    href: routes.newExpense(),
    needs: ['expense:submit'],
    keywords: ['receipt', 'card', 'pay me back'],
  },
  {
    id: 'approve-expenses',
    label: 'Expenses waiting for approval',
    href: routes.expenses('waiting'),
    needs: ['expense:approve'],
    keywords: ['approve', 'receipts', 'approval queue'],
  },
  {
    id: 'pay-people-back',
    label: 'Pay people back',
    href: routes.payExpenses(),
    needs: ['bill:pay'],
    keywords: ['reimbursement', 'owed to people', 'pay me back'],
  },
  {
    id: 'import-statement',
    label: 'Import a statement',
    href: routes.bank(),
    needs: ['bank:reconcile'],
    keywords: ['bank statement', 'ofx', 'csv'],
  },
  {
    id: 'close-month',
    label: 'Close a month',
    href: routes.close(),
    needs: ['period:close'],
    keywords: ['month end', 'lock'],
  },
  {
    id: 'accounting-tool',
    label: 'QuickBooks sync',
    href: routes.settings('accounting'),
    needs: ['sync:manage'],
    keywords: ['quickbooks', 'qbo', 'connect', 'accounting tool', 'send again', 'totals check'],
  },
  {
    id: 'import-file',
    label: 'Import a file',
    href: routes.newImport(),
    needs: ['import:run'],
    keywords: ['csv', 'spreadsheet', 'quickbooks'],
  },
];

/** The actions this person may take, in order. No rights: nothing. PURE. */
export function paletteActionsFor(rights: readonly LedgerRight[]): readonly PaletteAction[] {
  return PALETTE_ACTIONS.filter((action) => action.needs.some((right) => rights.includes(right)));
}
