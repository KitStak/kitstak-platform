import { AsyncLocalStorage } from 'node:async_hooks';

const actors = new AsyncLocalStorage<string>();
export function requestActor() {
  return actors.getStore();
}

/** Use only the verified account ID from the server-side session or token. Await lazy builders inside work. */
export function runAsActor<T>(userId: string, work: () => Promise<T>): Promise<T> {
  return actors.run(userId, work);
}
