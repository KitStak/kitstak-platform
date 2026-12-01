/**
 * Which numbers the packing station shows, and under which words (docs/design/UI-NOISE.md rule 4).
 * Pure. Two counts look alike but answer different questions, so their labels say how they differ:
 * "My orders packed today" is one person at every station of the warehouse; the station card is
 * every person at the chosen station.
 */
export interface PackingStationKpis {
  readonly id: string;
  readonly code: string;
  readonly ordersPackedToday: number;
  readonly productsPackedToday: number;
  readonly packers: number;
}

export interface PackingKpisView {
  readonly ordersPackedToday: number;
  readonly productsPackedToday: number;
  readonly ordersToPack: number;
  readonly packShortHeld?: number;
  readonly hospitalUnits?: number;
  readonly ordersWithWarnings?: number;
  readonly station?: PackingStationKpis | null;
}

export interface PackingTile {
  readonly key: 'toPack' | 'myOrders' | 'myUnits' | 'held' | 'warnings';
  readonly label: string;
  readonly value: number;
  readonly href: string | null;
  readonly caption?: string;
  readonly help: string;
}

const READY_ORDERS_HREF = '/orders?f.status=in%3AReady%20to%20Pack%2CPacking%20Started';

function hospitalNote(units: number): string {
  if (units <= 0) return '';
  return ` ${units} ${units === 1 ? 'unit is' : 'units are'} in hospital locations now.`;
}

/** "Orders to pack" is asked every day, so it stays at 0. Every other 0 is left out. */
export function packingTiles(k: PackingKpisView): PackingTile[] {
  const tiles: PackingTile[] = [
    {
      key: 'toPack',
      label: 'Orders to pack',
      value: k.ordersToPack,
      href: READY_ORDERS_HREF,
      help: 'Orders that List and select shows: Ready to pack or Packing started, with units left to pack and no open pack short.',
    },
    {
      key: 'myOrders',
      label: 'My orders packed today',
      value: k.ordersPackedToday,
      href: null,
      caption: 'At all stations',
      help: 'Orders you finished packing today, at any station in this warehouse.',
    },
    {
      key: 'myUnits',
      label: 'My units packed today',
      value: k.productsPackedToday,
      href: null,
      caption: 'At all stations',
      help: 'Units you packed today, at any station in this warehouse.',
    },
    {
      key: 'held',
      label: 'Pack-short orders held',
      value: k.packShortHeld ?? 0,
      href: '/packing-station/hospitals',
      help: `Report issue moved the picked stock of these orders to a hospital location.${hospitalNote(k.hospitalUnits ?? 0)} Resolve the pack short on the order to pack it.`,
    },
    {
      key: 'warnings',
      label: 'Orders with packing warnings',
      value: k.ordersWithWarnings ?? 0,
      href: null,
      help: 'Orders to pack that carry a packing warning. It opens on the pack screen and must be acknowledged.',
    },
  ];
  return tiles.filter((tile) => tile.key === 'toPack' || tile.value > 0);
}

export interface StationFact {
  readonly label: string;
  readonly value: number;
}

/** The station's totals; nothing while nobody packed there today. */
export function stationFacts(station: PackingStationKpis | null): StationFact[] {
  if (!station || station.ordersPackedToday === 0) return [];
  return [
    { label: 'Orders', value: station.ordersPackedToday },
    { label: 'Units', value: station.productsPackedToday },
    { label: 'Packers', value: station.packers },
  ];
}
