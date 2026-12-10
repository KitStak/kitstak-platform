import Link from 'next/link';
import { TRIAL_LINE } from '@/lib/pricing';
import { HELP_LABEL, ROUTES, START_LABEL, startFreeHref } from '../site-links';
import { HeroLoop } from './hero-loop';
import styles from './hero.module.css';

/** The home hero: the headline on the left, a recording of the live apps on the right. */
export function Hero() {
  return (
    <section id="top" className={styles.hero} aria-labelledby="hero-heading">
      <div className={`container ${styles.inner}`}>
        <div className={styles.copy}>
          <h1 id="hero-heading" className={styles.title}>
            Put the whole operation on <span className={styles.accent}>one stack.</span>
          </h1>
          <p className={styles.lead}>
            KitStak runs your customers, your warehouse, your projects and your job profit with one sign-in.
            The deal your team closes is the order your floor picks, the project that delivers it and the job
            you see the profit on.
          </p>
          <div className={styles.actions}>
            <a href={startFreeHref()} className="btn btn-primary" data-testid="hero-start">
              {START_LABEL}{' '}
              <span className="btn-arrow" aria-hidden>
                →
              </span>
            </a>
            <Link href={ROUTES.getStarted} className="btn btn-ghost-inverse" data-testid="hero-help">
              {HELP_LABEL}
            </Link>
          </div>
          {/* What "Start free" means, right under the button. The number comes from the one catalog. */}
          <p className={styles.note} data-testid="hero-trial-note">
            {TRIAL_LINE}
          </p>
        </div>
        <HeroLoop />
      </div>
    </section>
  );
}
