/**
 * @kitstak/auth — shared Better Auth SSO layer (blueprint §1).
 *
 * Server barrel. The browser client factory is deliberately NOT exported here:
 * import `createKitstakAuthClient` from `@kitstak/auth/client` so the `'use client'`
 * boundary never leaks into server modules. Edge proxies that only need the cookie
 * helpers can import `@kitstak/auth/session-cookie` to avoid pulling in next-js code.
 */
export * from './options';
export * from './access-control';
export * from './create-auth';
export * from './org-metadata';
export * from './org-delete-guard';
export * from './org-metadata-guard';
export * from './password-compat';
export * from './password-policy-plugin';
export * from './request-guards';
export * from './timing';
export * from './sign-in-block';
export * from './front-door';
export * from './vercel-preview';
export { getKitstakSessionCookie, hasKitstakSessionCookie } from './session-cookie';
