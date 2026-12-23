import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { CalendarCheck, Lock } from 'lucide-react';
import { BILLING_POLICY, CATALOG, PRODUCT_IDS, formatDay, formatMoney } from '@kitstak/billing/catalog';
import { cancelWords } from '@kitstak/billing/plan-state';
import { getPlanState } from '@kitstak/billing/server';
import { requireBillingContext } from '@/server/billing/context';
import { appUrls } from '@/server/search/app-urls';
import { LinkButton, Notice } from '@/components/ui';
import { BackLink, BillingHeader, BillingMessage, TestModeBadge } from '@/features/billing/billing-chrome';
import { CancelFlow, type PauseOption } from '@/features/billing/cancel/cancel-flow';
import { ExportOffer } from '@/features/billing/export-offer';
import { addMonthsUtc } from '@/features/billing/format';

export const metadata: Metadata = { title: 'Cancel plan' };

const HOUR_MS = 60 * 60 * 1000;

/** Cancel and pause (SPEC 6.8). */
export default async function CancelPage() {
  const context = await requireBillingContext('/billing/cancel');
  const { rt, org, access, timeZone } = context;
  if (!access.canView) redirect('/billing');
  const state = await getPlanState(rt, org.id);
  const back = (
    <LinkButton href="/billing" size="xl">
      Back to Billing
    </LinkButton>
  );

  if (!access.canManage) {
    return (
      <BillingMessage
        icon={<Lock aria-hidden className="size-6" />}
        title="Only an owner or a billing manager can cancel the plan"
        actions={back}
      >
        {access.ownerName ? `Ask ${access.ownerName}.` : 'Ask your organization owner.'}
      </BillingMessage>
    );
  }
  if (state.phase === 'cancel_scheduled') redirect('/billing');
  if (!state.hasSubscription) {
    return state.phase === 'trial' && state.trial ? (
      <BillingMessage
        icon={<CalendarCheck aria-hidden className="size-6" />}
        title="There is nothing to cancel"
        actions={back}
      >
        You are on a free trial with no card on file. It ends by itself on{' '}
        {formatDay(state.trial.endsAt, timeZone)}. Nothing is charged and nothing is deleted.
      </BillingMessage>
    ) : (
      <BillingMessage
        icon={<CalendarCheck aria-hidden className="size-6" />}
        title="You have no paid plan to cancel"
        actions={back}
      >
        Nothing is being charged. Your data is safe.
      </BillingMessage>
    );
  }

  const endsAt = state.currentPeriodEnd;
  const monthly = state.selection.interval === 'monthly';
  // The same rule as `pausePlan`: the pause starts at the period end and ends 1 hour before the
  // renewal that many months later.
  const pauseOptions: PauseOption[] =
    monthly && state.phase === 'active' && !state.trial && endsAt
      ? CATALOG.pauseMonths.map((months) => ({
          months,
          startsLabel: formatDay(endsAt, timeZone),
          resumesLabel: formatDay(new Date(addMonthsUtc(endsAt, months).getTime() - HOUR_MS), timeZone),
        }))
      : [];
  // What pressing the button will do, in the words of the one rule (`cancelWords`): a plan in good
  // standing ends on the last paid day, a plan with a bill open ends today and the bill is dropped.
  const words = cancelWords(state, timeZone);

  return (
    <div className="flex max-w-[680px] flex-col gap-6">
      <div className="flex flex-col gap-3">
        <BackLink href="/billing">Billing</BackLink>
        <BillingHeader
          orgName={org.name}
          title="Cancel your plan"
          badges={<TestModeBadge mode={state.mode} />}
        />
      </div>

      <Notice tone={words.mode === 'now' ? 'warning' : 'info'} role="status" testId="cancel-what-happens">
        {words.notice}
        {words.detail ? <span className="mt-1 block font-normal">{words.detail}</span> : null}
        {words.instead ? (
          <span className="mt-1 block font-normal" data-testid="cancel-instead">
            {words.instead}
          </span>
        ) : null}
        {state.creditCents > 0 ? (
          <span className="mt-1 block font-normal" data-testid="cancel-credit">
            You have {formatMoney(state.creditCents)} credit. It stays on your account. If you come back, it
            comes off your first bill.
          </span>
        ) : null}
      </Notice>

      {/* The export, offered before the person decides (LIFE-04). Apps that still open only. */}
      <ExportOffer
        products={PRODUCT_IDS.filter(
          (id) => state.modules[id].inPlan && state.modules[id].access !== 'locked',
        )}
        appUrls={appUrls()}
        orgSlug={org.slug}
        lead="Nothing is deleted when your plan ends, and your apps stay open to read. You can also download everything now."
      />

      <CancelFlow
        pauseOptions={pauseOptions}
        // Removing an app is a plan change, and a plan with a bill open cannot be changed.
        canRemoveApp={words.mode !== 'now' && state.selection.products.length >= 2}
        confirmLabel={words.confirmLabel}
        endsNow={words.mode === 'now'}
      />

      {/* The refund rule, said before the person decides. The same words as on the pricing page. */}
      {state.trial || words.mode === 'now' ? null : (
        <p data-testid="cancel-refund-rule" className="text-sm text-fg-secondary">
          <span className="font-semibold text-fg">About refunds.</span> {BILLING_POLICY.refund}
        </p>
      )}
    </div>
  );
}
