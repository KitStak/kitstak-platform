/**
 * The export offered before an app or a plan ends (T-26, LIFE-04, LC-6). A server component: one
 * row per app with the link to the app's own "Export everything". Renders nothing without apps.
 */
import { Download } from 'lucide-react';
import { AppIcon } from '@kitstak/ui/app-icon';
import { CATALOG, type ProductId } from '@kitstak/billing/catalog';
import { Card } from '@/components/ui';
import { exportEverythingHref } from './data-export';

export interface ExportOfferProps {
  readonly products: readonly ProductId[];
  readonly appUrls: Readonly<Record<ProductId, string>>;
  /** The organization's slug: the CRM link opens a page under it. */
  readonly orgSlug: string;
  readonly lead: string;
}

export function ExportOffer({ products, appUrls, orgSlug, lead }: ExportOfferProps) {
  if (products.length === 0) return null;
  return (
    <Card data-testid="export-offer" aria-labelledby="export-offer-heading" className="p-5 sm:p-6">
      <h2 id="export-offer-heading" className="text-base font-semibold text-fg">
        Take a copy of your data
      </h2>
      <p className="mt-0.5 text-sm text-fg-secondary">{lead}</p>
      <ul className="mt-3 divide-y divide-border-subtle">
        {products.map((id) => (
          <li key={id} className="flex flex-wrap items-center gap-3 py-2.5">
            <AppIcon app={id} size={24} />
            <span className="min-w-0 flex-1 text-sm font-semibold text-fg">{CATALOG.products[id].name}</span>
            <ExportLink product={id} href={exportEverythingHref(appUrls[id], id, orgSlug)} />
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-fg-secondary">
        Each download is a ZIP of spreadsheet files. An owner or admin of the app can download it, also while
        the app is view only.
        {products.includes('crm') ? ' The CRM link opens Admin, Usage, where the download button is.' : null}
      </p>
    </Card>
  );
}

export function ExportLink({ product, href }: { readonly product: ProductId; readonly href: string }) {
  return (
    <a
      href={href}
      data-testid={`export-everything-${product}`}
      aria-label={`Export everything from ${CATALOG.products[product].shortName}`}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-semibold text-fg underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
    >
      <Download aria-hidden className="size-4 text-icon" />
      Export everything
    </a>
  );
}
