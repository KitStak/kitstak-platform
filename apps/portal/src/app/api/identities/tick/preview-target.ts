import { assertPreviewPool } from '@kitstak/auth/vercel-preview';

export function isPreviewTarget(value: string, branch = process.env.VERCEL_GIT_COMMIT_REF): boolean {
  try {
    if (branch === 'codex/isolated-release-workers') {
      assertPreviewPool(
        { VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: branch },
        value,
        'portal',
      );
      return true;
    }
    const url = new URL(value);
    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname === 'aws-1-us-west-1.pooler.supabase.com' &&
      ['5432', '6543'].includes(url.port) &&
      url.pathname === '/postgres' &&
      decodeURIComponent(url.username) === 'kitstak_portal.umnaggtdhbchktjuqwef' &&
      [...url.searchParams.keys()].every((key) => ['sslmode', 'pgbouncer', 'connection_limit'].includes(key))
    );
  } catch {
    return false;
  }
}
