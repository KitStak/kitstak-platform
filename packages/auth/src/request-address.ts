/**
 * The address the current request came from, for a rule that goes by the network of the caller (the
 * allow list of the CRM, F-258). Null outside a request, such as in a scheduled job.
 *
 * Next.js only: import it from `@kitstak/auth/request-address`, never from the package root.
 */
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { clientIp } from '@kitstak/contracts/network-policy';

export async function requestAddress(): Promise<string | null> {
  try {
    return clientIp(await headers());
  } catch (error) {
    // What Next.js throws to leave a static render is its own signal, not a missing request.
    unstable_rethrow(error);
    return null;
  }
}
