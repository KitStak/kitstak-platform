/**
 * Paths of fields in `input` that a schema dropped (Zod objects drop unknown keys without a word).
 * Pure. Free form maps (custom field values, attributes) keep their keys, so they never show here.
 */
export function unknownFields(input: unknown, parsed: unknown, path = '', depth = 0): string[] {
  // No real input nests this deep; stop instead of running out of stack.
  if (depth > MAX_DEPTH) return [path];
  if (Array.isArray(input) && Array.isArray(parsed)) {
    return input.flatMap((entry, index) =>
      unknownFields(entry, parsed[index], join(path, String(index)), depth + 1),
    );
  }
  if (!isRecord(input) || !isRecord(parsed)) return [];
  return Object.entries(input).flatMap(([key, value]) => {
    if (value === undefined) return [];
    const here = join(path, key.slice(0, 60));
    return Object.hasOwn(parsed, key) ? unknownFields(value, parsed[key], here, depth + 1) : [here];
  });
}

const MAX_DEPTH = 40;

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
