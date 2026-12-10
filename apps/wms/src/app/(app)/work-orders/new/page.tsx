import { redirect } from 'next/navigation';

/**
 * `/work-orders/new` (F-88): work orders are created in the wizard on the Work Orders list, so the
 * typed URL opens it there (`?create=1`; the list drops it with a toast for viewers who can't create).
 */
export default function NewWorkOrder(): never {
  redirect('/work-orders?create=1');
}

/** Pure redirect segment: nothing to validate for instant navigation. */
export const instant = false;
