import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { openPublicInvoice } from '@/server/domain/public-links';
import { allowRequest, clientAddress, PUBLIC_LIMIT } from '@/server/http/rate-limit';
import { priceText, quantityText, ratePercent } from '@/lib/calc/invoice-math';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { LedgerMark } from '@/features/shell/logo';

export const metadata: Metadata = {
  title: 'Invoice',
  robots: { index: false, follow: false, nocache: true },
  referrer: 'no-referrer',
};

function Missing({ title, text }: { readonly title: string; readonly text: string }) {
  return (
    <>
      <LedgerMark size={34} />
      <h1 className="mt-4 text-xl font-semibold text-fg">{title}</h1>
      <p className="mt-2 text-base text-fg-secondary">{text}</p>
    </>
  );
}

/** Public invoice page (SPEC 4.5.8): no login, no shell, only the one invoice the link names, with its PDF. */
export default async function PublicInvoicePage({
  params,
}: {
  readonly params: Promise<{ readonly token: string }>;
}) {
  const { token } = await params;
  const allowed = allowRequest(
    `public:${clientAddress(await headers())}`,
    PUBLIC_LIMIT.max,
    PUBLIC_LIMIT.windowMs,
  );
  const found = allowed ? await openPublicInvoice(token, 'page') : null;
  const invoice = found?.view;
  return (
    <main className="flex min-h-dvh justify-center bg-app px-4 py-8 sm:py-12">
      <div
        className="w-full max-w-2xl rounded-2xl border border-border-subtle bg-panel p-6 shadow-sm sm:p-8"
        data-testid="public-invoice"
      >
        {!allowed ? (
          <Missing title="Too many tries" text="Wait a few minutes, then open the link again." />
        ) : invoice ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-sm text-fg-muted">{invoice.shopName}</p>
                <h1 className="mt-1 text-2xl font-semibold text-fg">
                  {invoice.kind === 'invoice' ? 'Invoice' : 'Credit note'} {invoice.number}
                </h1>
                <p className="mt-1 text-sm text-fg-secondary">For {invoice.customerName}</p>
              </div>
              <a
                href={`/api/v1/public/invoices/${encodeURIComponent(token)}/pdf`}
                className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-fg no-underline hover:opacity-90 focus-visible:outline-2 focus-visible:outline-focus"
                data-testid="public-pdf"
              >
                Download PDF
              </a>
            </div>
            {invoice.status === 'void' ? (
              <p
                className="mt-4 rounded-md border border-border-input bg-muted px-3 py-2 text-sm font-medium text-fg"
                data-testid="public-void"
              >
                This {invoice.kind === 'invoice' ? 'invoice' : 'credit note'} is void. Nothing is owed on it.
              </p>
            ) : null}
            <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-fg-muted">Date</dt>
                <dd className="tabular-nums">{formatIsoDate(invoice.issueDate)}</dd>
              </div>
              {invoice.kind === 'invoice' && invoice.dueDate ? (
                <div>
                  <dt className="text-fg-muted">Due</dt>
                  <dd className="tabular-nums">{formatIsoDate(invoice.dueDate)}</dd>
                </div>
              ) : null}
              {invoice.termsName && invoice.kind === 'invoice' ? (
                <div>
                  <dt className="text-fg-muted">Terms</dt>
                  <dd>{invoice.termsName}</dd>
                </div>
              ) : null}
              {invoice.poNumber ? (
                <div>
                  <dt className="text-fg-muted">PO number</dt>
                  <dd>{invoice.poNumber}</dd>
                </div>
              ) : null}
            </dl>
            <table className="mt-6 w-full text-sm" aria-label="Lines">
              <thead>
                <tr className="border-b border-border-subtle text-left text-xs text-fg-muted">
                  <th className="py-2 font-medium">Description</th>
                  <th className="py-2 pl-3 text-right font-medium">Quantity</th>
                  <th className="py-2 pl-3 text-right font-medium">Price</th>
                  <th className="py-2 pl-3 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line, index) => (
                  <tr key={index} className="border-b border-border-subtle align-top">
                    <td className="py-2 pr-3">
                      {line.description}
                      {line.rateMillionths !== null ? (
                        <span className="block text-xs text-fg-muted">
                          Tax {ratePercent(line.rateMillionths)}
                        </span>
                      ) : null}
                      {line.inDispute ? (
                        <span className="mt-1 block text-xs font-semibold text-danger-text">In dispute</span>
                      ) : null}
                    </td>
                    <td className="py-2 pl-3 text-right tabular-nums">
                      {line.quantity ? quantityText(line.quantity) : ''}
                    </td>
                    <td className="py-2 pl-3 text-right tabular-nums">
                      {line.unitPrice ? priceText(line.unitPrice) : ''}
                    </td>
                    <td className="py-2 pl-3 text-right tabular-nums">
                      {formatCents(line.amountCents, invoice.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="mt-4 ml-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 text-sm">
              {invoice.discount ? (
                <>
                  <dt className="text-fg-secondary">Subtotal</dt>
                  <dd className="text-right tabular-nums">
                    {formatCents(invoice.discount.itemsSubtotalCents, invoice.currency)}
                  </dd>
                  <dt className="text-fg-secondary">{invoice.discount.label}</dt>
                  <dd className="text-right tabular-nums" data-testid="discount-row">
                    {formatCents(invoice.discount.amountCents, invoice.currency)}
                  </dd>
                  <dt className="text-fg-secondary">Subtotal after discount</dt>
                  <dd className="text-right tabular-nums">
                    {formatCents(invoice.subtotalCents, invoice.currency)}
                  </dd>
                </>
              ) : (
                <>
                  <dt className="text-fg-secondary">Subtotal</dt>
                  <dd className="text-right tabular-nums">
                    {formatCents(invoice.subtotalCents, invoice.currency)}
                  </dd>
                </>
              )}
              {invoice.taxByRate.map((rate) => (
                <div key={rate.taxRateId} className="contents">
                  <dt className="text-fg-secondary">{rate.name}</dt>
                  <dd className="text-right tabular-nums">{formatCents(rate.taxCents, invoice.currency)}</dd>
                </div>
              ))}
              <dt className="font-semibold text-fg">Total</dt>
              <dd className="text-right font-semibold tabular-nums">
                {formatCents(invoice.totalCents, invoice.currency)}
              </dd>
              {invoice.kind === 'invoice' && invoice.status !== 'void' ? (
                <>
                  <dt className="text-fg-secondary">Paid so far</dt>
                  <dd className="text-right tabular-nums">
                    {formatCents(invoice.paidCents, invoice.currency)}
                  </dd>
                  <dt className="font-semibold text-fg">Still to pay</dt>
                  <dd className="text-right font-semibold tabular-nums" data-testid="public-balance">
                    {formatCents(invoice.balanceCents, invoice.currency)}
                  </dd>
                </>
              ) : null}
            </dl>
            {invoice.memo ? <p className="mt-6 text-sm whitespace-pre-wrap text-fg">{invoice.memo}</p> : null}
            {invoice.remitText && invoice.kind === 'invoice' && invoice.status !== 'void' ? (
              <div className="mt-6 rounded-md bg-muted px-4 py-3 text-sm">
                <p className="font-medium text-fg">How to pay</p>
                <p className="mt-1 whitespace-pre-wrap text-fg-secondary">{invoice.remitText}</p>
              </div>
            ) : null}
            <p className="mt-8 text-xs text-fg-muted">Sent with KitStak Ledger.</p>
          </>
        ) : (
          <Missing
            title="This link does not open an invoice"
            text="It may have expired or been replaced. Ask the company that sent it for a new link."
          />
        )}
      </div>
    </main>
  );
}
