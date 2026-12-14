import { nextCookies } from 'better-auth/next-js';

/**
 * A failed internal session read must deny that request, but must not emit a
 * browser-wide logout from a background response. The direct auth handler still
 * owns its response. Keep successful refresh, sign-in and sign-out hooks intact.
 */
export function sessionCookies(protectReads = false) {
  const plugin = nextCookies();
  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      after: plugin.hooks.after.map((hook) => ({
        ...hook,
        matcher(ctx: Parameters<typeof hook.matcher>[0]) {
          if (protectReads && ctx.path === '/get-session' && !ctx.context.session) return false;
          return hook.matcher(ctx);
        },
      })),
    },
  };
}
