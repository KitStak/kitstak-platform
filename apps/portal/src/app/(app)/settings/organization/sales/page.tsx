import { runRequest } from '@kitstak/db/request-pool';
import { salesEnabled, salesWorkflows, setSalesWorkflow } from '@kitstak/db/sales-workflows';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { membershipRoles } from '@/lib/org-permissions';
import { ForbiddenPage } from '@/features/access/forbidden-page';
import { db } from '@/server/db';
import { portalAllows } from '@/server/portal-permissions';
import { resolveActiveOrg } from '@/server/orgs';
import { requirePageSession } from '@/server/session';

const path = '/settings/organization/sales';
const labels = {
  'crm.quotes.projects': 'Approved CRM quote to Projects',
  'crm.wms.order_request': 'Won CRM deal to WMS shipment order',
};
/** The owner and their organization, or null when the role does not include this page. */
async function reader() {
  const session = await requirePageSession(path);
  const org = await resolveActiveOrg(session);
  if (
    !org ||
    !membershipRoles(org.roleString).includes('owner') ||
    !(await portalAllows(org, session.user.id, 'core.org.update'))
  )
    return null;
  return { org, user: session.user.id };
}
/** For a save: refused outright, there is no page to explain it on. */
async function actor() {
  return (await reader()) ?? notFound();
}
async function update(form: FormData) {
  'use server';
  return runRequest(async () => {
    const { org, user } = await actor();
    const data = z
      .object({ org: z.uuid(), capability: z.enum(salesWorkflows), enabled: z.enum(['yes', 'no']) })
      .safeParse(Object.fromEntries(form));
    if (!data.success || data.data.org !== org.id) notFound();
    await setSalesWorkflow(db, org.id, user, data.data.capability, data.data.enabled === 'yes');
    revalidatePath(path);
  })();
}

export default async function SalesWorkflows() {
  const who = await reader();
  if (!who) return <ForbiddenPage />;
  const { org } = who;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/settings/organization" className="text-sm underline">
        {org.name}
      </Link>
      <h1 className="text-2xl font-semibold text-fg">Sales workflows</h1>
      <p className="text-fg-secondary">
        Allow people to start work in another app. They still need access to both apps and must confirm each
        new record. Nothing is shipped or invoiced automatically.
      </p>
      {await Promise.all(
        salesWorkflows.map(async (capability) => {
          const enabled = await salesEnabled(db, org.id, capability);
          return (
            <form
              key={capability}
              action={update}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border-default bg-panel p-5"
            >
              <input type="hidden" name="org" value={org.id} />
              <input type="hidden" name="capability" value={capability} />
              <div>
                <h2 className="font-semibold">{labels[capability]}</h2>
                <p className="text-sm text-fg-muted">{enabled ? 'On' : 'Off'}</p>
              </div>
              <button
                name="enabled"
                value={enabled ? 'no' : 'yes'}
                className="rounded-lg border border-border-default px-4 py-2 text-sm font-medium"
              >
                {enabled ? 'Turn off' : 'Turn on'}
              </button>
            </form>
          );
        }),
      )}
    </div>
  );
}
