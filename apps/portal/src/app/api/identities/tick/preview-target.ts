// Pinned to the same Preview project as deploy/preview-db.mjs. Runtime uses port 6543.
export function isPreviewTarget(value: string): boolean {
  try {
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
