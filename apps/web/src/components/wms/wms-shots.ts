/**
 * Screenshot slots on /wms. Each is the running WMS with its demo data, light theme, WebP under
 * 200 KB in public/wms/shots. The hero is the dashboard shot the menus and the app tour use.
 * src/components/product/app-shot-files.test.ts checks every file is on disk with its size and alt.
 */
import type { AppShotSlot } from '../product/app-shot';
import { APP_SHOTS } from '../nav/app-shots';

const DASHBOARD = APP_SHOTS.wms!;

export const WMS_SHOTS = {
  hero: {
    screen: 'Dashboard',
    note: "Today's shift and every open order by status, age, channel and client.",
    file: DASHBOARD.src,
    width: DASHBOARD.width,
    height: DASHBOARD.height,
    alt: DASHBOARD.alt,
  },
  inbound: {
    screen: 'Purchase orders',
    note: 'What is due in, from whom, and how much of it has been received.',
    file: '/wms/shots/receiving.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak WMS purchase order list: each PO with its status, vendor, reference, price, total quantity with a received bar, type, tags and date.',
  },
  inventory: {
    screen: 'Locations',
    note: 'Every bin with its zone, type, walking path and whether it holds stock.',
    file: '/wms/shots/locations.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak WMS locations screen: zone cards with bin counts, units and how full each zone is, then each bin with its group, zone, type, area, walking path order and inventory status.',
  },
  outbound: {
    screen: 'Shipment orders',
    note: 'Orders from every store and channel, with payment, age, weight and client.',
    file: '/wms/shots/orders.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak WMS shipment order list: orders from ShipStation, Shopify, TikTok Shop, Amazon, wholesale and manual entry with payment status, age, weight, client and warehouse.',
  },
  returns: {
    screen: 'Return orders',
    note: 'Every RMA with its order, SKU, store and where it stands.',
    file: '/wms/shots/returns.webp',
    width: 1600,
    height: 940,
    alt: 'The KitStak WMS return order list: counts by status, then each return with its shipment order, RMA code, status, SKU, store order number, store and return address.',
  },
  clients: {
    screen: 'Client billing',
    note: "One client's contract: the fees, how each is charged, and the next automatic run.",
    file: '/wms/shots/billing.webp',
    width: 1600,
    height: 1000,
    alt: 'A KitStak WMS 3PL billing contract for one client: monthly billing with the next automatic calculation, and fees for order fulfillment, pick and pack in graduated tiers, bin storage, receiving and kitting.',
  },
} as const satisfies Readonly<Record<string, AppShotSlot>>;
