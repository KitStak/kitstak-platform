/**
 * Link kit picker (bug #4): the DUDE program (client DUDE Wipes, set through its CRM account)
 * listed other clients' kits, e.g. FRIDA-Q4-WMT-PDQ. The picker lists only kits of the program's
 * client, resolved on the server: the program's own client, a linked client, or the client the
 * linked CRM account maps to. No client mapped: no kits. Linking a kit of another client is refused.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isDomainError } from '@/server/errors';
import { crmRecord } from '@/test/crm-record';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';
import type { ProgramWizardPayload } from '@/lib/program-types';

const ready = await databaseReady([
  'pm.projects',
  'pm.program_variants',
  'core.record_links',
  'core.customers',
  'core.items',
  'crm.customer_links',
]);

function payload(ownerId: string, key: string, accountId: string | null): ProgramWizardPayload {
  return {
    start: { mode: 'scratch' },
    basics: {
      name: key,
      key,
      description: 'Kit picker shape.',
      customer: accountId ? { kind: 'crm_account', id: accountId } : null,
      ownerId,
      startDate: '2026-11-25',
      endDate: null,
      unit: { singular: 'pack', plural: 'packs' },
      timezone: 'America/Chicago',
      calendar: { useWorkspace: true, workingDays: null, extraDaysOff: [], extraWorkDays: [] },
      color: 'orange',
      icon: 'package',
      monthlyTargetCents: null,
    },
    variants: {
      mode: 'list',
      axes: [],
      patterns: { name: '{name}', key: '{key}', sku: '{sku}' },
      rows: [],
      manual: [{ name: 'DW-30-2', key: 'DW302', sku: 'DW-30-2', defaultQty: null, unitPrice: null }],
    },
    priceCard: { later: true, effectiveFrom: '2026-11-25', lines: [], rules: [], oneTime: [] },
    schedule: {
      enabled: false,
      name: '',
      pattern: 'weekdays',
      days: [],
      intervalWeeks: 1,
      startsOn: '2026-11-25',
      endsOn: null,
      leadDays: 0,
      lines: [],
    },
    links: { crmDealId: null, crmAccountId: accountId, pulseJobId: null, projectIds: [], members: [] },
  } as unknown as ProgramWizardPayload;
}

describe.skipIf(!ready)('Link kit picker', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let programs: typeof import('./index');
  const dudeId = randomUUID();
  const fridaId = randomUUID();
  let dudeAccountId = '';
  const dudeKitId = randomUUID();
  const partId = randomUUID();
  const fridaKitId = randomUUID();

  beforeAll(async () => {
    programs = await import('./index');
    org = await createTestOrg('kit-picker');
    owner = await org.member('owner', 'Michael');
    dudeAccountId = await crmRecord(org, 'accounts');
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $3, 'DUDE', 'DUDE Wipes'), ($2, $3, 'FRIDA', 'Frida')`,
      [dudeId, fridaId, org.orgId],
    );
    await org.query(
      `insert into core.items (id, org_id, customer_id, sku, name, is_kit) values
         ($1, $3, $4, 'DW-30-2', 'DUDE Wipes 30CT Singles - 2PK', true),
         ($2, $3, $5, 'FRIDA-Q4-WMT-PDQ', 'Frida Q4 Walmart PDQ', true),
         ($6, $3, $4, 'PART', 'Loose part', false)`,
      [dudeKitId, fridaKitId, org.orgId, dudeId, fridaId, partId],
    );
    await org.query(
      `insert into crm.customer_links (core_customer_id, org_id, board_id, item_id) values ($1, $2, $3, $4)`,
      [dudeId, org.orgId, randomUUID(), dudeAccountId],
    );
    await programs.createProgram(owner, payload(owner.userId, 'DUDE', dudeAccountId));
    await programs.createProgram(owner, payload(owner.userId, 'NOCL', null));
  });

  afterAll(async () => {
    if (!org) return;
    // The org cascade removes its items and customers (a linked customer cannot be deleted alone).
    await org.destroy();
  });

  it('lists only the kits of the client the CRM account maps to', async () => {
    const picker = await programs.programKitPicker(owner, 'DUDE');
    expect(picker.client).toEqual({ id: dudeId, name: 'DUDE Wipes' });
    expect(picker.items.map((item) => item.sku)).toEqual(['DW-30-2']);
  });

  it('lists the program client kits when the client is set on the program', async () => {
    await org.query(`update pm.projects set crm_customer_id = $2 where org_id = $1 and key = 'NOCL'`, [
      org.orgId,
      fridaId,
    ]);
    try {
      const picker = await programs.programKitPicker(owner, 'NOCL');
      expect(picker.client?.id).toBe(fridaId);
      expect(picker.items.map((item) => item.sku)).toEqual(['FRIDA-Q4-WMT-PDQ']);
    } finally {
      await org.query(`update pm.projects set crm_customer_id = null where org_id = $1 and key = 'NOCL'`, [
        org.orgId,
      ]);
    }
  });

  it('lists no kits when the program has no client mapped', async () => {
    const picker = await programs.programKitPicker(owner, 'NOCL');
    expect(picker.client).toBeNull();
    expect(picker.items).toEqual([]);
  });

  it('refuses to link a kit of another client and links the client own kit', async () => {
    const [variant] = await org.query<{ id: string }>(
      `select v.id from pm.program_variants v join pm.projects p on p.id = v.program_id where p.org_id = $1 and p.key = 'DUDE'`,
      [org.orgId],
    );
    const refused = await programs
      .linkVariantKit(owner, variant!.id, {
        coreItemId: fridaKitId,
        title: 'Frida Q4 Walmart PDQ',
        sku: 'FRIDA-Q4-WMT-PDQ',
      })
      .catch((error: unknown) => error);
    expect(isDomainError(refused)).toBe(true);
    for (const input of [
      { coreItemId: partId },
      { wmsProductId: 'unmapped' },
      { coreItemId: dudeKitId, wmsProductId: 'unmapped' },
    ]) {
      await expect(programs.linkVariantKit(owner, variant!.id, input)).rejects.toMatchObject({
        code: 'VALIDATION',
      });
    }
    const linked = await programs.linkVariantKit(owner, variant!.id, {
      coreItemId: dudeKitId,
      title: 'DUDE Wipes 30CT Singles - 2PK',
      sku: 'DW-30-2',
    });
    expect(linked.coreItem?.id).toBe(dudeKitId);
    const nextKit = randomUUID();
    await org.query(
      "insert into core.items (id,org_id,customer_id,sku,name,is_kit) values ($1,$2,$3,'NEXT-KIT','Next kit',true)",
      [nextKit, org.orgId, dudeId],
    );
    await org.query("update pm.program_variants set wms_product_id='previous' where id=$1 and org_id=$2", [
      variant!.id,
      org.orgId,
    ]);
    await org.query(
      "insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation) values($1,'pm_variant',$2,'wms_product','previous','uses_kit')",
      [org.orgId, variant!.id],
    );
    const replaced = await programs.linkVariantKit(owner, variant!.id, {
      coreItemId: nextKit,
      title: 'wrong',
      sku: 'wrong',
    });
    expect(replaced.coreItem).toMatchObject({ id: nextKit, sku: 'NEXT-KIT', name: 'Next kit' });
    expect(replaced.wmsProduct).toBeNull();
    expect(
      await org.query(
        "select to_type,to_id from core.record_links where org_id=$1 and from_id=$2 and relation='uses_kit'",
        [org.orgId, variant!.id],
      ),
    ).toEqual([{ to_type: 'core_item', to_id: nextKit }]);
    const unlinked = await programs.linkVariantKit(owner, variant!.id, { coreItemId: null });
    expect(unlinked.coreItem).toBeNull();
  });
});
