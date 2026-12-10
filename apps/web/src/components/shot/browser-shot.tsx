import type { ShotImage } from '../nav/app-shots';
import styles from './browser-shot.module.css';

interface BrowserShotProps {
  readonly image: ShotImage;
  /** The address shown in the frame's bar: `wms.kitstak.app`. */
  readonly host: string;
  /** "KitStak WMS", for the caption. */
  readonly product: string;
  /** Load at once (above the fold) instead of lazily. */
  readonly eager?: boolean;
}

/** A real app screenshot in a simple browser frame, with the caption every real screen carries. */
export function BrowserShot({ image, host, product, eager = false }: BrowserShotProps) {
  return (
    <figure className={styles.shot}>
      <div className={styles.chrome} aria-hidden>
        <span />
        <span />
        <span />
        <span className={styles.url}>{host}</span>
      </div>
      <img
        src={image.src}
        alt={image.alt}
        width={image.width}
        height={image.height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
      />
      <figcaption>
        <strong>{image.caption}.</strong> A real {product} screen with sample data.
      </figcaption>
    </figure>
  );
}
