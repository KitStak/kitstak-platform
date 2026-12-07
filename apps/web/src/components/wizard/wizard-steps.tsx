'use client';

import Link from 'next/link';
import {
  BUNDLE_OFF,
  MAX_PEOPLE,
  MAX_SEATS,
  MAX_WAREHOUSES,
  TRIAL_LINE,
  WMS_ORDERS_INCLUDED,
  extraPrice,
  listPrice,
  monthlyTerms,
  tierNote,
} from '@/lib/pricing';
import type { ProductId } from '@/lib/pricing';
import {
  BUSINESS_TYPES,
  CRM_BOARDS,
  PROJECT_TEMPLATES,
  PULSE_NEEDS,
  START_MODES,
  TEAM_SIZES,
  WMS_NEEDS,
  hasCrew,
  hasCrm,
  hasLedger,
  hasProjects,
  hasPulse,
  hasWms,
  toggleIn,
  withTeamSize,
} from '@/lib/stak';
import type { Option, StakAnswers } from '@/lib/stak';
import {
  FULL_STACK,
  ROUTES,
  STARTABLE_STACK,
  WALKTHROUGH_LABEL,
  availabilityLabel,
  isAppLive,
  toggleProduct,
} from '../site-links';
import type { ProductId } from '../site-links';
import { BillingToggle, Stepper } from '../stak/stak-parts';
import { AppIcon } from '../app-icon';
import { StakMark } from '../stak-mark';
import styles from './wizard.module.css';

export interface StepProps {
  readonly answers: StakAnswers;
  readonly update: (patch: Partial<StakAnswers>) => void;
}

/* ------------------------------------------------------------------ Shared controls */

interface TileGroupProps<T extends string> {
  readonly legend: string;
  readonly options: readonly Option<T>[];
  readonly value: T | null;
  readonly onChange: (value: T) => void;
  readonly columns?: 2 | 3 | 4;
}

/** Single choice as large tiles. A native radio group, so arrow keys work. */
function TileGroup<T extends string>({ legend, options, value, onChange, columns = 2 }: TileGroupProps<T>) {
  return (
    <fieldset className={styles.group}>
      <legend>{legend}</legend>
      <div className={styles.tiles} data-columns={columns}>
        {options.map((option) => (
          <label
            key={option.value}
            className={styles.tile}
            data-checked={option.value === value || undefined}
          >
            <input
              type="radio"
              name={legend}
              className="visually-hidden"
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span className={styles.tileLabel}>{option.label}</span>
            <span className={styles.tileNote}>{option.note}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface ChipGroupProps {
  readonly legend: string;
  readonly hint: string;
  readonly options: readonly Option<string>[];
  readonly values: readonly string[];
  readonly onToggle: (value: string) => void;
}

/** Multiple choice as tiles with a tick. */
function ChipGroup({ legend, hint, options, values, onToggle }: ChipGroupProps) {
  return (
    <fieldset className={styles.group}>
      <legend>
        {legend} <span className={styles.optional}>{hint}</span>
      </legend>
      <div className={styles.tiles} data-columns={2}>
        {options.map((option) => {
          const isChecked = values.includes(option.value);
          return (
            <label
              key={option.value}
              className={styles.tile}
              data-checked={isChecked || undefined}
              data-multi
            >
              <input
                type="checkbox"
                className="visually-hidden"
                checked={isChecked}
                onChange={() => onToggle(option.value)}
              />
              <span className={styles.tick} aria-hidden>
                <svg viewBox="0 0 16 16" width="12" height="12">
                  <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.4" />
                </svg>
              </span>
              <span className={styles.tileLabel}>{option.label}</span>
              <span className={styles.tileNote}>{option.note}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/* ------------------------------------------------------------------ 1. Stack */

const PRODUCTS: readonly { readonly value: ProductId; readonly label: string; readonly note: string }[] = [
  { value: 'wms', label: 'KitStak WMS', note: 'Receiving, inventory, picking, packing and shipping.' },
  { value: 'crm', label: 'KitStak CRM', note: 'Leads, deals, accounts and follow-ups on boards.' },
  {
    value: 'projects',
    label: 'KitStak Projects',
    note: 'Tasks, timelines and workload, linked to deals and orders.',
  },
  {
    value: 'pulse',
    label: 'KitStak Pulse',
    note: 'Profit by job, client and extra service, from what you log each day.',
  },
  {
    value: 'crew',
    label: 'KitStak Crew',
    note: 'Shifts, a time clock, attendance and a labor plan for the floor.',
  },
  {
    value: 'ledger',
    label: 'KitStak Ledger',
    note: 'Invoices, collections, bills and one month-end close.',
  },
];

/** A product whose app is not open yet: shown in its place, labeled, with no box to tick. */
function ComingSoonRow({ product }: { readonly product: (typeof PRODUCTS)[number] }) {
  return (
    <div className={styles.stack} data-soon>
      <AppIcon app={product.value} size={64} className={styles.stackGlyph} />
      <span className={styles.stackText}>
        <span className={styles.stackLabel}>
          {product.label}
          <span className={styles.soon}>{availabilityLabel(product.value)}</span>
        </span>
        <span className={styles.tileNote}>{product.note}</span>
      </span>
      <Link href={ROUTES.demo} className={styles.soonLink}>
        {WALKTHROUGH_LABEL}
      </Link>
    </div>
  );
}

export function StackStep({ answers, update }: StepProps) {
  // "The whole stack" is every product that can be set up today.
  const hasAllApps = STARTABLE_STACK.length === FULL_STACK.length;
  const isEverything = answers.products.length === STARTABLE_STACK.length;
  const isPartial = answers.products.length > 0 && !isEverything;
  return (
    <fieldset className={styles.group}>
      <legend className="visually-hidden">Products</legend>
      <div className={styles.stacks}>
        <label className={styles.stack} data-checked={isEverything || undefined}>
          <input
            type="checkbox"
            className="visually-hidden"
            checked={isEverything}
            ref={(input) => {
              if (input) input.indeterminate = isPartial;
            }}
            onChange={() => update({ products: isEverything ? [] : STARTABLE_STACK })}
          />
          <span className={styles.stackGlyph}>
            <StakMark lit="both" size={44} />
          </span>
          <span className={styles.stackText}>
            <span className={styles.stackLabel}>
              {hasAllApps ? 'The whole stack' : 'Everything open today'}
              <span className={styles.badge}>Save {BUNDLE_OFF}</span>
            </span>
            <span className={styles.tileNote}>
              {hasAllApps
                ? 'Sales, the warehouse, the work, the profit, the people and the money, with one sign-in.'
                : 'Sales, the warehouse and the work between them, with one sign-in.'}
            </span>
          </span>
          <span className={styles.radio} data-multi aria-hidden />
        </label>
        {PRODUCTS.map((product) => {
          if (!isAppLive(product.value)) return <ComingSoonRow key={product.value} product={product} />;
          const isChecked = answers.products.includes(product.value);
          return (
            <label key={product.value} className={styles.stack} data-checked={isChecked || undefined}>
              <input
                type="checkbox"
                className="visually-hidden"
                checked={isChecked}
                onChange={() => update({ products: toggleProduct(answers.products, product.value) })}
              />
              <AppIcon app={product.value} size={64} className={styles.stackGlyph} />
              <span className={styles.stackText}>
                <span className={styles.stackLabel}>{product.label}</span>
                <span className={styles.tileNote}>{product.note}</span>
              </span>
              <span className={styles.radio} data-multi aria-hidden />
            </label>
          );
        })}
      </div>
      <p className={styles.reassure}>
        Pick one or more. With two or more you save {BUNDLE_OFF} on every app but your largest. You can add the rest later, and
        your team and customers carry over.
      </p>
    </fieldset>
  );
}

/* ------------------------------------------------------------------ 2. Business */

export function BusinessStep({ answers, update }: StepProps) {
  return (
    <>
      <TileGroup
        legend="What kind of business are you?"
        options={BUSINESS_TYPES}
        value={answers.businessType}
        onChange={(businessType) => update({ businessType })}
      />
      <TileGroup
        legend="How big is your team?"
        options={TEAM_SIZES}
        value={answers.teamSize}
        onChange={(teamSize) => update(withTeamSize(answers, teamSize))}
        columns={4}
      />
    </>
  );
}

/* ------------------------------------------------------------------ 3. Shape */

/**
 * The price of an app in one line, from the catalog: "From $49 a month for up to 5 users. Then $6
 * per extra user." The WMS: "$1,329 per warehouse a month. 10,000 orders a month included with each
 * warehouse."
 */
function priceLine(product: ProductId): string {
  const extra = extraPrice(product);
  if (extra) return `From ${listPrice(product)} ${monthlyTerms(product)}. Then ${extra}.`;
  return `${listPrice(product)} ${monthlyTerms(product)}. ${WMS_ORDERS_INCLUDED}.`;
}

/** "18 users: Team tier plus 3 extra users." The tier a count lands on, or nothing for the WMS. */
function tierLine(product: ProductId, count: number, one: string, many: string): string {
  const note = tierNote(product, count);
  return note ? `${count} ${count === 1 ? one : many}: ${note}.` : '';
}

/** The apps priced per user, in the order the steps show them. They share one user count. */
const PER_USER: readonly { readonly id: ProductId; readonly name: string; readonly has: (answers: StakAnswers) => boolean }[] = [
  { id: 'crm', name: 'the CRM', has: hasCrm },
  { id: 'projects', name: 'Projects', has: hasProjects },
  { id: 'pulse', name: 'Pulse', has: hasPulse },
  { id: 'ledger', name: 'Ledger', has: hasLedger },
];

/** True when this app's section is the first one priced per user, so it holds the one user count. */
function holdsSeats(answers: StakAnswers, product: ProductId): boolean {
  return PER_USER.find((app) => app.has(answers))?.id === product;
}

/** One user count for the apps priced per user: the CRM, Projects, Pulse and Ledger share a sign-in. */
function SeatsQuantity({ answers, update }: StepProps) {
  const apps = PER_USER.filter((app) => app.has(answers));
  const list = apps.map((app) => app.name).join(' or ');
  return (
    <div className={styles.quantity}>
      <span>
        <span className={styles.quantityName}>How many people will use it?</span>
        <span className={styles.tileNote}>
          Anyone who signs in to {list}. {tierLine(apps[0]?.id ?? 'crm', answers.seats, 'user', 'users')}
        </span>
      </span>
      <Stepper
        label="people"
        value={answers.seats}
        max={MAX_SEATS}
        onChange={(seats) => update({ seats })}
      />
    </div>
  );
}

export function ShapeStep({ answers, update }: StepProps) {
  return (
    <>
      {hasWms(answers) ? (
        <section className={styles.product} aria-label="Warehouse">
          <h3 className={styles.productHead}>
            <AppIcon app="wms" size={38} /> Your warehouse
          </h3>
          <div className={styles.quantity}>
            <span>
              <span className={styles.quantityName}>How many warehouses?</span>
              <span className={styles.tileNote}>Buildings you hold stock in. Add more any time.</span>
            </span>
            <Stepper
              label="warehouses"
              value={answers.warehouses}
              max={MAX_WAREHOUSES}
              onChange={(warehouses) => update({ warehouses })}
            />
          </div>
          <p className={styles.reassure}>{priceLine('wms')}</p>
          <ChipGroup
            legend="What do you need working first?"
            hint="Pick any. It all comes included."
            options={WMS_NEEDS}
            values={answers.wmsNeeds}
            onToggle={(value) => update({ wmsNeeds: toggleIn(answers.wmsNeeds, value) })}
          />
        </section>
      ) : null}

      {hasCrm(answers) ? (
        <section className={styles.product} aria-label="CRM">
          <h3 className={styles.productHead}>
            <AppIcon app="crm" size={38} /> Your CRM
          </h3>
          <SeatsQuantity answers={answers} update={update} />
          <p className={styles.reassure}>{priceLine('crm')}</p>
          <ChipGroup
            legend="Which boards do you want on day one?"
            hint="Pick any. You can add the rest later."
            options={CRM_BOARDS}
            values={answers.crmBoards}
            onToggle={(value) => update({ crmBoards: toggleIn(answers.crmBoards, value) })}
          />
        </section>
      ) : null}

      {hasProjects(answers) ? (
        <section className={styles.product} aria-label="Projects">
          <h3 className={styles.productHead}>
            <AppIcon app="projects" size={38} /> Your projects
          </h3>
          {holdsSeats(answers, 'projects') ? <SeatsQuantity answers={answers} update={update} /> : null}
          <p className={styles.reassure}>{priceLine('projects')}</p>
          <ChipGroup
            legend="Which templates should we start from?"
            hint="Pick any. Each one comes with its tasks, dates and rules."
            options={PROJECT_TEMPLATES}
            values={answers.projectTemplates}
            onToggle={(value) => update({ projectTemplates: toggleIn(answers.projectTemplates, value) })}
          />
        </section>
      ) : null}

      {hasPulse(answers) ? (
        <section className={styles.product} aria-label="Pulse">
          <h3 className={styles.productHead}>
            <AppIcon app="pulse" size={38} /> Your jobs
          </h3>
          {holdsSeats(answers, 'pulse') ? <SeatsQuantity answers={answers} update={update} /> : null}
          <p className={styles.reassure}>{priceLine('pulse')}</p>
          <ChipGroup
            legend="What do you want to see first?"
            hint="Pick any. It all comes included."
            options={PULSE_NEEDS}
            values={answers.pulseNeeds}
            onToggle={(value) => update({ pulseNeeds: toggleIn(answers.pulseNeeds, value) })}
          />
        </section>
      ) : null}

      {hasCrew(answers) ? (
        <section className={styles.product} aria-label="Crew">
          <h3 className={styles.productHead}>
            <AppIcon app="crew" size={38} /> Your floor
          </h3>
          <div className={styles.quantity}>
            <span>
              <span className={styles.quantityName}>How many people on the floor?</span>
              <span className={styles.tileNote}>Everyone Crew schedules, temps included. They do not need a login.</span>
            </span>
            <Stepper
              label="people on the floor"
              value={answers.people}
              max={MAX_PEOPLE}
              onChange={(people) => update({ people })}
            />
          </div>
          <p className={styles.reassure}>
            {priceLine('crew')} {tierLine('crew', answers.people, 'person', 'people')} Add or remove people any time.
          </p>
        </section>
      ) : null}

      {hasLedger(answers) ? (
        <section className={styles.product} aria-label="Ledger">
          <h3 className={styles.productHead}>
            <AppIcon app="ledger" size={38} /> Your books
          </h3>
          {holdsSeats(answers, 'ledger') ? <SeatsQuantity answers={answers} update={update} /> : null}
          <p className={styles.reassure}>{priceLine('ledger')}</p>
        </section>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ 4. Launch */

export function LaunchStep({ answers, update }: StepProps) {
  return (
    <>
      <TileGroup
        legend="How do you want to start?"
        options={START_MODES}
        value={answers.startMode}
        onChange={(startMode) => update({ startMode })}
        columns={3}
      />

      <fieldset className={styles.group}>
        <legend>
          Want a hand? <span className={styles.optional}>Optional</span>
        </legend>
        <label className={styles.addon} data-checked={answers.guided || undefined}>
          <input
            type="checkbox"
            className="visually-hidden"
            checked={answers.guided}
            onChange={() => update({ guided: !answers.guided })}
          />
          <span className={styles.tick} aria-hidden>
            <svg viewBox="0 0 16 16" width="12" height="12">
              <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.4" />
            </svg>
          </span>
          <span>
            <span className={styles.tileLabel}>Guided setup with the founder</span>
            <span className={styles.tileNote}>
              A working session to map your floor or your pipeline and load your first data together. We note
              it on your account. To pick a time, write to the founder from the contact page.
            </span>
          </span>
        </label>
      </fieldset>

      <fieldset className={styles.group}>
        <legend>How would you like to pay?</legend>
        <BillingToggle value={answers.billing} onChange={(billing) => update({ billing })} />
        <p className={styles.reassure}>{TRIAL_LINE} You can switch between monthly and yearly later.</p>
      </fieldset>
    </>
  );
}
