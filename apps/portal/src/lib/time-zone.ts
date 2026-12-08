/** Time zone helpers shared by the server and the browser. */

/** `value` when it is an IANA time zone this runtime knows ("America/Chicago"), otherwise null. */
export function validTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 100) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

/** The browser's time zone, or undefined when it can not tell. */
export function browserTimeZone(): string | undefined {
  try {
    return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? undefined;
  } catch {
    return undefined;
  }
}
