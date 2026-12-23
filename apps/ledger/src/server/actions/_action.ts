/**
 * Server action plumbing (NOT a 'use server' file). Every action in src/server/actions/*.ts:
 *
 *   export async function claimLedgerAction() {
 *     return runAction(z.object({}), {}, (_data, ctx) => claimLedger(ctx), { permission: 'claim' });
 *   }
 *
 * runAction: zod validates the input, resolves the signed in context and the plan gate,
 * calls the domain function (which checks rights), turns DomainErrors into a typed failure and
 * revalidates the app layout so server components refresh. Actions never throw to the client.
 */
import 'server-only';
import { requirePermission as checkPermission, type Permission } from '@/server/request-permission';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { withOrg } from '@/server/db/scope';
import { asDomainError } from '@/server/domain/posting';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { kickSync } from '@/server/domain/sync-worker';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError, type ErrorCode } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { auditDenied, requireActionContext } from '@/server/session';

export interface ActionError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export type ActionResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ActionError };

export interface RunActionOptions {
  readonly permission: Permission;
  /** Revalidate the whole app layout after success (default true). */
  readonly revalidate?: boolean;
  /**
   * Marks an action that changes no business data (a lookup). It passes the plan gate in view only
   * (billing SPEC 9.4). Every other action is refused in view only with code `plan.read_only`.
   */
  readonly read?: boolean;
}

function zodFields(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

export function toActionError(error: unknown): ActionError {
  const mapped = asDomainError(error);
  if (isDomainError(mapped)) return { code: mapped.code, message: mapped.message, fields: mapped.fields };
  if (mapped instanceof z.ZodError)
    return { code: 'VALIDATION', message: 'Some fields need another look.', fields: zodFields(mapped) };
  console.error('[ledger] action failed', error);
  return { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' };
}

/**
 * The permission check, then the org's defaults when this action is the first thing the org does
 * in Ledger (SPEC 4). After the plan gate and the check, so a refused caller makes nothing.
 */
async function requirePermission(ctx: DomainContext, permission: Permission): Promise<void> {
  await checkPermission(ctx, permission);
  await ensureLedgerSetup(ctx.orgId);
}

export async function runAction<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  handler: (data: z.output<S>, ctx: DomainContext) => Promise<T>,
  options: RunActionOptions,
): Promise<ActionResult<T>> {
  let verified: Parameters<typeof auditDenied>[0] | null = null;
  try {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION',
          message: 'Some fields need another look.',
          fields: zodFields(parsed.error),
        },
      };
    }
    const context = await requireActionContext();
    verified = context;
    await assertPlanAllows(context.org, { write: options.read !== true });
    const ctx = toDomainContext(context);
    const data = await withOrg(context.org.id, async () => {
      await requirePermission(ctx, options.permission);
      return handler(parsed.data, ctx);
    });
    if (options.revalidate !== false) revalidatePath('/', 'layout');
    // Anything this posted goes to QuickBooks right away when it is connected (SPEC 8.5). A lookup posts nothing.
    if (options.read !== true) after(() => withOrg(context.org.id, () => kickSync(ctx)));
    return { ok: true, data };
  } catch (error) {
    const denial = toActionError(error);
    if (verified && denial.code === 'FORBIDDEN') await auditDenied(verified);
    return { ok: false, error: denial };
  }
}
