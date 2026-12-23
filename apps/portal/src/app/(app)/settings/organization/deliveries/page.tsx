import { runRequest } from '@kitstak/db/request-pool';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { feedActivity, pendingDeliveries, failedDeliveries } from '@kitstak/db/delivery-operations';
import { ForbiddenPage } from '@/features/access/forbidden-page';
import { db } from '@/server/db';
import { portalAllows } from '@/server/portal-permissions';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { requirePageSession } from '@/server/session';

import { inboxes, retryDelivery } from '@/server/delivery-retry';
const path = '/settings/organization/deliveries';
/** The person and their organization, or null when their role does not include this page. */
async function reader() {
  const session = await requirePageSession(path);
  const org = await resolveActiveOrg(session, await listUserOrgs(session.user.id));
  if (!org || !(await portalAllows(org, session.user.id, 'core.org.update'))) return null;
  return { orgId: org.id, userId: session.user.id };
}
/** For a save: refused outright, there is no page to explain it on. */
async function actor() {
  return (await reader()) ?? notFound();
}
async function retry(form: FormData) {
  'use server';
  return runRequest(retryScoped)(form);
}
async function retryScoped(form: FormData) {
  const who = await actor();
  const ok = await retryDelivery(db, who, form);
  if (ok === null) notFound();
  revalidatePath(path);
  redirect(path + (ok ? '?queued=1' : '?error=1'));
}
async function dismiss(form: FormData) {
  'use server';
  return runRequest(dismissScoped)(form);
}
async function dismissScoped(form: FormData) {
  const who = await actor();
  const ok = await retryDelivery(db, who, form, 'dismiss');
  if (ok === null) notFound();
  revalidatePath(path);
  redirect(path + (ok ? '?dismissed=1' : '?error=1'));
}
export default async function Deliveries({
  searchParams,
}: {
  searchParams: Promise<{ queued?: string; dismissed?: string; error?: string }>;
}) {
  const who = await reader();
  if (!who) return <ForbiddenPage />;
  const params = await searchParams;
  const feeds = await feedActivity(db, who).catch(() => null);
  const pending = await pendingDeliveries(db, who).catch(() => null);
  const legacy = await Promise.all(
    inboxes.map(async (provider) => ({
      consumer: provider.consumer,
      rows: await provider.list(db, who).catch(() => null),
    })),
  );
  const failed = await failedDeliveries(db, who).catch(() => null);
  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6">
      <Link className="underline" href="/settings/organization">
        Organization
      </Link>
      <h1 className="text-2xl font-semibold">App deliveries</h1>
      <p>
        Resolve the cause before retrying. A retry queues the event for the named app only. For a CRM
        approval, open the linked estimate in Ledger and select Record CRM approval. Dismiss closes a delivery
        without running it: use it when the work was done another way or is no longer wanted. Each retry and
        dismissal is recorded with your name.
      </p>
      <section className="rounded-lg border p-4 space-y-2">
        <h2 className="font-semibold">Pending deliveries</h2>
        {!pending ? (
          <p role="alert">Queue counts are unavailable.</p>
        ) : pending.length === 0 ? (
          <p>No pending deliveries.</p>
        ) : (
          pending.map((row) => (
            <p key={row.source + ':' + row.consumer}>
              {row.source} → {row.consumer} · {row.waiting} waiting · {row.delayed} scheduled for later
            </p>
          ))
        )}
      </section>
      {feeds && feeds.length > 0 && (
        <section className="rounded-lg border p-4 space-y-2">
          <h2 className="font-semibold">Latest source changes</h2>
          <p>
            Recorded changes to shared data, in UTC. These times show when the source changed. Downstream
            syncs may run later.
          </p>
          {feeds.map((row) => (
            <p key={row.source + ':' + row.consumer}>
              {row.source} → {row.consumer} · {row.updated}
            </p>
          ))}
        </section>
      )}
      <h2 className="font-semibold">Parked deliveries</h2>
      {params.queued && <p role="status">Delivery queued for retry.</p>}
      {params.dismissed && <p role="status">Delivery dismissed.</p>}
      {params.error && (
        <p role="alert">Could not change the delivery. Refresh and check the current status.</p>
      )}
      {!failed ? (
        <p role="alert">Could not load deliveries.</p>
      ) : failed.length === 0 && legacy.every(({ rows }) => rows?.length === 0) ? (
        <p>No parked deliveries.</p>
      ) : (
        failed.map((row) => (
          <article className="rounded-lg border p-4 space-y-2" key={row.id + ':' + row.consumer}>
            <h2 className="font-semibold break-words">
              {row.kind} · {row.consumer}
            </h2>
            <p className="break-all">{row.id}</p>
            <p>
              {row.parked} · Attempts {row.attempts}
            </p>
            {row.reason === 'handler_failed' ? (
              <form action={retry}>
                <input type="hidden" name="org" value={who.orgId} />
                <input type="hidden" name="id" value={row.id} />
                <input type="hidden" name="consumer" value={row.consumer} />
                <input type="hidden" name="parked" value={row.parked} />
                <button className="rounded-lg border px-3 py-2" type="submit">
                  Retry delivery to {row.consumer}
                </button>
              </form>
            ) : (
              <p>This event cannot be retried. Contact support with the event ID, or dismiss it.</p>
            )}
            <form action={dismiss}>
              <input type="hidden" name="org" value={who.orgId} />
              <input type="hidden" name="id" value={row.id} />
              <input type="hidden" name="consumer" value={row.consumer} />
              <input type="hidden" name="parked" value={row.parked} />
              <button className="rounded-lg border px-3 py-2" type="submit">
                Dismiss delivery to {row.consumer}
              </button>
            </form>
          </article>
        ))
      )}
      {legacy.map(({ consumer, rows }) =>
        !rows ? (
          <p key={consumer} role="alert">
            Could not load the {consumer} inbox.
          </p>
        ) : (
          rows.map((row) => (
            <article key={consumer + row.id} className="rounded-lg border p-4 space-y-2">
              <h2 className="font-semibold break-words">
                {row.kind} · {consumer} inbox
              </h2>
              <p className="break-all">{row.id}</p>
              <p>
                Created {row.created} · Attempts {row.attempts}
              </p>
              {row.blocked ? (
                <p>A newer delivery is pending for this record. Refresh after it finishes.</p>
              ) : (
                <form action={retry}>
                  <input type="hidden" name="inbox" value="legacy" />
                  <input type="hidden" name="org" value={who.orgId} />
                  <input type="hidden" name="id" value={row.id} />
                  <input type="hidden" name="consumer" value={consumer} />
                  <input type="hidden" name="parked" value={row.generation} />
                  <button className="rounded-lg border px-3 py-2" type="submit">
                    Retry delivery to {consumer}
                  </button>
                </form>
              )}
              <form action={dismiss}>
                <input type="hidden" name="inbox" value="legacy" />
                <input type="hidden" name="org" value={who.orgId} />
                <input type="hidden" name="id" value={row.id} />
                <input type="hidden" name="consumer" value={consumer} />
                <input type="hidden" name="parked" value={row.generation} />
                <button className="rounded-lg border px-3 py-2" type="submit">
                  Dismiss delivery to {consumer}
                </button>
              </form>
            </article>
          ))
        ),
      )}
    </main>
  );
}
