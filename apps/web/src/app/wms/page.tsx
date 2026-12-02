import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbLd, softwareApplicationLd } from '@/lib/seo';
import { ClosingSection } from '@/components/closing/closing-section';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { AccountLink } from '@/components/mock/account-link';
import { Chapter, TileGrid } from '@/components/product/chapter';
import { BundleBand, Faq } from '@/components/product/cta';
import { IntegrationWall } from '@/components/product/integrations';
import { PriceBand } from '@/components/product/price-band';
import { ProductHero } from '@/components/product/product-hero';
import { SubNav } from '@/components/product/sub-nav';
import { DEMO_LABEL, ROUTES, START_LABEL, startFreeHref } from '@/components/site-links';
import { BillStatement } from '@/components/wms/bill-statement';
import { FloorTicker } from '@/components/wms/floor-ticker';
import { PackStation } from '@/components/wms/pack-station';
import { RackMap } from '@/components/wms/rack-map';
import { ReturnsKitting } from '@/components/wms/returns-kitting';
import { RfReceive } from '@/components/wms/rf-receive';
import {
  CLIENT_FEATURES,
  CONTROL_TILES,
  FAQ,
  INBOUND_FEATURES,
  INTEGRATIONS,
  INVENTORY_FEATURES,
  OUTBOUND_FEATURES,
  PRICE_INCLUDED,
  RETURNS_FEATURES,
  SECTIONS,
} from '@/components/wms/wms-content';

const START = startFreeHref('wms', 'product');

export const metadata: Metadata = {
  title: 'KitStak WMS - warehouse management for 3PL and kitting',
  description:
    'KitStak WMS runs receiving, inventory, picking, packing, shipping, returns and client billing for 3PL and kitting operations.',
  alternates: { canonical: '/wms' },
  openGraph: {
    title: 'KitStak WMS',
    description: 'Warehouse management for 3PL and kitting operations.',
    url: 'https://kitstak.com/wms',
    siteName: 'KitStak',
    type: 'website',
  },
};

export default function WmsPage() {
  return (
    <>
      <Header />
      <main id="main">
        <JsonLd data={[softwareApplicationLd('wms'), breadcrumbLd([{ name: 'KitStak WMS', path: '/wms' }])]} />
        <ProductHero
          product="KitStak WMS"
          app="wms"
          title="Warehouse management for 3PL and kitting operations"
          lead="KitStak WMS runs receiving, inventory, picking, packing, shipping and returns."
          primary={{ href: START, label: START_LABEL }}
          secondary={{ href: ROUTES.demo, label: DEMO_LABEL }}
          visual={<FloorTicker />}
        />
        <SubNav current="wms" sections={SECTIONS} cta={{ href: START, label: START_LABEL }} />

        <Chapter
          id="inbound"
          title="Receiving and putaway"
          lead="Check stock in against the purchase order with a scanner, capture the lot and dates as you go, and let putaway rules pick the shelf."
          features={INBOUND_FEATURES}
          visual={<RfReceive />}
        />

        <Chapter
          id="clients"
          title="Client billing"
          lead="A 3PL can keep each client's stock and users apart on one floor, and bill each client from the warehouse work done that month."
          features={CLIENT_FEATURES}
          visual={<BillStatement />}
          tone="sunken"
          isFlipped
        />

        <Chapter
          id="inventory"
          title="Inventory and locations"
          lead="Bin-level inventory, with counting as part of the daily work."
          features={INVENTORY_FEATURES}
          visual={<RackMap />}
        />

        <Chapter
          id="outbound"
          title="Picking, packing and shipping"
          lead="Orders are allocated by rule, grouped into jobs a person can walk, packed at a station and labeled at a rate you hold."
          features={OUTBOUND_FEATURES}
          visual={<PackStation />}
          tone="sunken"
          isFlipped
        />

        <Chapter
          id="returns"
          title="Returns and kitting"
          lead="A return station records what happens to each unit. Work orders turn components into kits you can count."
          features={RETURNS_FEATURES}
          visual={<ReturnsKitting />}
        />

        <Chapter
          id="control"
          title="Rules, permissions and audit log"
          lead="Automate the decisions leads make in the morning, try a rule against an order before it is used, and see who changed a record."
        >
          <TileGrid tiles={CONTROL_TILES} />
        </Chapter>

        <Chapter
          id="integrations"
          title="Sales channels and carriers"
          lead="Connect the stores orders come from and the carrier accounts you already hold. Channel health shows what synced and what you can retry."
          tone="sunken"
        >
          <IntegrationWall groups={INTEGRATIONS} />
        </Chapter>

        <BundleBand
          from="wms"
          title="Connect to KitStak CRM"
          body="Add KitStak CRM and the sales team sees the same customer the floor ships for."
          points={[
            'On-hand units and open shipment orders on the CRM account page',
            'One customer list used by both apps',
            'One sign-in and one bill',
            'With Pulse, a work order can show its job profit',
          ]}
          visual={<AccountLink />}
        />

        <PriceBand product="wms" included={PRICE_INCLUDED} />
        <Faq items={FAQ} />
        <ClosingSection title="Try KitStak free for 14 days" startHref={START} />
      </main>
      <Footer />
    </>
  );
}
