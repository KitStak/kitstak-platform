/** `GET /api/auth/sso/status` — public: whether the sign-in page shows "Sign in with SSO", plus the branding sign-in message. */
import { defineRoute } from '@/server/api/define-route';
import { restrictedWarehouse } from '@/server/db/restricted';
import { ssoPublicStatus } from '@/server/repositories/apps-sso';
import { getBranding } from '@/server/repositories/apps-branding';

export const GET = defineRoute({
  permission: 'public',
  auth: 'public',
  handler: async ({ db, auth }) => {
    // Without a verified workspace the restricted platform handle has no tenant settings.
    // These are display defaults only. Password sign-in still checks the user's SSO policy.
    if (!auth && restrictedWarehouse())
      return { enabled: false, label: null, enforced: false, loginMessage: null };
    return {
      ...(await ssoPublicStatus(db)),
      loginMessage: (await getBranding(db))?.loginMessage ?? null,
    };
  },
});
