/**
 * Server action plumbing, shared by the apps whose actions answer a typed result instead of
 * throwing. One order for every app: validate the input, read the signed in context, check the plan
 * gate, check the permission, run the handler, then refresh. A failure is always a typed
 * `ActionError`, and a refused permission is audited.
 *
 * Each app keeps `server/actions/_action.ts` as a binding: it passes in what is its own (its
 * session, plan gate, permission check, org scope and error class) and this module reads nothing
 * from the environment, Next or the database itself.
 */

/** What an action sends back when it fails. Safe to show to the person. */
export interface ActionError<Code extends string = string> {
  readonly code: Code;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export type ActionResult<T, Code extends string = string> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ActionError<Code> };

/** The part of a validation error this module reads (a zod error has this shape). */
export interface ValidationIssues {
  readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[];
}

/** The part of a schema this module calls (a zod schema has this shape). */
export interface ActionSchema<Output> {
  safeParse(
    input: unknown,
  ):
    | { readonly success: true; readonly data: Output }
    | { readonly success: false; readonly error: ValidationIssues };
}

export const ACTION_VALIDATION_MESSAGE = 'Some fields need another look.';
export const PUBLIC_ACTION_VALIDATION_MESSAGE = 'Some answers need another look.';
export const ACTION_INTERNAL_MESSAGE = 'Something went wrong on our side. Please try again.';

/** The first message of each field, keyed by its dotted path. An issue on the whole input is `form`. */
export function validationFields(error: ValidationIssues): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

interface DomainErrorLike<Code extends string> {
  readonly code: Code;
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>>;
}

export interface ActionErrorOptions<Code extends string> {
  /** The app's name in the log line: `[crew] action failed`. */
  readonly app: string;
  readonly isDomainError: (error: unknown) => error is DomainErrorLike<Code>;
  readonly isValidationError: (error: unknown) => error is ValidationIssues;
  /** Turns an error the app knows (a database refusal) into its domain error before it is classified. */
  readonly mapError?: (error: unknown) => unknown;
}

/**
 * Builds the app's `toActionError`. A domain error keeps its code, words and fields. A validation
 * error becomes `VALIDATION`. Anything else is logged whole and answered with one fixed sentence,
 * so nothing internal reaches the person.
 */
export function createToActionError<Code extends string>(
  options: ActionErrorOptions<Code>,
): (error: unknown) => ActionError<Code | 'VALIDATION' | 'INTERNAL'> {
  return (error) => {
    const mapped = options.mapError ? options.mapError(error) : error;
    if (options.isDomainError(mapped)) {
      return { code: mapped.code, message: mapped.message, fields: mapped.fields };
    }
    if (options.isValidationError(mapped)) {
      return { code: 'VALIDATION', message: ACTION_VALIDATION_MESSAGE, fields: validationFields(mapped) };
    }
    console.error(`[${options.app}] action failed`, error);
    return { code: 'INTERNAL', message: ACTION_INTERNAL_MESSAGE };
  };
}

/** What every app's action options hold. An app may add its own fields. */
export interface BaseActionOptions<Permission> {
  readonly permission: Permission;
  /** Refresh after success (default true). */
  readonly revalidate?: boolean;
  /** An action that changes no business data. It passes the plan gate in view only. */
  readonly read?: boolean;
}

export interface ActionRunnerOptions<
  Context,
  Ctx,
  Permission,
  Code extends string,
  Options extends BaseActionOptions<Permission>,
> {
  readonly toActionError: (error: unknown) => ActionError<Code>;
  /** The signed in person and their workspace. Throws when there is none. */
  readonly requireContext: () => Promise<Context>;
  /** The plan gate. Throws when the workspace may not do this. */
  readonly assertPlanAllows: (context: Context, kind: { readonly write: boolean }) => Promise<void>;
  readonly toDomainContext: (context: Context) => Ctx;
  /** Runs the permission check and the handler inside the app's org scope. */
  readonly scope: <R>(context: Context, work: () => Promise<R>) => Promise<R>;
  /** Throws when the person may not do this. Gets the validated input for record level checks. */
  readonly requirePermission: (ctx: Ctx, permission: Permission, data: unknown) => Promise<void>;
  /** Records a refused permission. Called only for a signed in person. */
  readonly auditDenied: (context: Context) => unknown;
  /** Refreshes what the person sees after a success. */
  readonly revalidate: () => void;
  /** Runs after a success and its refresh, before the result is returned. */
  readonly afterSuccess?: (context: Context, ctx: Ctx, options: Options) => void;
  /** Wraps the whole action, bad input included (a request scope, a timer). */
  readonly around?: <T>(
    options: Options,
    work: () => Promise<ActionResult<T, Code | 'VALIDATION'>>,
  ) => Promise<ActionResult<T, Code | 'VALIDATION'>>;
}

export function createActionRunner<
  Context,
  Ctx,
  Permission,
  Code extends string,
  Options extends BaseActionOptions<Permission> = BaseActionOptions<Permission>,
>(runner: ActionRunnerOptions<Context, Ctx, Permission, Code, Options>) {
  type Result<T> = ActionResult<T, Code | 'VALIDATION'>;

  async function checked<Output, T>(
    schema: ActionSchema<Output>,
    input: unknown,
    handler: (data: Output, ctx: Ctx) => Promise<T>,
    options: Options,
  ): Promise<Result<T>> {
    let verified: { readonly context: Context } | null = null;
    try {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return {
          ok: false,
          error: {
            code: 'VALIDATION',
            message: ACTION_VALIDATION_MESSAGE,
            fields: validationFields(parsed.error),
          },
        };
      }
      const context = await runner.requireContext();
      verified = { context };
      await runner.assertPlanAllows(context, { write: options.read !== true });
      const ctx = runner.toDomainContext(context);
      const data = await runner.scope(context, async () => {
        await runner.requirePermission(ctx, options.permission, parsed.data);
        return handler(parsed.data, ctx);
      });
      if (options.revalidate !== false) runner.revalidate();
      runner.afterSuccess?.(context, ctx, options);
      return { ok: true, data };
    } catch (error) {
      const denial = runner.toActionError(error);
      if (verified && denial.code === 'FORBIDDEN') await runner.auditDenied(verified.context);
      return { ok: false, error: denial };
    }
  }

  return {
    /**
     * Runs one signed in action. Never throws to the caller for a refusal or a failure.
     * (Named `run`, not `runAction`: the permission structure test counts every `runAction(` call
     * in an app as a gate that must declare its permission in place, and a binding only passes it on.)
     */
    run<Output, T>(
      schema: ActionSchema<Output>,
      input: unknown,
      handler: (data: Output, ctx: Ctx) => Promise<T>,
      options: Options,
    ): Promise<Result<T>> {
      const work = () => checked(schema, input, handler, options);
      return runner.around ? runner.around(options, work) : work();
    },

    /** No sign in: for a public page that carries its own token check. The caller must say so. */
    async runPublic<Output, T>(
      schema: ActionSchema<Output>,
      input: unknown,
      handler: (data: Output) => Promise<T>,
      options: { readonly permission: 'public-form' },
    ): Promise<Result<T>> {
      try {
        if (options.permission !== 'public-form') throw new Error('Missing public permission');
        const parsed = schema.safeParse(input);
        if (!parsed.success) {
          return {
            ok: false,
            error: {
              code: 'VALIDATION',
              message: PUBLIC_ACTION_VALIDATION_MESSAGE,
              fields: validationFields(parsed.error),
            },
          };
        }
        return { ok: true, data: await handler(parsed.data) };
      } catch (error) {
        return { ok: false, error: runner.toActionError(error) };
      }
    },
  };
}
