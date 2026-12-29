/** Terminal questions and error text shared by the scripts that write a person's password. */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

/** Asks a question on the terminal without echoing what is typed. */
export function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    let isMuted = false;
    const output = new Writable({
      write(chunk, _encoding, done) {
        if (!isMuted) process.stdout.write(chunk);
        done();
      },
    });
    const reader = createInterface({ input: process.stdin, output, terminal: true });
    reader.question(question, (answer) => {
      reader.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    isMuted = true;
  });
}

/** Asks a plain question on the terminal. */
export function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const reader = createInterface({ input: process.stdin, output: process.stdout });
    reader.question(question, (answer) => {
      reader.close();
      resolve(answer.trim());
    });
  });
}

/**
 * A database error's own message, without the failed query's parameters: Drizzle's wrapper
 * message lists them, and here they include the credential hash.
 */
export function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'Unexpected error.';
  const cause = error.cause instanceof Error ? error.cause.message : null;
  if (cause) return `Database error: ${cause}`;
  return error.message.startsWith('Failed query') ? 'Database error: the query failed.' : error.message;
}
