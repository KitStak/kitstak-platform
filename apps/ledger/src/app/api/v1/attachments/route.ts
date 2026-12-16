import { apiUploadRoute } from '@/server/http/api';
import {
  uploadBillFile,
  uploadEstimateFile,
  uploadExpenseFile,
  uploadInvoiceFile,
} from '@/server/domain/attachments';
import { uploadLogo } from '@/server/domain/general-settings';
import { DomainError } from '@/server/errors';

export const maxDuration = 30;

/**
 * `POST /api/v1/attachments` (SPEC 5.7): one photo or PDF, at most 10 MB. `file`, then either
 * `for=expense` with an optional `expenseId` (a receipt; any role that adds expenses), or an optional
 * `billId` (the paper bill; `bill:enter`), or `for=logo` (the invoice logo, PNG or JPG up to 1 MB;
 * `settings:manage`), or `for=invoice` with `invoiceId` (a file that can go out with the invoice
 * email; `invoice:write`), or `for=estimate` with `estimateId` (the same, on an estimate). The domain
 * checks the right of each.
 */
export const POST = apiUploadRoute(
  async ({ ctx, form }) => {
    const file = form.get('file');
    const purpose = form.get('for');
    if (purpose === 'logo') {
      if (!(file instanceof File)) throw new DomainError('VALIDATION', 'Pick a PNG or JPG of your logo.');
      return uploadLogo(ctx, {
        name: file.name,
        contentType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
    }
    if (purpose === 'invoice') {
      const invoiceId = form.get('invoiceId');
      if (!(file instanceof File))
        throw new DomainError('VALIDATION', 'Pick a photo or PDF to add to the invoice.');
      if (typeof invoiceId !== 'string' || !invoiceId)
        throw new DomainError('VALIDATION', 'Save the invoice first, then add files to it.');
      return uploadInvoiceFile(ctx, {
        invoiceId,
        name: file.name,
        contentType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
    }
    if (purpose === 'estimate') {
      const estimateId = form.get('estimateId');
      if (!(file instanceof File))
        throw new DomainError('VALIDATION', 'Pick a photo or PDF to add to the estimate.');
      if (typeof estimateId !== 'string' || !estimateId)
        throw new DomainError('VALIDATION', 'Save the estimate first, then add files to it.');
      return uploadEstimateFile(ctx, {
        estimateId,
        name: file.name,
        contentType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
    }
    const forExpense = purpose === 'expense';
    if (!(file instanceof File))
      throw new DomainError(
        'VALIDATION',
        forExpense ? 'Take a photo of the receipt, or pick a file.' : 'Pick a photo or PDF of the bill.',
      );
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (forExpense) {
      const expenseId = form.get('expenseId');
      return uploadExpenseFile(ctx, {
        expenseId: typeof expenseId === 'string' && expenseId ? expenseId : null,
        name: file.name,
        contentType: file.type,
        bytes,
      });
    }
    const billId = form.get('billId');
    return uploadBillFile(ctx, {
      billId: typeof billId === 'string' && billId ? billId : null,
      name: file.name,
      contentType: file.type,
      bytes,
    });
  },
  { permission: ['bill:enter', 'expense:submit', 'settings:manage', 'invoice:write'] },
);
