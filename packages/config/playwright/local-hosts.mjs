/**
 * Browser tests and browser scripts only ever talk to this machine (fix list F-147).
 *
 * On 2026-12-23 a local browser test signed in to production: a local production build with
 * NEXT_PUBLIC_PORTAL_URL unset sends /login to the production Portal, and the test followed. So
 * there are two rules, and every Playwright config and browser script uses both:
 *
 *  1. `localUrl` refuses a configured address (E2E_BASE_URL, --base and so on) that is not on
 *     localhost, before a browser starts.
 *  2. `LOCAL_ONLY_PROXY` stops the browser from leaving localhost later, by a redirect, a link or a
 *     script. Every other host goes to a proxy that nothing serves, so the request fails at once
 *     (ERR_PROXY_CONNECTION_FAILED) and no host name is looked up. In a Playwright config it goes in
 *     `use.proxy` and covers the pages and the `request` fixture. A script passes it to
 *     `chromium.launch`, and code that calls `request.newContext` itself passes it there.
 *
 * There is no switch to turn this off. local-hosts.test.mjs fails when a new config or script skips it.
 */

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** True for an http or https address on this machine, with no user name in front of the host. */
export function isLocalUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.username === '' &&
    url.password === '' &&
    LOCAL_HOSTS.includes(url.hostname)
  );
}

/** Returns the address unchanged, or throws when it is not on this machine. */
export function localUrl(value, name) {
  if (isLocalUrl(value)) return value;
  throw new Error(
    `Browser tests only run against localhost (F-147). ${name} is "${value}". Use http://localhost:<port>.`,
  );
}

/** Playwright's `proxy` option: localhost directly, everything else to a closed port. */
export const LOCAL_ONLY_PROXY = Object.freeze({
  server: 'http://127.0.0.1:9',
  bypass: 'localhost,127.0.0.1,[::1]',
});
