import { PRODUCT_IDS } from '../site-links';
import styles from './home.module.css';

/** What every visitor should know in one glance, under the hero. Every item is a plain fact about the product. */
const FACTS: readonly { readonly value: string; readonly label: string }[] = [
  { value: String(PRODUCT_IDS.length), label: 'apps on one stack' },
  { value: '1', label: 'database and one sign-in' },
  { value: '14', label: 'days free, no card' },
  { value: '5', label: 'questions to the right stack' },
];

export function ProofStrip() {
  return (
    <section className={styles.proof} aria-label="KitStak at a glance">
      <dl className={`container ${styles.proofList}`}>
        {FACTS.map((fact) => (
          <div key={fact.label} className={styles.proofItem}>
            <dt className={styles.proofLabel}>{fact.label}</dt>
            <dd className={`numeral ${styles.proofValue}`}>{fact.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
