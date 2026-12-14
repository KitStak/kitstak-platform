/** Public app URLs are shared across branch builds. A Preview deal must never
 * send a record ID to production. Trust only the server's Vercel branch alias,
 * never an incoming Host header. Each sibling has its own login and protection.
 */
export function handoffOrigin(
  app: 'projects' | 'pulse' | 'wms' | 'portal',
  configured: string,
  source: NodeJS.ProcessEnv = process.env,
): string {
  if (source.VERCEL_ENV !== 'preview') return configured;
  const host = source.VERCEL_BRANCH_URL ?? '';
  const match = /^crm-git-([a-z0-9][a-z0-9-]*)-kitstakllc\.vercel\.app$/.exec(host);
  const label = match && `${app}-git-${match[1]}-kitstakllc`;
  // Do not guess a truncated alias or fall through to the public app.
  if (!label || label.length > 63 || host.split('.')[0]?.length === 63)
    return 'https://preview-unavailable.invalid';
  return `https://${label}.vercel.app`;
}
