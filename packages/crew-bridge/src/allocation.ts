export interface Part {
  readonly key: string | null;
  readonly minutes: number;
}

/** Splits `total` hundredths over `parts` by minutes, largest remainder. Answers one integer per part. */
export function shareByMinutes(total: number, parts: readonly Part[]): number[] {
  const base = parts.reduce((sum, part) => sum + part.minutes, 0);
  if (total <= 0 || base <= 0) return parts.map(() => 0);
  const shares = parts.map((part, index) => ({
    index,
    whole: Math.floor((total * part.minutes) / base),
    rest: (total * part.minutes) % base,
    part,
  }));
  let left = total - shares.reduce((sum, share) => sum + share.whole, 0);
  const order = [...shares].sort(
    (a, b) =>
      b.rest - a.rest ||
      b.part.minutes - a.part.minutes ||
      (a.part.key === null ? 1 : 0) - (b.part.key === null ? 1 : 0) ||
      (a.part.key ?? '').localeCompare(b.part.key ?? ''),
  );
  const out = shares.map((share) => share.whole);
  for (const share of order) {
    if (left <= 0) break;
    if (share.part.minutes <= 0) continue;
    out[share.index] = (out[share.index] ?? 0) + 1;
    left -= 1;
  }
  return out;
}
