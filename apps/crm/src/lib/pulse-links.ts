/**
 * Pure rules for linking a Pulse job that already exists to a CRM deal (fix F-11), shared by the
 * server (which jobs may be linked) and the deal chip (what it says).
 */

/** Statuses a deal can be linked to: the job is still open. */
const LINKABLE_STATUSES: ReadonlySet<string> = new Set(['planned', 'active', 'on_hold']);

/** The client's open jobs that are not linked to the deal yet, once each, in the order given. */
export function linkableDealJobs<T extends { readonly id: string; readonly status: string }>(
  clientJobs: readonly T[],
  linked: readonly { readonly id: string }[],
): T[] {
  const taken = new Set(linked.map((job) => job.id));
  const seen = new Set<string>();
  return clientJobs.filter((job) => {
    if (taken.has(job.id) || seen.has(job.id) || !LINKABLE_STATUSES.has(job.status)) return false;
    seen.add(job.id);
    return true;
  });
}

/** The words of the line under a won deal with no job: link the job that exists, else make one. */
export function wonNoJobParts(linkable: readonly { readonly number: string }[]): string[] {
  if (linkable.length === 1) return ['Won', `Link ${linkable[0]!.number}`];
  if (linkable.length > 1) return ['Won', 'Link a Pulse job'];
  return ['Won, no Pulse job yet', 'New job'];
}
