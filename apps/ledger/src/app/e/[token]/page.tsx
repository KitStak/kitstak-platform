import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { openPublicEstimate } from '@/server/domain/estimate-links';
import { allowRequest, clientAddress, PUBLIC_LIMIT } from '@/server/http/rate-limit';
import { estimateShownStatus } from '@/lib/calc/estimate-status';
import { priceText, quantityText, ratePercent } from '@/lib/calc/invoice-math';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { LedgerMark } from '@/features/shell/logo';
import { EstimateAnswer } from '@/features/public/estimate-answer';

export const metadata: Metadata = {
  title: 'Estimate',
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

/** Public estimate page: no login, no shell, only the one estimate the link names, with its PDF and Accept. */
export default async function PublicEstimatePage({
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
  const found = allowed ? await openPublicEstimate(token, 'page') : null;
  const doc = found?.doc;
  const shown = doc && found ? estimateShownStatus(doc.estimateStatus, doc.expiresOn, found.today) : null;
  return (
    <main className="flex min-h-dvh justify-center bg-app px-4 py-8 sm:py-12">
      <div
        className="w-full max-w-2xl rounded-2xl border border-border-subtle bg-panel p-6 shadow-sm sm:p-8"
        data-testid="public-estimate"
      >
        {!allowed ? (
          <Missing title="Too many tries" text="Wait a few minutes, then open the link again." />
        ) : doc && found ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-sm text-fg-muted">{doc.shop.name}</p>
                <h1 className="mt-1 text-2xl font-semibold text-fg">Estimate {doc.number}</h1>
                <p className="mt-1 text-sm text-fg-secondary">For {doc.customer.name}</p>
              </div>
              <a
                href={`/api/v1/public/estimates/${encodeURIComponent(token)}/pdf`}
                className="inline-flex h-9 items-center rounded-md border border-border-input bg-panel px-4 text-sm font-medium text-fg no-underline hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
                data-testid="public-estimate-pdf"
              >
                Download PDF
              </a>
            </div>
            {shown === 'accepted' || shown === 'invoiced' ? (
              <p
                className="mt-4 rounded-md border border-success/40 bg-success-subtle px-3 py-2 text-sm font-medium text-success-text"
                data-testid="public-estimate-status"
              >
                Accepted{doc.decidedName ? ` by ${doc.decidedName}` : ''}. {doc.shop.name} has your yes.
              </p>
            ) : shown === 'declined' ? (
              <p
                className="mt-4 rounded-md border border-border-input bg-muted px-3 py-2 text-sm font-medium text-fg"
                data-testid="public-estimate-status"
              >
                This estimate was turned down. Contact {doc.shop.name} if you would like a new one.
              </p>
            ) : shown === 'expired' ? (
              <p
                className="mt-4 rounded-md border border-warning/40 bg-warning-subtle px-3 py-2 text-sm font-medium text-warning-text"
                data-testid="public-estimate-status"
              >
                This estimate was good until{' '}
                {doc.expiresOn ? formatIsoDate(doc.expiresOn) : 'an earlier date'}. Ask {doc.shop.name} for a
                new one.
              </p>
            ) : null}
            <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-fg-muted">Date</dt>
                <dd className="tabular-nums">{formatIsoDate(doc.issueDate)}</dd>
              </div>
              <div>
                <dt className="text-fg-muted">Good until</dt>
                <dd className="tabular-nums">
                  {doc.expiresOn ? formatIsoDate(doc.expiresOn) : 'No end date'}
                </dd>
              </div>
              {doc.poNumber ? (
                <div>
                  <dt className="text-fg-muted">PO number</dt>
                  <dd>{doc.poNumber}</dd>
                </div>
              ) : null}
            </dl>
            <div className="mt-6 overflow-x-auto">
              <table className="w-full min-w-[420px] text-sm" aria-label="Lines">
                <thead>
                  <tr className="border-b border-border-subtle text-left text-xs text-fg-muted">
                    <th className="py-2 font-medium">Description</th>
                    <th className="py-2 pl-3 text-right font-medium">Quantity</th>
                    <th className="py-2 pl-3 text-right font-medium">Price</th>
                    <th className="py-2 pl-3 text-right font-medium">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.lines.map((line) => (
                    <tr key={line.id} className="border-b border-border-subtle align-top">
                      <td className="py-2 pr-3">
                        {line.description}
                        {line.rateMillionths !== null ? (
                          <span className="block text-xs text-fg-muted">
                            Tax {ratePercent(line.rateMillionths)}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 pl-3 text-right tabular-nums">
                        {line.showQuantity ? quantityText(line.quantity) : ''}
                      </td>
                      <td className="py-2 pl-3 text-right tabular-nums">
                        {line.showQuantity ? priceText(line.unitPrice) : ''}
                      </td>
                      <td className="py-2 pl-3 text-right tabular-nums">
                        {formatCents(line.amountCents, doc.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="mt-4 ml-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 text-sm">
              {doc.discount ? (
                <>
                  <dt className="text-fg-secondary">Subtotal</dt>
                  <dd className="text-right tabular-nums">
                    {formatCents(doc.discount.itemsSubtotalCents, doc.currency)}
                  </dd>
                  <dt className="text-fg-secondary">{doc.discount.label}</dt>
                  <dd className="text-right tabular-nums" data-testid="public-estimate-discount">
                    {formatCents(doc.discount.amountCents, doc.currency)}
                  </dd>
                  <dt className="text-fg-secondary">Subtotal after discount</dt>
                  <dd className="text-right tabular-nums">{formatCents(doc.subtotalCents, doc.currency)}</dd>
                </>
              ) : (
                <>
                  <dt className="text-fg-secondary">Subtotal</dt>
                  <dd className="text-right tabular-nums">{formatCents(doc.subtotalCents, doc.currency)}</dd>
                </>
              )}
              {doc.taxByRate.map((rate) => (
                <div key={rate.taxRateId} className="contents">
                  <dt className="text-fg-secondary">{rate.name}</dt>
                  <dd className="text-right tabular-nums">{formatCents(rate.taxCents, doc.currency)}</dd>
                </div>
              ))}
              <dt className="font-semibold text-fg">Total</dt>
              <dd className="text-right font-semibold tabular-nums" data-testid="public-estimate-total">
                {formatCents(doc.totalCents, doc.currency)}
              </dd>
            </dl>
            {doc.memo ? <p className="mt-6 text-sm whitespace-pre-wrap text-fg">{doc.memo}</p> : null}
            {found.canDecide && doc.number ? <EstimateAnswer token={token} number={doc.number} /> : null}
            <p className="mt-8 text-xs text-fg-muted">
              This is an estimate, not a bill. Sent with KitStak Ledger.
            </p>
          </>
        ) : (
          <Missing
            title="This link does not open an estimate"
            text="It may have expired or been replaced. Ask the company that sent it for a new link."
          />
        )}
      </div>
    </main>
  );
}
