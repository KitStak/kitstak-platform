import type { AppId } from '../app-icon';
import { APP_SHOTS } from '../nav/app-shots';
import { BrowserShot } from '../shot/browser-shot';
import styles from './shot-band.module.css';

interface ShotBandProps {
  readonly app: AppId;
  readonly product: string;
  readonly title: string;
}

/** The real app, right under a product page's hero: one large screen with sample data. */
export function ShotBand({ app, product, title }: ShotBandProps) {
  const image = APP_SHOTS[app];
  if (!image) return null;
  return (
    <section className={styles.band} aria-labelledby={`${app}-screen-heading`}>
      <div className="container">
        <div className={styles.head}>
          <p className={styles.eyebrow}>The real app</p>
          <h2 id={`${app}-screen-heading`} className={styles.title}>
            {title}
          </h2>
        </div>
        <div className={styles.frame} data-reveal>
          <BrowserShot image={image} host={`${app}.kitstak.app`} product={product} />
        </div>
      </div>
    </section>
  );
}
