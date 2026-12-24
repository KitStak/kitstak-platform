/**
 * The text a leak check searches (fix list F-201). Row ids are random hex and times carry
 * milliseconds, so a short value such as the wage `1950` or `19.50` turns up in them by chance:
 * `...-1950-...` or `10:11:19.503Z`. Whole ids and whole times are taken out. Everything else stays,
 * so a real leak anywhere in the value is still found. Don't use it to look for a leaked id.
 */
const UUID = /(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])/gi;
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;

export function leakText(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return text.replace(UUID, '(id)').replace(ISO_TIME, '(time)');
}
