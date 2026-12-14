import { siblingHandoffOrigin } from '@kitstak/auth/vercel-preview';
/** Public app URLs are shared across branch builds. A Preview deal must never
 * send a record ID to production. Trust only the server's Vercel branch alias,
 * never an incoming Host header. Each sibling has its own login and protection.
 */
export function handoffOrigin(
  app: 'projects' | 'pulse' | 'wms' | 'portal',
  configured: string,
  source: NodeJS.ProcessEnv = process.env,
): string {
  return siblingHandoffOrigin('crm', app, configured, source);
}
