/**
 * Sets a new password on one account that already exists, for an owner who lost it and cannot use
 * "Forgot password" because the mailbox gets no mail (fix list F-144). It also ends every session of
 * the account and clears a sign in lockout. It refuses an account that is switched off, one without
 * a password, and the demo passwords of this repository.
 *
 * Usage, from the repo root of the checkout that holds deploy/secrets.env:
 *   node deploy/with-prod-db.mjs pnpm --filter kitstak-crm exec tsx scripts/reset-account-password.ts --email dana@northwind.example
 *
 * Run it yourself in a terminal. The password is asked for twice without echo. It is never a flag,
 * an environment variable or output.
 */
import { hashPassword } from 'better-auth/crypto';
import { createPgClient } from '@kitstak/db/client-pg';
import {
  RESET_USAGE,
  findResetTarget,
  parseResetArgs,
  resetAccountPassword,
  resetPasswordProblems,
} from '../src/server/provisioning/password-reset';
import { ask, askHidden, safeErrorMessage } from './prompts';

async function main(): Promise<void> {
  const args = parseResetArgs(process.argv.slice(2));
  if (!args.ok) throw new Error(`${args.error}\n\n${RESET_USAGE}`);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required and must point at the core database.');
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal: it asks for the password there.');

  const client = createPgClient(connectionString, { applicationName: 'kitstak-reset-password', max: 1 });
  try {
    const target = await findResetTarget(client.db, args.email);
    process.stdout.write(`About to set a new password for ${target.name} <${target.email}>.\n`);
    process.stdout.write('Every session of this account ends.\n');
    if ((await ask('Type the email again to go on: ')).toLowerCase() !== args.email)
      throw new Error('Not confirmed.');

    const password = await askHidden('New password: ');
    const problems = resetPasswordProblems(password, target);
    if (problems.length > 0) throw new Error(problems.join(' '));
    if ((await askHidden('Type it again: ')) !== password) throw new Error('The two passwords do not match.');

    const { sessionsEnded } = await resetAccountPassword(client.db, target, await hashPassword(password));
    process.stdout.write(`Done. The new password works now. Sessions ended: ${sessionsEnded}.\n`);
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${safeErrorMessage(error)}\nNothing was changed.\n`);
  process.exit(1);
});
