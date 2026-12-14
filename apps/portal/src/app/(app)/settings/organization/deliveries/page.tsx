import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { pendingLedger, failedBills, recoverBill } from '@kitstak/db/delivery-operations';
import { db } from '@/server/db';
import { canManageDirectory } from '@/lib/org-permissions';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { requirePageSession } from '@/server/session';

const path = '/settings/organization/deliveries';
async function actor() {
  const session = await requirePageSession(path);
  const org = await resolveActiveOrg(session, await listUserOrgs(session.user.id));
  if (!org || !canManageDirectory(org.roleString)) notFound();
  return { orgId: org.id, userId: session.user.id };
}
async function retry(form: FormData) {
  'use server';
  const who = await actor();
  const input = z
    .object({ org: z.uuid(), id: z.uuid(), parked: z.string().min(1).max(64) })
    .safeParse(Object.fromEntries(form));
  if (!input.success || input.data.org !== who.orgId) notFound();
  const ok = await recoverBill(db, who, input.data.id, input.data.parked).catch(() => false);
  revalidatePath(path);
  redirect(path + (ok ? '?queued=1' : '?error=1'));
}
export default async function Deliveries({
  searchParams,
}: {
  searchParams: Promise<{ queued?: string; error?: string }>;
}) {
  const who = await actor(),
    params = await searchParams;
  const pending = await pendingLedger(db, who).catch(() => null);
  const failed = await failedBills(db, who).catch(() => null);
  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6">
      <Link className="underline" href="/settings/organization">
        Organization
      </Link>
      <h1 className="text-2xl font-semibold">Bill and quote deliveries</h1>
      <p>
        Resolve the cause before retrying. Ledger checks access again when it collects the event. Later
        changes to the same bill wait for this delivery. Open the linked estimate in Ledger and select Record
        CRM approval.
      </p>
      <section className="rounded-lg border p-4 space-y-2">
        <h2 className="font-semibold">Waiting for Ledger</h2>
        {!pending ? (
          <p role="alert">Queue counts are unavailable.</p>
        ) : pending.length === 0 ? (
          <p>No pending deliveries.</p>
        ) : (
          pending.map((row) => (
            <p key={row.source}>
              {row.source === 'crm' ? 'CRM quotes' : 'WMS bills'} · {row.waiting} waiting · {row.delayed}{' '}
              scheduled for later
            </p>
          ))
        )}
      </section>
      <h2 className="font-semibold">Parked deliveries</h2>
      {params.queued && <p role="status">Queued for Ledger.</p>}
      {params.error && <p role="alert">Could not retry. Refresh and check the current status.</p>}
      {!failed ? (
        <p role="alert">Could not load deliveries.</p>
      ) : failed.length === 0 ? (
        <p>No parked deliveries.</p>
      ) : (
        failed.map((row) => (
          <article className="rounded-lg border p-4 space-y-2" key={row.id}>
            <h2 className="font-semibold">{row.kind}</h2>
            <p className="break-all">{row.id}</p>
            <p>
              {row.parked} · Attempts {row.attempts}
            </p>
            {row.reason === 'handler_failed' ? (
              <form action={retry}>
                <input type="hidden" name="org" value={who.orgId} />
                <input type="hidden" name="id" value={row.id} />
                <input type="hidden" name="parked" value={row.parked} />
                <button className="rounded-lg border px-3 py-2" type="submit">
                  Retry failed delivery
                </button>
              </form>
            ) : (
              <p>Invalid event. Contact support with the event ID.</p>
            )}
          </article>
        ))
      )}
    </main>
  );
}
