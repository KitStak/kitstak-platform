import Link from 'next/link';
import { DEMO_LABEL, ROUTES, START_LABEL, startFreeHref } from '../site-links';
import styles from './closing-section.module.css';

interface ClosingSectionProps {
  readonly title: string;
  /** Where the primary button goes. Defaults to portal sign-up. */
  readonly startHref?: string;
  readonly startLabel?: string;
  /** Optional note. Marketing pages omit it. Crew and Ledger still pass one. */
  readonly note?: string;
  /** A product lockup shown in place of nothing. Marketing pages leave this empty. */
  readonly logo?: React.ReactNode;
}

/** One closing band: a plain title and the two site buttons. */
export function ClosingSection({
  title,
  startHref = startFreeHref(),
  startLabel = START_LABEL,
  note,
  logo,
}: ClosingSectionProps) {
  return (
    <section className={styles.band} aria-labelledby="closing-heading">
      <div className={`container ${styles.inner}`}>
        {logo ? <div className={styles.mark}>{logo}</div> : null}
        <h2 id="closing-heading" className={styles.title}>
          {title}
        </h2>
        <div className={styles.actions}>
          <Link href={startHref} className="btn btn-primary">
            {startLabel}
          </Link>
          <Link href={ROUTES.demo} className="btn btn-ghost">
            {DEMO_LABEL}
          </Link>
        </div>
        {note ? <p className={styles.note}>{note}</p> : null}
      </div>
    </section>
  );
}
