import { createAuth, ipAddressFromTrustProxy, type CreateAuthOptions, type KitstakAuth } from './create-auth';

type ProductOptions = Pick<
  CreateAuthOptions,
  'db' | 'schema' | 'organization' | 'trustedOrigins' | 'useSecureCookies'
> & {
  readonly env: {
    readonly BETTER_AUTH_SECRET: string;
    readonly BETTER_AUTH_URL: string;
    readonly AUTH_COOKIE_DOMAIN?: string | undefined;
    readonly TRUST_PROXY?: string | undefined;
  };
};

/** Defer server configuration until first use. Each app owns one independent instance. */
export function productAuth(load: () => ProductOptions): KitstakAuth {
  let instance: KitstakAuth | undefined;
  function getAuth() {
    if (instance) return instance;
    const { env, ...options } = load();
    const ipAddress = ipAddressFromTrustProxy(env.TRUST_PROXY);
    instance = createAuth({
      ...options,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.BETTER_AUTH_URL,
      ...(env.AUTH_COOKIE_DOMAIN ? { cookieDomain: env.AUTH_COOKIE_DOMAIN } : {}),
      ...(ipAddress ? { ipAddress } : {}),
      disableSignUp: true,
    });
    return instance;
  }
  return new Proxy({} as KitstakAuth, {
    get: (_, key) => Reflect.get(getAuth(), key),
    has: (_, key) => key in getAuth(),
  });
}
