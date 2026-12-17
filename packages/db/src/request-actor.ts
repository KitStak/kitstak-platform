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
