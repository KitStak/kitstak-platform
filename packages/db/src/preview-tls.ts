import { previewRoot } from './preview-root';

type Source = Readonly<Record<string, string | undefined>>;
type Service = 'crm' | 'wms' | 'portal' | 'projects' | 'crew' | 'ledger' | 'pulse';

/**
 * The application guard still validates service identity before opening its pool.
 * Only the isolated release branch needs this trust root. Pass no sslmode to pg
 * (it replaces the explicit ssl object) or libpq settings to postgres-js.
 */
export function previewConnection(
  env: Source,
  value: string,
  service: Service,
  purpose: 'runtime' | 'listener' = 'runtime',
) {
  if (
    env.VERCEL !== '1' ||
    env.VERCEL_ENV !== 'preview' ||
    env.VERCEL_GIT_COMMIT_REF !== 'codex/isolated-release-workers'
  )
    return { connectionString: value };
  const target = URL.canParse(value) ? new URL(value) : null;
  if (
    !target ||
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    target.hostname !== 'aws-0-us-west-1.pooler.supabase.com' ||
    target.username !== `kitstak_${service}.dhwlwxnqvqxmeaggjogy` ||
    target.pathname !== '/postgres' ||
    target.hash ||
    (purpose === 'listener' && service !== 'crm') ||
    target.port !== (purpose === 'listener' ? '5432' : '6543') ||
    !['?sslmode=verify-full', '?sslmode=verify-full&uselibpqcompat=true'].includes(target.search)
  ) {
    throw new Error('Invalid isolated Preview database destination');
  }
  target.search = '';
  return {
    connectionString: target.href,
    ssl: { ca: previewRoot, rejectUnauthorized: true as const, servername: target.hostname },
  };
}
