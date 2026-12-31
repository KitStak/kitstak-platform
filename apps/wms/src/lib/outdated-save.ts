/**
 * Whether the server refused a save because someone else changed the record first.
 *
 * The status does not tell: every refusal over the state of a record is a 409. The server keeps the
 * code `CONFLICT` for a version that no longer matches and gives any other refusal its own code
 * (`INVALID_STATE`, `DUPLICATE`), so a screen can say "reload" here and show the server's sentence
 * everywhere else.
 */
export function isOutdatedSave(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'CONFLICT';
}
