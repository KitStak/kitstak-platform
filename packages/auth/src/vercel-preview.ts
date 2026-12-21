/**
 * Signing in on a Vercel preview deployment. PURE and edge safe: no imports.
 *
 * `deploy/push-env.mjs` gives previews the production public addresses (`BETTER_AUTH_URL`,
 * `NEXT_PUBLIC_APP_URL`, `TRUSTED_ORIGINS`) and the production cookie domain (`.kitstak.app`),
 * because a Vercel variable has one value for every branch. A preview is served from a
 * `*.vercel.app` host, so with those values its sign in cookie is refused by the browser (wrong
 * domain), Better Auth refuses the form (wrong origin) and every signed out visit is sent to the
 * production Portal.
 *
 * On a preview, and only there, each app takes its own address from the hosts Vercel gives this
 * very deployment (`VERCEL_BRANCH_URL`, the branch address that stays the same across pushes, and
 * `VERCEL_URL`, the address of this one deployment) and sets its sign in cookie for that host only.
 * `vercel.app` is on the public suffix list, so a cookie could never be shared between two preview
 * hosts anyway: each app's preview is signed in on its own, with its own sign in form
 * (`./front-door.ts`). docs/DEPLOYMENT.md, "Signing in on a preview".
 *
 * Production never takes this path: it needs `VERCEL=1` and `VERCEL_ENV=preview`, both set by
 * Vercel itself, and it only ever adds hosts of the form `<label>.vercel.app`, the shape of the
 * addresses Vercel makes for a deployment. The origins an app trusted before stay trusted; the only
 * origins added are this deployment's own.
 */

/** One label under vercel.app, the shape of every address Vercel generates for a deployment. */
const VERCEL_DEPLOYMENT_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/;

/** Check the application runtime pool only. Migration connections use a different port. */
export function assertPreviewPool(
  env: VercelPreviewSource,
  url: string | undefined,
  service: 'portal' | 'wms' | 'crm' | 'projects' | 'pulse' | 'crew' | 'ledger',
): void {
  if (env.VERCEL === '1' && env.VERCEL_ENV === 'preview') {
    // Validate before opening a pool. Never include a driver URL in an error.
    const target = url && URL.canParse(url) ? new URL(url) : null;
    // This branch must never fall back to the shared Preview pool.
    const isolated = env.VERCEL_GIT_COMMIT_REF === 'codex/isolated-release-workers';
    const project = isolated ? 'dhwlwxnqvqxmeaggjogy' : 'umnaggtdhbchktjuqwef';
    if (
      !target ||
      !['postgres:', 'postgresql:'].includes(target.protocol) ||
      !/^aws-\d+-us-west-1\.pooler\.supabase\.com$/.test(target.hostname) ||
      target.username !== `kitstak_${service}.${project}` ||
      (isolated &&
        (target.hostname !== 'aws-0-us-west-1.pooler.supabase.com' ||
          !['?sslmode=verify-full', '?sslmode=verify-full&uselibpqcompat=true'].includes(target.search))) ||
      target.port !== '6543' ||
      target.pathname !== '/postgres' ||
      target.hash ||
      [...target.searchParams].some(([key, value]) =>
        key === 'uselibpqcompat'
          ? value !== 'true' || !target.searchParams.has('sslmode')
          : key !== 'sslmode' && key !== 'supa',
      )
    ) {
      throw new Error('Preview requires the isolated Preview transaction pooler');
    }
  }
}

/** The environment keys this module reads. Every app's `process.env` has this shape. */
export interface VercelPreviewSource {
  readonly VERCEL?: string | undefined;
  readonly VERCEL_ENV?: string | undefined;
  readonly VERCEL_URL?: string | undefined;
  readonly VERCEL_BRANCH_URL?: string | undefined;
  readonly [key: string]: string | undefined;
}

function deploymentHost(value: string | undefined): string | null {
  const host = (value ?? '').trim().toLowerCase();
  return VERCEL_DEPLOYMENT_HOST.test(host) ? host : null;
}

/**
 * The `https://` origins of this Vercel preview deployment, the branch address first, or null when
 * this is not a Vercel preview (production, local development, CI, tests).
 */
export function vercelPreviewOrigins(source: VercelPreviewSource): string[] | null {
  if (source.VERCEL !== '1' || source.VERCEL_ENV !== 'preview') return null;
  const hosts = [deploymentHost(source.VERCEL_BRANCH_URL), deploymentHost(source.VERCEL_URL)].filter(
    (host): host is string => host !== null,
  );
  if (hosts.length === 0) return null;
  return [...new Set(hosts)].map((host) => `https://${host}`);
}

/**
 * `source` with this preview's own sign in settings, or `source` itself outside a Vercel preview.
 * On a preview: `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` become the preview's own address,
 * its hosts are added to `TRUSTED_ORIGINS`, and `AUTH_COOKIE_DOMAIN` is dropped so the sign in
 * cookie belongs to the preview host only. Every other key is left as it is.
 */
export function withVercelPreviewOrigins<T extends VercelPreviewSource>(source: T): T {
  const origins = vercelPreviewOrigins(source);
  if (!origins) return source;
  const [own] = origins as [string, ...string[]];
  const trusted = [
    ...(source.TRUSTED_ORIGINS ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
    ...origins,
  ];
  const next: Record<string, string | undefined> = {
    ...source,
    BETTER_AUTH_URL: own,
    NEXT_PUBLIC_APP_URL: own,
    TRUSTED_ORIGINS: [...new Set(trusted)].join(','),
  };
  delete next.AUTH_COOKIE_DOMAIN;
  return next as T;
}

/** Cross-app links may include private record IDs. Never fall back to public hosts on Preview. */
export function siblingHandoffOrigin(
  hostApp: 'crm' | 'projects' | 'crew' | 'ledger' | 'pulse' | 'wms',
  target: 'projects' | 'pulse' | 'wms' | 'portal' | 'crew' | 'ledger' | 'crm',
  configured: string,
  source: VercelPreviewSource,
) {
  if (source.VERCEL_ENV !== 'preview') return configured;
  const host = source.VERCEL_BRANCH_URL ?? '';
  const match =
    /^(crm|projects|crew|ledger|pulse|wms)-git-([a-z0-9][a-z0-9-]*)-kitstakllc\.vercel\.app$/.exec(host);
  const label = match && match[1] === hostApp && `${target}-git-${match[2]}-kitstakllc`;
  if (!label || label.length > 63 || host.split('.')[0]?.length === 63)
    return 'https://preview-unavailable.invalid';
  return 'https://' + label + '.vercel.app';
}
