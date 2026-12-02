/** Takes the clock test people and the phone clock test login away again. */
import { removeTestPeople } from './support/db';

export default async function globalTeardown(): Promise<void> {
  if (process.env.E2E_KEEP_PEOPLE) return;
  await removeTestPeople();
}
