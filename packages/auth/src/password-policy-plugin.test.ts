import { expect, it } from 'vitest';
import { passwordPolicyPlugin, type PasswordPolicyAuditEvent } from './password-policy-plugin';

it('preserves the login result when Better Auth supplies no new session or workspace', async () => {
  const events: PasswordPolicyAuditEvent[] = [];
  const plugin = passwordPolicyPlugin({
    onAuditEvent: (event) => {
      events.push(event);
    },
  });
  const handler = plugin.hooks.after[0]!.handler;
  const user = { id: crypto.randomUUID(), email: 'member@example.test' };
  // Exercise the actual after hook with an existing browser session. Its
  // workspace must not be reused as a selection on the new login.
  await handler({
    path: '/sign-in/email',
    body: { email: user.email },
    context: {
      adapter: { findOne: async () => null },
      session: { session: { activeOrganizationId: crypto.randomUUID() } },
      returned: { user },
    },
  } as unknown as Parameters<typeof handler>[0]);
  expect(events).toMatchObject([
    { action: 'auth.login', outcome: 'success', userId: user.id, activeOrganizationId: null },
  ]);
});
