import styles from './pulse-visuals.module.css';

/*
 * Official Pulse brand files, copied unchanged to public/brand. They are always referenced as files.
 * The mark is never redrawn here.
 */
const PULSE_LOGO_ON_LIGHT = '/brand/logos/kitstak-logo-pulse-on-light.svg';
const PULSE_LOGO_ON_DARK = '/brand/logos/kitstak-logo-pulse-on-dark.svg';

/** The lettered logo artboard is 1045 by 200: the Pulse icon, KITSTAK, a divider, then PULSE. */
const LOGO_RATIO = 1045 / 200;

interface PulseWordmarkProps {
  readonly height?: number;
  /** `auto` follows the theme. `inverse` is always the cream file, for a band that is navy in both. */
  readonly tone?: 'auto' | 'inverse';
}

/** The lettered Pulse logo: navy letters on light surfaces, cream letters on dark ones. */
export function PulseWordmark({ height = 40, tone = 'auto' }: PulseWordmarkProps) {
  const width = Math.round(height * LOGO_RATIO);
  if (tone === 'inverse') {
    return (
      <span className={styles.wordmark} style={{ width, height }}>
        <img src={PULSE_LOGO_ON_DARK} alt="KitStak Pulse" width={width} height={height} />
      </span>
    );
  }
  return (
    <span className={styles.wordmark} style={{ width, height }}>
      <img
        src={PULSE_LOGO_ON_LIGHT}
        alt="KitStak Pulse"
        width={width}
        height={height}
        className={styles.onLight}
      />
      <img
        src={PULSE_LOGO_ON_DARK}
        alt=""
        aria-hidden
        width={width}
        height={height}
        className={styles.onDark}
      />
    </span>
  );
}

/* ===== Cost and profit ===== */

interface SplitBarProps {
  /** Whole percents of revenue. They add up to 100. */
  readonly out: number;
  readonly profit: number;
  /** What the profit is, for the text alternative: "profit on jobs", "profit so far". */
  readonly what: string;
}

/**
 * The picture the page keeps coming back to: one bar for every dollar of revenue, split into
 * cost and profit. The same two colors and the same key every time it appears.
 */
export function SplitBar({ out, profit, what }: SplitBarProps) {
  return (
    <>
      <div
        className={styles.splitBar}
        role="img"
        aria-label={`Of every dollar of revenue, ${out} cents went to cost and ${profit} cents stayed as ${what}.`}
      >
        <span style={{ flexGrow: out }} data-part="out" />
        <span style={{ flexGrow: profit }} data-part="profit" />
      </div>
      <div className={styles.splitKey} aria-hidden>
        <span data-part="out">Cost {out}%</span>
        <span data-part="profit">Profit {profit}%</span>
      </div>
    </>
  );
}
