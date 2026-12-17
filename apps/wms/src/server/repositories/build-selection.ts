import type { RequestedBuild } from '@kitstak/db/order-requests';
import { validationError } from '@/server/api/errors';

/** Manual kit selection is allowed for unlinked builds. Any recorded product
 * mapping must still match the WMS kit when the planner confirms the order. */
export function checkBuildSelection(
  build: RequestedBuild,
  kit: { id: string; coreItemId: string | null },
  quantity: number,
) {
  if (
    (build.kitProductId !== null && kit.id !== build.kitProductId) ||
    (build.coreItemId !== null && kit.coreItemId !== build.coreItemId)
  ) {
    throw validationError('Select the kit linked to this build.');
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > build.remainingUnits) {
    throw validationError('Enter a whole kit quantity within the remaining build plan.');
  }
}
