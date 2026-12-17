import { AsyncLocalStorage } from 'node:async_hooks';

// Multiple Next.js bundles share the pool. Only share the storage handle, never the request value.
const slot = globalThis as typeof globalThis & { __kitstakActors?: AsyncLocalStorage<string> };
const actors = (slot.__kitstakActors ??= new AsyncLocalStorage<string>());
export function requestActor() {
  return actors.getStore();
}

/** Use only the verified account ID from the server-side session or token. Await lazy builders inside work. */
export function runAsActor<T>(userId: string, work: () => Promise<T>): Promise<T> {
  return actors.run(userId, work);
}

// Better Auth's member endpoints opt in. Selection and session writes use
// the bootstrap role. Member administration uses the verified workspace.
const authSlot = globalThis as typeof globalThis & {
  __kitstakMemberScope?: AsyncLocalStorage<{ orgId?: string }>;
};
const members = (authSlot.__kitstakMemberScope ??= new AsyncLocalStorage<{ orgId?: string }>());
export function authMemberScope() {
  return members.getStore();
}

export function runAuthMember<T>(userId: string, orgId: string | undefined, work: () => Promise<T>) {
  return runAsActor(userId, () => members.run(orgId ? { orgId } : {}, work));
}

/** Auth-only records such as throttle counters have no org_id. Keep the
 * verified actor and restore the caller's workspace as soon as the query settles. */
export function runAuthRecord<T>(work: () => Promise<T>): Promise<T> {
  return members.run({}, work);
}
