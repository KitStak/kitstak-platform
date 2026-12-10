/**
 * Put a job on a mobile cart from the web job page (F-96). PURE, unit tested. The domain
 * (`assignJobToCart`, POST /api/mobile-carts/[id]/job) is the same one the mobile app and the
 * Mobile Carts page use; these helpers only decide what the job page offers.
 */

export const CART_OPEN_JOB_STATUSES = ['Pending', 'Started', 'In Progress'] as const;

/** Permissions that may put a job on a cart (the API's writers). */
export const CART_WRITE_PERMISSIONS = [
  'settings.mobile_carts.edit',
  'fulfillment.job_management.assign',
  'fulfillment.task_details.execute_task',
] as const;

export interface CartJobFacts {
  readonly id: string;
  readonly status: string;
  readonly operationType: string;
  readonly mobileCartId: string | null;
}

export interface CartRowLite {
  readonly id: string;
  readonly code: string;
  readonly status: 'Available' | 'Occupied';
  readonly cellCount: number;
  readonly jobId: string | null;
  readonly jobCode: string | null;
  readonly allowMultipleJob: boolean;
  readonly operationType: string;
}

/** Does the job page offer "Put on a cart" at all? Only an open picking job without a cart takes one. */
export function canTakeCart(job: CartJobFacts): boolean {
  return (
    job.mobileCartId === null &&
    job.operationType === 'Picking' &&
    (CART_OPEN_JOB_STATUSES as readonly string[]).includes(job.status)
  );
}

/** Cart choices for a job: a cart busy with another job that takes one job at a time is shown but disabled. */
export function cartOptionsForJob(
  carts: readonly CartRowLite[],
  job: Pick<CartJobFacts, 'id'>,
): readonly {
  readonly value: string;
  readonly label: string;
  readonly textValue: string;
  readonly description: string;
  readonly disabled: boolean;
}[] {
  return carts.map((c) => {
    const busy = c.status === 'Occupied' && !c.allowMultipleJob && c.jobId !== job.id;
    const cells = `${c.cellCount} cell${c.cellCount === 1 ? '' : 's'}`;
    return {
      value: c.id,
      label: c.code,
      textValue: c.code,
      description: busy
        ? `In use by ${c.jobCode ?? 'another job'}; takes one job at a time`
        : `${cells} · ${c.operationType} cart${c.status === 'Occupied' ? ` · also on ${c.jobCode ?? 'another job'}` : ''}`,
      disabled: busy,
    };
  });
}
