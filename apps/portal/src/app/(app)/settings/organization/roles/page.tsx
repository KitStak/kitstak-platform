import { runRequest } from '@kitstak/db/request-pool';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { sql } from 'drizzle-orm';
import { loadAssignments, usesCoreRoles } from '@kitstak/db/member-roles';
import {
  effectivePermissions,
  getPermission,
  isSensitive,
  getTemplate,
  sodConflicts,
  templatesOf,
} from '@kitstak/permissions';
import { changeRole, editorContext, rolePath } from '@/server/role-editor';
import { ForbiddenPage } from '@/features/access/forbidden-page';
import { db } from '@/server/db';

async function save(form: FormData) {
  'use server';
  return runRequest(saveScoped)(form);
}
async function saveScoped(form: FormData) {
  const ok = await changeRole(form).catch(() => false);
  if (ok) revalidatePath(rolePath);
  redirect(rolePath + '?app=' + encodeURIComponent(String(form.get('app'))) + (ok ? '&saved=1' : '&error=1'));
}

const input = 'mt-1 block w-full rounded-lg border border-border-default bg-panel px-3 py-2 text-sm';
const button = 'rounded-lg bg-inverse px-4 py-2 text-sm font-semibold text-fg-inverse';
export default async function Roles({
  searchParams,
}: {
  searchParams: Promise<{ app?: string; saved?: string; error?: string }>;
}) {
  const ctx = await editorContext();
  // With Core roles off the page does not exist. With them on, it is the person's role that lacks it.
  if (!ctx) return usesCoreRoles('core') ? <ForbiddenPage /> : notFound();
  const { orgId, userId } = ctx;
  const params = await searchParams;
  const app = ctx.apps.find((name) => name === params.app) ?? 'core';
  const [people, custom, rows, assignments] = await Promise.all([
    db.execute<{ id: string; name: string }>(
      sql`select u.id,u.name from core.member m join core."user" u on m.user_id=u.id where m.organization_id=${orgId} and u.id<>${userId} and lower(m.role) !~ '(^|,)[[:space:]]*deactivated:' order by u.name`,
    ),
    db.execute<{ id: string; label: string }>(
      sql`select id,label from core.roles where org_id=${orgId} and app=${app} order by label`,
    ),
    db.execute<{
      id: string;
      target: string;
      label: string;
      template: string | null;
      name: string;
      scopes: Record<string, string[] | 'all'>;
    }>(sql`
      select m.id, m.user_id as target, r.label, m.template,u.name,m.scopes from core.member_roles m
      join core."user" u on u.id=m.user_id
      left join core.roles r on r.org_id=m.org_id and r.id=m.role_id and r.app=m.app
      where m.org_id=${orgId} and m.app=${app} order by u.name, m.created_at`),
    loadAssignments(db, { orgId, userId, app }),
  ]);
  const held = effectivePermissions({ assignments }, app);
  const templates = templatesOf(app).filter(
    (t) =>
      app !== 'core' &&
      !t.addOn &&
      !t.relation &&
      !t.id.endsWith('.owner') &&
      t.permissions.every((p) => held.has(p)),
  );
  const fields = (
    <>
      <input type="hidden" name="orgId" value={orgId} />
      <input type="hidden" name="app" value={app} />
    </>
  );
  return (
    <main className="mx-auto grid max-w-5xl gap-6">
      <header>
        <Link className="text-sm underline" href="/settings/organization">
          Organization
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">Role assignments</h1>
        <p className="mt-1 text-sm text-fg-secondary">
          People can hold several roles. Removing one leaves their other grants in place.
        </p>
      </header>
      <nav className="flex flex-wrap gap-2" aria-label="Application">
        {ctx.apps.map((name) => (
          <Link
            key={name}
            href={rolePath + '?app=' + name}
            aria-current={name === app ? 'page' : undefined}
            className={
              'rounded-lg border px-3 py-2 text-sm font-medium ' +
              (name === app ? 'bg-inverse text-fg-inverse' : 'border-border-default')
            }
          >
            {name === 'core'
              ? 'Portal'
              : name === 'crm' || name === 'wms'
                ? name.toUpperCase()
                : name[0]?.toUpperCase() + name.slice(1)}
          </Link>
        ))}
      </nav>
      {!ctx.freshSession ? (
        <p role="alert">Sign in again before changing roles.</p>
      ) : params.error ? (
        <p role="alert">The role change failed. Check your permissions and the current assignments.</p>
      ) : params.saved ? (
        <p role="status">Role change saved.</p>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section className="rounded-xl border border-border-default bg-panel p-5">
          <h2 className="font-semibold">Current roles</h2>
          {app === 'core' && (
            <p className="my-2 text-sm text-fg-secondary">
              Manage membership in Organization settings and billing managers in Billing.
            </p>
          )}
          {!rows.rows.length && <p className="py-4">No roles assigned.</p>}
          {rows.rows.map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-3 border-b border-border-default py-3 text-sm"
            >
              <div>
                <p className="font-medium">{row.name}</p>
                <p>{row.template ? getTemplate(row.template)?.label : row.label}</p>
                {Object.entries(row.scopes).map(([kind, ids]) => (
                  <p key={kind} className="break-all text-xs">
                    {kind} · {ids === 'all' ? 'All' : ids.join(', ') || 'None'}
                  </p>
                ))}
              </div>
              {row.target !== userId &&
                (!row.template ||
                  (app !== 'core' &&
                    row.template !== 'crew.linked_person' &&
                    !row.template.endsWith('.owner'))) && (
                  <form action={save}>
                    {fields}
                    <input type="hidden" name="id" value={row.id} />
                    <input type="hidden" name="userId" value={row.target} />
                    <button
                      disabled={!ctx.freshSession}
                      className="underline"
                      name="operation"
                      value="remove"
                    >
                      Remove
                    </button>
                  </form>
                )}
            </div>
          ))}
        </section>
        <aside className="space-y-4">
          <form action={save} className="grid gap-4 rounded-xl border border-border-default bg-panel p-5">
            {fields}
            <h2 className="font-semibold">Assign a role</h2>
            <label>
              Person
              <select name="userId" className={input} required defaultValue="">
                <option value="">Choose a person</option>
                {people.rows.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Role
              <select name="role" className={input} required defaultValue="">
                <option value="">Choose a role</option>
                {[...templates, ...custom.rows].map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.label}
                  </option>
                ))}
              </select>
            </label>
            {(app === 'wms'
              ? ['warehouse', 'client']
              : app === 'crew'
                ? ['site']
                : app === 'projects'
                  ? ['project']
                  : []
            ).map((key) => (
              <label key={key}>
                {key[0]?.toUpperCase() + key.slice(1)} scope
                <input className={input} name={key} required placeholder="Comma-separated IDs or all" />
              </label>
            ))}
            <button name="operation" value="assign" disabled={!ctx.freshSession} className={button}>
              Assign role
            </button>
          </form>
          <details className="rounded-xl border border-border-default bg-panel p-5">
            <summary className="cursor-pointer font-medium">Create a custom role</summary>
            <form action={save} className="mt-3 grid gap-3">
              {fields}
              <label>
                Role name
                <input name="label" required maxLength={80} className={input} />
              </label>
              {sodConflicts(held).map((pair) => (
                <p key={pair.id} className="text-sm text-fg-secondary">
                  {pair.warning}
                </p>
              ))}
              {[false, true].map((sensitive) => {
                const ids = [...held].filter((id) => isSensitive(id) === sensitive).sort();
                return (
                  ids.length > 0 && (
                    <fieldset key={String(sensitive)} className="max-h-72 space-y-2 overflow-auto">
                      <legend className="mb-2 text-sm font-medium">
                        {sensitive ? 'Sensitive permissions' : 'Permissions'}
                      </legend>
                      {sensitive && (
                        <p className="text-sm text-fg-secondary">
                          Only an owner or admin who signed in recently can grant these. Changes are audited.
                        </p>
                      )}
                      {ids.map((id) => (
                        <label key={id} className="flex gap-2 break-all text-sm">
                          <input type="checkbox" name="permission" value={id} />
                          {id}
                          {getPermission(id)?.unchecked && ' · not enforced yet'}
                        </label>
                      ))}
                    </fieldset>
                  )
                );
              })}
              <button className={button} disabled={!ctx.freshSession} name="operation" value="create">
                Create role
              </button>
            </form>
          </details>
        </aside>
      </div>
    </main>
  );
}
