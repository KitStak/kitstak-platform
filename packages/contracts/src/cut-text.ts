/**
 * The first `max` characters of a text, never half an emoji. A plain `slice` counts UTF-16 units and
 * can keep only the first half of a pair. A text column stores that as a replacement character, but
 * Postgres refuses it in jsonb, and the whole change is undone with it (F-174). So text that is cut
 * and then stored in jsonb (activity, audit, notifications, queued work) is cut with this.
 * No text stays null.
 */
export function cutText(text: string, max: number): string;
export function cutText(text: string | null | undefined, max: number): string | null;
export function cutText(text: string | null | undefined, max: number): string | null {
  if (text === null || text === undefined) return null;
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const next = text.charCodeAt(max);
  const splitsPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return text.slice(0, splitsPair ? max - 1 : max);
}
