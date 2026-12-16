/**
 * Small helpers the app matrix files share: the signed in request context the apps' session
 * modules return, an API call through an app's own route wrapper, and the switcher list.
 */
import { appList } from './oracle';
import type { MatrixOrg } from './fixtures';

/** The context `getApiContext` of `@kitstak/auth/request-context` returns, for the org's owner. */
export function ownerContext(org: MatrixOrg) {
  return {
    session: { session: { id: `matrix-${org.orgId}`, createdAt: new Date() } },
    user: { id: org.userId, name: org.userName, email: org.userEmail, image: null },
    org: { id: org.orgId, name: org.name, slug: org.slug, logo: null, role: 'owner', roleString: 'owner' },
    orgRole: 'owner' as const,
    orgs: [],
  };
}

/** The domain context of the apps that use the shared request context, for the org's owner. */
export function ownerDomainContext(org: MatrixOrg) {
  return {
    orgId: org.orgId,
    orgSlug: org.slug,
    userId: org.userId,
    userName: org.userName,
    orgRole: 'owner' as const,
    actorKind: 'user' as const,
  };
}

export interface ApiCodes {
  /** The error code of a refusal for an app that is not in the plan. */
  readonly locked: string;
  /** The error code of a refused write while the app is view only. */
  readonly readOnly: string;
}

/** The codes of Projects, Pulse, Crew and Ledger (`assertPlanAllows`). */
export const PLAN_GATE_CODES: ApiCodes = { locked: 'NOT_ENTITLED', readOnly: 'plan.read_only' };

type RouteHandler = (
  request: Request,
  route: { params: Promise<Record<string, never>> },
) => Promise<Response>;

/**
 * Calls a route handler built with the app's own wrapper and names the answer the way the oracle
 * does: `200`, `402 locked`, `402 read_only`, or the status and code it really gave.
 */
export async function callApi(
  handler: RouteHandler,
  input: { origin: string; method: 'GET' | 'POST'; path?: string; codes?: ApiCodes },
): Promise<string> {
  const codes = input.codes ?? PLAN_GATE_CODES;
  const response = await handler(
    new Request(`${input.origin}${input.path ?? '/api/v1/matrix'}`, {
      method: input.method,
      headers: { origin: input.origin, 'content-type': 'application/json' },
      ...(input.method === 'POST' ? { body: '{}' } : {}),
    }),
    { params: Promise.resolve({}) },
  );
  if (response.status >= 200 && response.status < 300) return '200';
  const body = (await response.json().catch(() => ({}))) as {
    error?: { code?: string } | string;
    code?: string;
  };
  const code = typeof body.error === 'string' ? body.error : (body.error?.code ?? body.code);
  if (response.status === 402 && code === codes.locked) return '402 locked';
  if (response.status === 402 && code === codes.readOnly) return '402 read_only';
  return `${response.status} ${code ?? ''}`.trim();
}

/** The local app URLs the switcher links to (any value works; only the list is compared). */
export const LOCAL_URLS = {
  portal: 'http://localhost:3000',
  crm: 'http://localhost:3100',
  wms: 'http://localhost:3001',
  projects: 'http://localhost:3002',
  pulse: 'http://localhost:3003',
  crew: 'http://localhost:3004',
  ledger: 'http://localhost:3005',
} as const;

/** The other product apps of a switcher list, in the oracle's form. */
export function switcherList(apps: readonly { readonly id: string }[], current: string): string {
  return appList(apps.map((app) => app.id).filter((id) => id !== 'portal' && id !== current));
}

/** `off`, `read_only` or `full` from an on flag and a read only flag. */
export function levelOf(on: boolean, readOnly: boolean): string {
  if (!on) return 'off';
  return readOnly ? 'read_only' : 'full';
}
