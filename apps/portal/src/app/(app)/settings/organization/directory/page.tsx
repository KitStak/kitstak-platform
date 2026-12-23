import { runRequest } from '@kitstak/db/request-pool';
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  addSharedCustomer,
  saveSharedEntry,
  sharedDirectory,
  type DirectoryChange,
} from '@kitstak/db/shared-directory';
import { ForbiddenPage } from '@/features/access/forbidden-page';
import { db } from '@/server/db';
import { portalAllows } from '@/server/portal-permissions';
import { listUserOrgs, resolveActiveOrg } from '@/server/orgs';
import { requirePageSession } from '@/server/session';

const path = '/settings/organization/directory';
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
const text = z.string().trim().max(200);
const base = z.object({
  sourceKey: z.uuid(),
  version: z.coerce.number().int().min(0),
  owner: z.object({ kind: z.enum(['customer', 'vendor', 'facility']), id: z.uuid() }),
  archive: z.boolean(),
});
const change = z.discriminatedUnion('kind', [
  base.extend({
    kind: z.literal('contact'),
    name: text.min(1),
    email: z.union([z.literal(''), z.email().max(320)]),
    phone: text,
  }),
  base.extend({
    kind: z.literal('address'),
    purpose: z.enum(['billing', 'shipping', 'remittance', 'site']),
    line1: text.min(1),
    line2: text,
    locality: text.min(1),
    region: text,
    postalCode: text,
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/),
  }),
]);

async function save(form: FormData) {
  'use server';
  return runRequest(saveScoped)(form);
}
async function saveScoped(form: FormData) {
  const who = await actor();
  const [kind, id] = String(form.get('owner')).split(':');
  const input = change.safeParse({
    ...Object.fromEntries(form),
    owner: { kind, id },
    archive: form.get('operation') === 'archive',
  });
  if (!input.success || form.get('org') !== who.orgId) redirect(path + '?error=invalid');
  try {
    await saveSharedEntry(db, who, input.data);
  } catch (error) {
    if (error instanceof Error && error.message === 'Directory access denied') notFound();
    const cause = error instanceof Error ? error.cause : undefined;
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
    if (
      code === '23505' ||
      code === '23514' ||
      (error instanceof Error &&
        [
          'Directory entry changed',
          'Inactive directory owner',
          'Select a customer or vendor',
          'Invalid archive',
        ].includes(error.message))
    )
      redirect(path + '?error=conflict');
    console.error('[portal] Directory save failed');
    redirect(path + '?error=unavailable');
  }
  revalidatePath(path);
  redirect(path + '?saved=1');
}

const newCustomer = z.object({
  name: text.min(1),
  contactName: text,
  email: z.union([z.literal(''), z.email().max(320)]),
  phone: z.string().trim().max(50),
});
async function addCustomer(form: FormData) {
  'use server';
  return runRequest(addCustomerScoped)(form);
}
async function addCustomerScoped(form: FormData) {
  const who = await actor();
  const input = newCustomer.safeParse(Object.fromEntries(form));
  if (!input.success || form.get('org') !== who.orgId) redirect(path + '?error=invalid');
  // The name is checked under a lock, so a unique violation here is the suggested code: another app
  // added a customer and took it first. A second try picks the next free code.
  const codeTaken = (error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined;
    return !!cause && typeof cause === 'object' && 'code' in cause && cause.code === '23505';
  };
  const add = () => addSharedCustomer(db, who, input.data);
  try {
    await add().catch((error: unknown) => (codeTaken(error) ? add() : Promise.reject(error)));
  } catch (error) {
    if (error instanceof Error && error.message === 'Directory access denied') notFound();
    if (error instanceof Error && error.message === 'Customer name in use')
      redirect(path + '?error=customer');
    if (error instanceof Error && error.message === 'Invalid customer') redirect(path + '?error=invalid');
    console.error('[portal] Customer add failed');
    redirect(path + '?error=unavailable');
  }
  revalidatePath(path);
  redirect(path + '?saved=1');
}

const control = 'mt-1 w-full rounded-lg border border-border bg-transparent px-3 py-2 text-fg';
export default async function Directory({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const allowed = await reader();
  if (!allowed) return <ForbiddenPage />;
  const who = allowed;
  const { owners, entries } = await sharedDirectory(db, who);
  const params = await searchParams;
  function editor(kind: 'contact' | 'address', row?: { snapshot: DirectoryChange; version: number }) {
    const entry = row?.snapshot;
    const contact = entry?.kind === 'contact' ? entry : undefined;
    const address = entry?.kind === 'address' ? entry : undefined;
    const options = owners.filter((o) => kind === 'address' || o.kind !== 'facility');
    const owner = entry && owners.find((o) => o.kind === entry.owner.kind && o.id === entry.owner.id);
    const title =
      contact?.name ??
      (address
        ? address.purpose + ' · ' + address.line1
        : kind === 'contact'
          ? 'Add a business contact'
          : 'Add a reusable address');
    const key = entry?.sourceKey ?? randomUUID();
    const field = (label: string, name: string, value?: string, required = false) => (
      <label>
        {label}
        <input
          className={control}
          name={name}
          defaultValue={value}
          required={required}
          maxLength={name === 'country' ? 2 : 200}
          type={name === 'email' ? 'email' : 'text'}
        />
      </label>
    );
    return (
      <details key={key} className="rounded-xl border border-border p-4">
        <summary className="cursor-pointer font-medium">
          {title}
          {owner ? ' · ' + owner.name : ''}
        </summary>
        <form action={save} className="mt-4 grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="org" value={who.orgId} />
          <input type="hidden" name="sourceKey" value={key} />
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="version" value={row?.version ?? 0} />
          {owner ? (
            <input type="hidden" name="owner" value={owner.kind + ':' + owner.id} />
          ) : (
            <label>
              Linked record
              <select name="owner" required className={control} defaultValue="">
                <option value="">Choose a record</option>
                {options.map((o) => (
                  <option key={o.kind + o.id} value={o.kind + ':' + o.id}>
                    {o.name} · {o.kind}
                  </option>
                ))}
              </select>
            </label>
          )}
          {kind === 'contact' ? (
            <>
              {field('Name', 'name', contact?.name, true)}
              {field('Business email', 'email', contact?.email)}
              {field('Business phone', 'phone', contact?.phone)}
            </>
          ) : (
            <>
              {address ? (
                <input type="hidden" name="purpose" value={address.purpose} />
              ) : (
                <label>
                  Purpose
                  <select className={control} name="purpose">
                    <option value="shipping">Shipping</option>
                    <option value="billing">Billing · customer</option>
                    <option value="remittance">Remittance · vendor</option>
                    <option value="site">Site · facility</option>
                  </select>
                </label>
              )}
              {field('Address', 'line1', address?.line1, true)}
              {field('Address line 2', 'line2', address?.line2)}
              {field('City or locality', 'locality', address?.locality, true)}
              {field('Region', 'region', address?.region)}
              {field('Postal code', 'postalCode', address?.postalCode)}
              {field('Country code (two letters)', 'country', address?.country, true)}
            </>
          )}
          <div className="flex gap-4 sm:col-span-2">
            <button className="rounded-lg bg-fg px-4 py-2 text-bg" type="submit">
              Save to directory
            </button>
            {entry && (
              <button type="submit" name="operation" value="archive">
                Archive
              </button>
            )}
          </div>
        </form>
      </details>
    );
  }
  return (
    <section className="grid gap-4 text-fg">
      <Link href="/settings/organization">Back to organization</Link>
      <h1 className="text-2xl font-semibold">Shared directory</h1>
      <Link href="/settings/organization/directory/catalog">
        Services, departments and document references
      </Link>
      <p>
        Owners and admins can see these business contacts and addresses. Only add information approved for
        sharing. Changes leave issued documents and previous shipments intact.
      </p>
      {params.error ? (
        <p role="alert">
          {params.error === 'unavailable'
            ? 'The directory is unavailable. Try again later.'
            : params.error === 'invalid'
              ? 'Check the fields and current organization.'
              : params.error === 'customer'
                ? 'A customer with this name already exists.'
                : 'Unable to save. Check the linked record and purpose. Refresh before editing an existing entry.'}
        </p>
      ) : params.saved ? (
        <p role="status">Saved.</p>
      ) : null}
      <details className="rounded-xl border border-border p-4">
        <summary className="cursor-pointer font-medium">Add a customer</summary>
        <p className="mt-2">
          Use this when no app that keeps customers is in your plan. The customer gets a code and is ready for
          every app that reads the shared list.
        </p>
        <form action={addCustomer} className="mt-4 grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="org" value={who.orgId} />
          <label>
            Customer name
            <input className={control} name="name" required maxLength={200} />
          </label>
          <label>
            Contact name
            <input className={control} name="contactName" maxLength={200} />
          </label>
          <label>
            Business email
            <input className={control} name="email" type="email" maxLength={320} />
          </label>
          <label>
            Business phone
            <input className={control} name="phone" maxLength={50} />
          </label>
          <div className="sm:col-span-2">
            <button className="rounded-lg bg-fg px-4 py-2 text-bg" type="submit">
              Add customer
            </button>
          </div>
        </form>
      </details>
      {owners.length ? (
        <>
          {owners.some((o) => o.kind !== 'facility') && editor('contact')}
          {editor('address')}
        </>
      ) : (
        <p>Add a customer first. Vendors and facilities come from the apps that keep them.</p>
      )}
      <h2 className="text-lg font-medium">Current entries · {entries.length}</h2>
      {entries.map((e) => editor(e.snapshot.kind, e))}
    </section>
  );
}
