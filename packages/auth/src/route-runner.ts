/**
 * API route plumbing, shared by the apps whose `/api/v1/*` routes answer the one error contract
 * (`@kitstak/contracts/api-error`). One order for every app and every kind of route: the route's
 * own request guard, the signed in context, the plan gate, the route params, the permission check
 * and the handler inside the app's org scope, then the answer. A failure is always answered by the
 * route's `fail`, and a 403 for a signed in person is audited.
 *
 * Each app keeps `server/http/api.ts` as a binding: it passes in what is its own (its session, plan
 * gate, org scope, permission check, request guards, response class and error class) and this
 * module reads nothing from the environment, Next or the database itself.
 */
import type { ApiErrorEnvelope } from '@kitstak/contracts/api-error';
import { apiErrorBody, type BaseDomainError } from './domain-errors';

/** The words for a call with no signed in person. */
export const ROUTE_SIGN_IN_MESSAGE = 'Sign in to KitStak to continue.';

export interface RouteErrorInit {
  readonly status: number;
  readonly headers?: Record<string, string>;
}

export interface RouteErrorOptions<Res> {
  /** The app's name in the log line: `[crew] api error`. */
  readonly app: string;
  readonly isDomainError: (error: unknown) => error is BaseDomainError<string>;
  /** Turns an error the app knows (a database refusal) into its domain error before it is classified. */
  readonly mapError?: (error: unknown) => unknown;
  /** Builds the app's JSON response (`NextResponse.json`). */
  readonly json: (body: ApiErrorEnvelope, init: RouteErrorInit) => Res;
}

export interface RouteErrorAnswer {
  /** Headers for the answer (CORS for a trusted origin). */
  readonly headers?: Record<string, string>;
  /** What to log next to the app tag for an unknown error. Left out, the error itself. */
  readonly logged?: (error: unknown) => unknown;
}

/**
 * Builds the app's error to response mapping. A domain error keeps its status, code, words and
 * fields. Anything else is logged and answered with the fixed 500 body, so nothing internal
 * reaches the caller.
 */
export function createRouteErrorResponse<Res>(
  options: RouteErrorOptions<Res>,
): (caught: unknown, answer?: RouteErrorAnswer) => Res {
  return (caught, answer = {}) => {
    const error = options.mapError ? options.mapError(caught) : caught;
    const headers = answer.headers ? { headers: answer.headers } : {};
    if (options.isDomainError(error)) {
      return options.json(apiErrorBody(error), { status: error.status, ...headers });
    }
    console.error(`[${options.app}] api error`, answer.logged ? answer.logged(error) : error);
    return options.json(apiErrorBody(), { status: 500, ...headers });
  };
}

/** Who is calling and what they named in the path. What a permission check reads. */
export interface RouteSubject<Context, Ctx, Params> {
  readonly ctx: Ctx;
  readonly context: Context;
  readonly request: Request;
  readonly params: Params;
}

/** The subject plus the query of the request. What a handler reads. */
export interface RouteArgs<Context, Ctx, Params> extends RouteSubject<Context, Ctx, Params> {
  readonly searchParams: URLSearchParams;
}

export interface RouteRunnerOptions<Context, Ctx> {
  /** The signed in person and their workspace, or null when there is none. */
  readonly getContext: (request: Request) => Promise<Context | null>;
  /** The app's error for a call with no signed in person. It is thrown before the plan gate. */
  readonly unauthenticated: (message: string) => unknown;
  /** The plan gate. Throws when the workspace may not do this. */
  readonly assertPlanAllows: (context: Context, kind: { readonly write: boolean }) => Promise<void>;
  readonly toDomainContext: (context: Context) => Ctx;
  /** Runs the handler (and the permission check, when it is `in-scope`) inside the app's org scope. */
  readonly scope: <R>(context: Context, work: () => Promise<R>) => Promise<R>;
  /**
   * Where the permission check runs. `in-scope`: inside the org scope, right before the handler.
   * `before-scope`: before the query is read, the route's `prepare` runs and the scope opens.
   */
  readonly permission: 'before-scope' | 'in-scope';
  /** Records a 403. Called only for a signed in person. */
  readonly auditDenied: (context: Context) => unknown;
}

/** One call of one route. Everything that differs between kinds of route is passed here. */
export interface RouteCall<Context, Ctx, Params, Granted, Prepared, Data, Res> {
  readonly request: Request;
  /** What Next passes as the second argument of a route handler. */
  readonly route: { readonly params?: Promise<Params> } | undefined;
  /** Checks on the request alone (origin, content type), before the session is read. Throws to refuse. */
  readonly guard?: (request: Request) => void;
  /**
   * What the plan gate is asked: a write needs full access, a read passes in view only. Read when
   * the gate is asked, after the session.
   */
  readonly write: () => boolean;
  /** The permission check. Throws to refuse. What it returns is handed to the handler. */
  readonly authorize: (subject: RouteSubject<Context, Ctx, Params>) => Promise<Granted>;
  /** Runs after the plan gate and before the org scope (a check on the query, reading the upload). */
  readonly prepare?: (args: RouteArgs<Context, Ctx, Params>) => Promise<Prepared>;
  readonly handler: (
    args: RouteArgs<Context, Ctx, Params>,
    granted: Granted,
    prepared: Prepared,
  ) => Promise<Data>;
  /** The answer for a success. A throw from it is answered by `fail`. */
  readonly respond: (data: Data) => Res;
  /** The answer for anything thrown above. */
  readonly fail: (error: unknown) => Res;
}

export function createRouteRunner<Context, Ctx>(runner: RouteRunnerOptions<Context, Ctx>) {
  return {
    /**
     * Runs one route call and always answers: a refusal or a failure becomes the route's `fail`.
     * (Named `handle`, not after a wrapper such as `apiRoute`: the permission structure test counts
     * every call with a wrapper's name in an app as a gate that must declare its permission in
     * place, and a binding only passes it on.)
     */
    async handle<Params, Data, Res extends { readonly status: number }, Granted = void, Prepared = undefined>(
      call: RouteCall<Context, Ctx, Params, Granted, Prepared, Data, Res>,
    ): Promise<Res> {
      let verified: { readonly context: Context } | null = null;
      try {
        call.guard?.(call.request);
        const context = await runner.getContext(call.request);
        if (!context) throw runner.unauthenticated(ROUTE_SIGN_IN_MESSAGE);
        verified = { context };
        await runner.assertPlanAllows(context, { write: call.write() });
        const params = call.route?.params ? await call.route.params : ({} as Params);
        const ctx = runner.toDomainContext(context);
        const subject = { ctx, context, request: call.request, params };
        const early =
          runner.permission === 'before-scope' ? { granted: await call.authorize(subject) } : null;
        const args = { ...subject, searchParams: new URL(call.request.url).searchParams };
        const prepared = (call.prepare ? await call.prepare(args) : undefined) as Prepared;
        const data = await runner.scope(context, async () => {
          const granted = early ? early.granted : await call.authorize(subject);
          return call.handler(args, granted, prepared);
        });
        return call.respond(data);
      } catch (error) {
        const response = call.fail(error);
        if (verified && response.status === 403) await runner.auditDenied(verified.context);
        return response;
      }
    },
  };
}
