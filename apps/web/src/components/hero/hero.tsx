import Link from 'next/link';
import { HERO_TRIAL_NOTE } from '@/lib/pricing';
import { DEMO_LABEL, ROUTES, START_LABEL, startFreeHref } from '../site-links';
import styles from './hero.module.css';

/** Home hero. The sample is a still of KitStak Pulse jobs, labeled as sample data. */
export function Hero() {
  return (
    <section id="top" className={styles.hero} aria-labelledby="hero-heading">
      <div className={`container ${styles.inner}`}>
        <div className={styles.copy}>
          <h1 id="hero-heading" className={styles.title}>
            Warehouse and job-profit software for 3PL, kitting and contract packaging
          </h1>
          <p className={styles.lead}>
            KitStak connects your clients, orders, inventory and billing in one system, so you can see what every job
            and every client earns. No re-keying between a CRM, a WMS and spreadsheets.
          </p>
          <div className={styles.actions}>
            <a href={startFreeHref()} className="btn btn-primary" data-testid="hero-start">
              {START_LABEL}
            </a>
            <Link href={ROUTES.demo} className="btn btn-ghost" data-testid="hero-help">
              {DEMO_LABEL}
            </Link>
          </div>
          <p className={styles.note} data-testid="hero-trial-note">
            {HERO_TRIAL_NOTE}
          </p>
        </div>
        <figure className={styles.shot}>
          <img
            src="/pulse/shots/jobs-desktop-light-1200.webp"
            alt="Sample job list in KitStak Pulse, with profit by job"
            width={1200}
            height={750}
          />
          <figcaption>Sample data. Jobs in KitStak Pulse.</figcaption>
        </figure>
      </div>
    </section>
  );
}
