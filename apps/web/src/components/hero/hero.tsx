import Link from 'next/link';
import { HERO_TRIAL_NOTE } from '@/lib/pricing';
import { DEMO_LABEL, ROUTES, START_LABEL, startFreeHref } from '../site-links';
import styles from './hero.module.css';

/** Home hero. The sample is a still of KitStak Pulse jobs, labeled as sample data. */
export function Hero() {
  return (
    <section id="top" className={styles.hero} aria-labelledby="hero-heading">
      <div className="container">
        <div className={styles.stage}>
          <div className={styles.copy}>
            <h1 id="hero-heading" className={styles.title}>
              Your everyday business suite
            </h1>
            <span className={styles.rule} aria-hidden="true" />
            <p className={styles.lead}>
              Customers and sales, projects, inventory, job profit, people and finances in one system, for growing
              businesses.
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
          <div className={styles.wave} aria-hidden="true">
            <picture>
              <source srcSet="/images/hero-wave.webp" type="image/webp" />
              <img
                src="/images/hero-wave.jpg"
                alt=""
                width={1280}
                height={720}
                decoding="async"
                fetchPriority="low"
              />
            </picture>
          </div>
        </div>
        <figure className={styles.shot}>
          <div className={styles.frame}>
            <img
              src="/pulse/shots/jobs-desktop-light-1200.webp"
              alt="Sample job list in KitStak Pulse, with profit by job"
              width={1200}
              height={693}
            />
          </div>
        </figure>
      </div>
    </section>
  );
}
