import { siblingHandoffOrigin } from '@kitstak/auth/vercel-preview';
import { resolveAppOrigin } from '@kitstak/ui/app-urls';

/** Mail and legacy invite links must use the same Portal as the CRM deployment. */
export function inviteOrigin(env: NodeJS.ProcessEnv = process.env) {
  const configured = resolveAppOrigin('portal', env.NEXT_PUBLIC_PORTAL_URL, {
    nodeEnv: env.NODE_ENV,
    vercelEnv: env.VERCEL_ENV,
  });
  return siblingHandoffOrigin('crm', 'portal', configured, env);
}
