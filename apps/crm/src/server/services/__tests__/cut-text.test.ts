/** Text the CRM cuts and stores in jsonb never holds half an emoji, which Postgres refuses (F-174). */
import { describe, expect, it } from 'vitest';
import { buildHeaders } from '@/features/import-export/lib/infer';
import { convertValue as convertImported, planLabels } from '@/features/import-export/lib/convert';
import { parseCsv } from '@/features/import-export/lib/csv';
import { normalizeTag } from '@/features/cells/renderers/tags';
import { renderTemplate } from '@/server/automations-engine/matching';
import { convertValue } from '../columns';
import { sanitizeRichText } from '../rich-text';

const edge = (max: number) => `${'a'.repeat(max - 1)}\u{1F600}b`;
const kept = (max: number) => 'a'.repeat(max - 1);
const imported = (type: string, raw: string) =>
  convertImported(raw, { type } as never, {} as never) as { value: unknown };

describe('text cut in the middle of an emoji', () => {
  it('leaves the emoji out of a recipe message', () => {
    expect(renderTemplate(`${kept(2_000)}{name}`, { name: '\u{1F600}', board: '' })).toBe(kept(2_000));
  });

  it('leaves the emoji out of a cell that becomes a Text cell', () => {
    expect(convertValue('long_text', 'text', edge(2_000))).toBe(kept(2_000));
    expect(convertValue('long_text', 'text', 'Short \u{1F600}')).toBe('Short \u{1F600}');
  });

  it('leaves the emoji out of the name in a mention', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const mention = { type: 'mention', attrs: { id, label: edge(120) } };
    const { doc } = sanitizeRichText({
      type: 'doc',
      content: [{ type: 'paragraph', content: [mention] }],
    } as never);
    expect(JSON.stringify(doc)).toContain(`"${kept(120)}"`);
  });

  it('leaves the emoji out of imported values, labels, headers and tags', () => {
    expect(imported('text', edge(2_000)).value).toBe(kept(2_000));
    expect(imported('long_text', edge(50_000)).value).toBe(kept(50_000));
    expect(imported('location', edge(500)).value).toEqual({ address: kept(500) });
    expect(imported('tags', edge(64)).value).toEqual({ tags: [kept(64)] });
    expect(normalizeTag(edge(64))).toBe(kept(64));
    expect(JSON.stringify(planLabels(null, [edge(100)], { isStatus: true }))).toContain(`"${kept(100)}"`);
    expect(buildHeaders([[edge(120)]], 0)).toEqual([kept(120)]);
    expect(parseCsv(`${edge(10)},x`, { maxCellLength: 10 }).rows).toEqual([[kept(10), 'x']]);
  });
});
