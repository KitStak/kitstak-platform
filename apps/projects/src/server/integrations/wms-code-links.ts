/**
 * WMS codes written in a form answer ("Order SO000001 arrived damaged") become linked records on
 * the task the form makes (fix list F-44, KS-28), the same as typing a code into Quick add does.
 * Codes are matched exactly as WMS writes them, in the org's own warehouse only. Fails soft:
 * a code that is not found, or a warehouse that cannot be read, links nothing.
 */
import 'server-only';
import type { DomainContext } from '@/server/domain/_shared';
import { findWmsCodes, type WmsCodeMatch, type WmsCodeType } from '@/lib/wms-codes';
import { findWmsRecordsByCode } from './wms';

/** At most this many records are linked from one submission. */
export const MAX_FORM_CODE_LINKS = 5;

/** Pure: the distinct WMS codes in these texts, in the order they appear. */
export function wmsCodesIn(texts: readonly string[], limit = MAX_FORM_CODE_LINKS): WmsCodeMatch[] {
  const found: WmsCodeMatch[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const match of findWmsCodes(text, limit)) {
      if (seen.has(match.code)) continue;
      seen.add(match.code);
      found.push(match);
      if (found.length >= limit) return found;
    }
  }
  return found;
}

export interface WmsCodeTarget {
  readonly targetType: WmsCodeType;
  readonly targetId: string;
  readonly code: string;
}

/** The WMS records these codes name, in the order of the codes. Missing codes are left out. */
export async function resolveWmsCodes(
  ctx: DomainContext,
  matches: readonly WmsCodeMatch[],
): Promise<WmsCodeTarget[]> {
  const byType = new Map<WmsCodeType, string[]>();
  for (const match of matches) byType.set(match.type, [...(byType.get(match.type) ?? []), match.code]);
  const found = new Map<string, WmsCodeTarget>();
  for (const [type, codes] of byType) {
    const records = await findWmsRecordsByCode(ctx, type, codes);
    for (const [code, record] of records)
      found.set(`${type}:${code}`, { targetType: type, targetId: record.id, code });
  }
  return matches.flatMap((match) => {
    const target = found.get(`${match.type}:${match.code}`);
    return target ? [target] : [];
  });
}
