import { AppShot } from '../product/app-shot';
import { FLOW_SHOTS } from './flow-shots';
import styles from './flow-section.module.css';

export function FlowSection() {
  return (
    <section id="flow" className="section" aria-labelledby="flow-heading">
      <div className="container">
        <div className={styles.intro}>
          <h2 id="flow-heading" className="h2" data-reveal>
            One customer, seen by sales and delivery.
          </h2>
          <p className="lead" data-reveal style={{ '--reveal-delay': 120 } as React.CSSProperties}>
            The account your sales team keeps in CRM is the same account on the project that delivers the
            work. Stage, value, owner and contacts come along, so nobody re-keys them.
          </p>
        </div>
        <div className={styles.pair} data-reveal>
          <AppShot app="crm" product="KitStak CRM" slot={FLOW_SHOTS.crm} />
          <AppShot app="projects" product="KitStak Projects" slot={FLOW_SHOTS.projects} />
        </div>
      </div>
    </section>
  );
}
