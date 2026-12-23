/** F-188: a copied program, and one started from a saved template, keeps the rates of the card it came from. */
import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';

vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgHasProjectsModule: async () => true,
}));

const ready = await databaseReady(['pm.projects', 'pm.price_card_lines', 'pm.program_variants']);
const TODAY = '2026-11-25';

describe.skipIf(!ready)('rates of a copied program (F-188)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let programs: typeof import('./index');
  let fixture: typeof import('./fixture');

  /** What each active variant costs today, `card` for the default, by variant key. */
  async function rates(key: string) {
    const [version] = await programs.listCardVersions(owner, key);
    const rows = await org.query<{ key: string | null; unit_price: string }>(
      `select v.key, l.unit_price::text from pm.price_card_lines l
         left join pm.program_variants v on v.id = l.variant_id
        where l.version_id = $1 and l.kind = 'per_unit'`,
      [version!.id],
    );
    return Object.fromEntries(rows.map((row) => [row.key ?? 'card', Number(row.unit_price)]));
  }

  async function source(key: string, change: { rules?: boolean; rate?: Record<string, string> }) {
    const base = fixture.fixturePayload({
      key,
      name: `Gloves ${key}`,
      ownerId: owner.userId,
      startDate: TODAY,
      withSchedule: false,
    });
    await programs.createProgram(owner, {
      ...base,
      variants: {
        ...base.variants,
        rows: base.variants.rows.map((row) => ({ ...row, unitPrice: change.rate?.[row.key] ?? null })),
      },
      priceCard: { ...base.priceCard, rules: change.rules ? base.priceCard.rules : [] },
    });
  }

  const copy = (from: string, to: string) =>
    programs.copyProgram(owner, from, { name: `Copy ${to}`, key: to, startDate: TODAY, include: {} });

  async function fromTemplate(from: string, to: string) {
    const saved = await programs.saveProgramTemplate(owner, from, { name: `Template ${to}` });
    const payload = await programs.wizardPrefill(owner, { templateId: saved.templateId });
    await programs.createProgram(owner, {
      ...payload,
      basics: { ...payload.basics, name: `From template ${to}`, key: to, startDate: TODAY },
    });
  }

  beforeAll(async () => {
    programs = await import('./index');
    fixture = await import('./fixture');
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('copy-rates');
    owner = await org.member('owner', 'Maya Owner');
  });

  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.destroy();
  });

  it.each([
    ['copy', copy, 'A'],
    ['template', fromTemplate, 'B'],
  ] as const)('%s: keeps the card rate next to a rate typed for one SKU', async (_name, make, id) => {
    await source(`TY${id}`, { rate: { 'S-BR': '2.4' } });
    expect(await rates(`TY${id}`)).toEqual({ card: 1.95, 'S-BR': 2.4 });
    await make(`TY${id}`, `TY${id}2`);
    expect(await rates(`TY${id}2`)).toEqual({ card: 1.95, 'S-BR': 2.4 });
  });

  it.each([
    ['copy', copy, 'A'],
    ['template', fromTemplate, 'B'],
  ] as const)('%s: keeps the card rate a rule adds to', async (_name, make, id) => {
    await source(`RU${id}`, { rules: true });
    const before = await rates(`RU${id}`);
    expect(before).toEqual({ card: 1.95, 'XL-BR': 2.2, 'XL-YE': 2.2 });
    await make(`RU${id}`, `RU${id}2`);
    expect(await rates(`RU${id}2`)).toEqual(before);
  });

  it.each([
    ['copy', copy, 'A'],
    ['template', fromTemplate, 'B'],
  ] as const)('%s: leaves out the rate of a retired SKU', async (_name, make, id) => {
    await source(`OL${id}`, { rate: { 'S-BR': '2.4', 'M-BR': '9' } });
    await org.query(
      `update pm.program_variants set status = 'retired'
        where key = 'M-BR' and program_id = (select id from pm.projects where org_id = $1 and key = $2)`,
      [org.orgId, `OL${id}`],
    );
    await make(`OL${id}`, `OL${id}2`);
    expect(await rates(`OL${id}2`)).toEqual({ card: 1.95, 'S-BR': 2.4 });
  });
});
