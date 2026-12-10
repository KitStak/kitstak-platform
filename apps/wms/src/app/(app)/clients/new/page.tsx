import { redirect } from 'next/navigation';

/**
 * `/clients/new` (F-88): clients are created in the drawer on the Clients list, so the typed URL
 * opens it there (`?new=1`, the same deep link the CRM uses; the list gates it on create rights).
 */
export default function NewClient(): never {
  redirect('/clients?new=1');
}

/** Pure redirect segment: nothing to validate for instant navigation. */
export const instant = false;
