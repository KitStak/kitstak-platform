/**
 * Names that come from other apps, made safe for Crew copy. Pure module.
 *
 * Copy rule: plain 8th grade words, never an em dash, en dash or double dash. Other apps may name a
 * place "KS2 - Overflow"; Crew shows "KS2 Overflow".
 */

/** Any dash used as a separator between words (hyphen with spaces, double hyphen, en or em dash). */
const SEPARATOR = /\s*(?:--|[‒-―])\s*|\s+-\s+/g;

/** The name with dash separators turned into single spaces. */
export function withoutDashes(name: string): string {
  return name.replace(SEPARATOR, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The words for a Pulse site or WMS warehouse in a picker: the clean name, plus the code when the
 * name does not already start with it ("KS2 Overflow", "Main site (MAIN)").
 */
export function linkLabel(name: string, code: string): string {
  const clean = withoutDashes(name);
  if (!clean) return code;
  // Case matters: "MAIN" is a code, "Main site" is a name that only looks like it starts with one.
  return clean === code || clean.startsWith(`${code} `) ? clean : `${clean} (${code})`;
}
