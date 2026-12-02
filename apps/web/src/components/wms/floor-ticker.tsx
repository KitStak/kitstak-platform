import mock from '../mock/mock.module.css';
import styles from './floor-ticker.module.css';

const STAGES = [
  { key: 'received', label: 'Received', where: 'Dock 2' },
  { key: 'putaway', label: 'Put away', where: 'Aisles A to D' },
  { key: 'picked', label: 'Picked', where: 'Mobile carts' },
  { key: 'packed', label: 'Packed', where: 'Packing stations' },
  { key: 'shipped', label: 'Shipped', where: 'End of the day' },
] as const;

/** A still sample of the WMS floor list. Not a live feed. */
export function FloorTicker() {
  return (
    <div className={mock.panel}>
      <div className={mock.head}>
        <div>
          <div className={mock.title}>Today on the floor</div>
          <div className={mock.sub}>Sample data</div>
        </div>
      </div>
      <ol className={styles.stages}>
        {STAGES.map((stage) => (
          <li key={stage.key} className={styles.stage}>
            <span className={styles.names}>
              <span className={styles.label}>{stage.label}</span>
              <span className={styles.where}>{stage.where}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className={styles.event}>PO-2291 received at Dock 2. Sample data.</p>
    </div>
  );
}
