import { runRequest } from '@kitstak/db/request-pool';
import { getModuleAccess } from '@kitstak/entitlements';
import { catalogCoverage } from '@kitstak/db/native-catalog';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { catalogKinds, listCatalog, writeCatalog } from '@kitstak/db/catalog';
import { ForbiddenPage } from '@/features/access/forbidden-page';
import { db } from '@/server/db';
import { portalAllows } from '@/server/portal-permissions';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { requirePageSession } from '@/server/session';

const path = '/settings/organization/directory/catalog';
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
const fields = z.object({
  kind: z.enum(catalogKinds),
  code: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.-]{1,64}$/),
  name: z.string().trim().min(1).max(160),
  version: z.coerce.number().int().min(0),
  operation: z.enum(['save', 'archive', 'restore']),
});
async function save(form: FormData) {
  'use server';
  return runRequest(saveScoped)(form);
}
async function saveScoped(form: FormData) {
  const who = await actor();
  const input = fields.safeParse(Object.fromEntries(form));
  if (!input.success || form.get('org') !== who.orgId) redirect(path + '?error=invalid');
  try {
    await writeCatalog(db, who, { ...input.data, archived: input.data.operation === 'archive' });
  } catch {
    redirect(path + '?error=save');
  }
  revalidatePath(path);
  redirect(path + '?saved=1');
}
const native = {
  service: ['pulse', 'Pulse services'],
  department: ['crew', 'Crew people'],
  document: ['projects', 'Projects attachments'],
} as const;
async function Coverage({
  kind,
  who,
}: {
  kind: (typeof catalogKinds)[number];
  who: Awaited<ReturnType<typeof actor>>;
}) {
  const [app, label] = native[kind];
  const access = await getModuleAccess(db, who.orgId, app, app + '.app').catch(() => null);
  if (access === 'locked') return null;
  const counts = access && (await catalogCoverage(db, who, kind).catch(() => null));
  if (!counts) return <p role="status">{label} counts are unavailable.</p>;
  return (
    <div className="rounded-lg border border-border px-4 py-3 text-sm">
      <strong>{label}</strong>
      <p>
        {counts.total} total · {counts.unassigned} without a code · {counts.archived} with an archived code
      </p>
      {counts.unassigned + counts.archived > 0 && (
        <p>Review these records in {label.split(' ')[0]}. Assign a code only after confirming the match.</p>
      )}
    </div>
  );
}
const style = 'rounded-lg border border-border px-3 py-2 bg-transparent';
export default async function Catalog({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const who = await reader();
  if (!who) return <ForbiddenPage />;
  const params = await searchParams;
  const records = await listCatalog(db, who).catch(() => null);
  return (
    <section className="grid gap-5 text-fg">
      <Link href="/settings/organization/directory">Back to shared directory</Link>
      <h1 className="text-2xl font-semibold">Organization catalog</h1>
      <p>
        Only owners and admins manage this list. A code stays reserved when archived. Keep rates and payroll
        in their apps. Use a reference and a title for documents. Files and their access rules stay in the
        original app.
      </p>
      {params.error ? (
        <p role="alert">Unable to save. Check the code and refresh before trying again.</p>
      ) : params.saved ? (
        <p role="status">Saved.</p>
      ) : null}
      {records === null ? (
        <p role="alert">The catalog is unavailable. Try again later.</p>
      ) : (
        catalogKinds.map((kind) => (
          <section key={kind} className="grid gap-3">
            <h2 className="text-lg font-semibold">
              {{ service: 'Services', department: 'Departments', document: 'Document references' }[kind]}
            </h2>
            <Coverage kind={kind} who={who} />
            {[...records.filter((row) => row.kind === kind), null].map((row) => (
              <form key={row?.id ?? 'new'} action={save} className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="org" value={who.orgId} />
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="version" value={row?.version ?? 0} />
                <label>
                  Code
                  <input
                    className={' block ' + style}
                    name="code"
                    maxLength={64}
                    pattern={'[A-Za-z0-9][A-Za-z0-9_.\\-]*'}
                    required
                    readOnly={!!row}
                    defaultValue={row?.code}
                  />
                </label>
                <label>
                  Name
                  <input
                    className={' block ' + style}
                    name="name"
                    maxLength={160}
                    required
                    readOnly={row?.archived}
                    defaultValue={row?.name}
                  />
                </label>
                {row?.archived ? (
                  <>
                    <span>Archived</span>
                    <button className={style} name="operation" value="restore">
                      Restore
                    </button>
                  </>
                ) : (
                  <>
                    <button className={style} name="operation" value="save">
                      {row ? 'Save changes' : 'Add ' + kind}
                    </button>
                    {row ? (
                      <button className={style} name="operation" value="archive">
                        Archive
                      </button>
                    ) : null}
                  </>
                )}
              </form>
            ))}
          </section>
        ))
      )}
    </section>
  );
}
