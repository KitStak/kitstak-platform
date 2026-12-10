/**
 * Who a new task belongs to before anything is typed. On Home and My work, the lists of your own
 * tasks, it is you: the top bar "New task" button is the only one there, so it has to land in the
 * list you are looking at. Everywhere else a task starts unassigned.
 */
export function defaultAssignee(
  requested: string | null | undefined,
  pathname: string,
  userId: string,
): string | null {
  if (requested !== undefined) return requested;
  return pathname === '/' || pathname === '/my-work' ? userId : null;
}
