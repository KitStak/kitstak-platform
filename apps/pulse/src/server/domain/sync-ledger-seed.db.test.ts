/**
 * The Phase 9 proof on the seeded `kitstak` workspace (docs/ledger/SPEC.md 13, "Pulse billed equals
 * Ledger invoices per job with no WMS double count"), with the real Ledger feed, no fakes. Run after
 * `pnpm -F kitstak-ledger db:seed kitstak`, which sends 4 invoices from Pulse Ready to bill and 2
 * program invoices and leaves an approved bill dated after today (BILL-1041).
 *
 * The sync must finish ok, and in every open Pulse month the Ledger billed rows per job must equal
 * the sent Ledger invoice lines of that job dated through today, with no WMS billed row left in an
 * open month. The sync is the same one a Pulse page load runs, so this test changes nothing a person
 * opening Pulse would not. Skipped when the seeded workspace or its Ledger invoices are missing.
 */
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, databaseReady } from '@/test/db';
import type { DomainContext } from './_shared';

const ready = await databaseReady();
const pool = ready ? new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 }) : null;
const q = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> =>
  (await pool!.query<T>(text, values)).rows;

async function seededOwner(): Promise<DomainContext | null> {
  if (!pool) return null;
  const [ledger] = await q<{ ok: boolean }>(
    "select to_regclass('ledger.invoices') is not null and to_regclass('pulse.sync_state') is not null as ok",
  );
  if (!ledger?.ok) return null;
  const [owner] = await q<{ org_id: string; user_id: string; name: string }>(
    `select o.id as org_id, u.id as user_id, u.name from core.organization o
       join core.member m on m.organization_id = o.id join core."user" u on u.id = m.user_id
      where o.slug = 'kitstak' order by (lower(u.email) = 'admin@kitstak.io') desc, m.created_at limit 1`,
  );
  if (!owner) return null;
  const [sent] = await q<{ n: number }>(
    "select count(*)::int as n from ledger.invoices where org_id = $1 and source = 'pulse' and status in ('sent', 'partially_paid', 'paid') and deleted_at is null",
    [owner.org_id],
  );
  if (!sent || sent.n === 0) return null;
  return {
    orgId: owner.org_id,
    orgSlug: 'kitstak',
    userId: owner.user_id,
    userName: owner.name,
    orgRole: 'owner',
    actorKind: 'integration',
  };
}

const owner = await seededOwner();

describe.skipIf(!owner)(
  'Pulse billed equals Ledger invoices per job on the kitstak seed (SPEC 13, Phase 9)',
  () => {
    afterAll(async () => {
      await pool?.end();
    });

    it('the Ledger sync finishes ok with a bill dated after today in Ledger', async () => {
      const { runLedgerSync } = await import('./sync-ledger');
      const result = await runLedgerSync(owner!, 'manual');
      expect(result.status, result.message).toBe('ok');
      const [state] = await q<{ last_status: string }>(
        "select last_status from pulse.sync_state where org_id = $1 and source = 'ledger'",
        [owner!.orgId],
      );
      expect(state!.last_status).toBe('ok');
    }, 180_000);

    it('per job, Pulse billed from Ledger equals the sent Ledger invoice lines, and no WMS bill is counted in an open month', async () => {
      const open = `not exists (select 1 from pulse.periods p where p.org_id = $1 and p.status = 'closed' and p.period_month = date_trunc('month', %DATE%)::date)`;
      const ledger = await q<{ job_id: string; cents: string }>(
        `select l.pulse_job_id::text as job_id, sum(case when i.kind = 'credit_note' then -l.amount_cents else l.amount_cents end)::text as cents
         from ledger.invoice_lines l join ledger.invoices i on i.org_id = l.org_id and i.id = l.invoice_id
         join pulse.jobs j on j.org_id = l.org_id and j.id = l.pulse_job_id and j.deleted_at is null
        where l.org_id = $1 and i.deleted_at is null and not i.is_sample and l.pulse_job_id is not null
          and ((i.kind = 'invoice' and i.status in ('sent', 'partially_paid', 'paid')) or (i.kind = 'credit_note' and i.status in ('open', 'applied')))
          and i.issue_date <= current_date and ${open.replace('%DATE%', 'i.issue_date')}
        group by 1 order by 1`,
        [owner!.orgId],
      );
      const pulse = await q<{ job_id: string; cents: string }>(
        `select r.job_id::text as job_id, sum(r.amount_cents)::text as cents from pulse.revenue_entries r
        where r.org_id = $1 and r.source = 'ledger' and r.kind = 'invoice' and r.deleted_at is null and r.job_id is not null
          and ${open.replace('%DATE%', 'r.revenue_date')}
        group by 1 order by 1`,
        [owner!.orgId],
      );
      expect(ledger.length).toBeGreaterThanOrEqual(4);
      expect(pulse).toEqual(ledger);
      const [wms] = await q<{ n: number }>(
        `select count(*)::int as n from pulse.revenue_entries r
        where r.org_id = $1 and r.source = 'wms' and r.kind = 'invoice' and r.source_ref like 'wms:bill:%' and r.deleted_at is null
          and ${open.replace('%DATE%', 'r.revenue_date')}`,
        [owner!.orgId],
      );
      expect(wms!.n).toBe(0);
      const [setting] = await q<{ billed_source: string }>(
        'select billed_source from pulse.settings where org_id = $1',
        [owner!.orgId],
      );
      expect(setting!.billed_source).toBe('ledger');
    }, 120_000);

    it('running again changes nothing', async () => {
      const { runLedgerSync } = await import('./sync-ledger');
      const result = await runLedgerSync(owner!, 'manual');
      expect(result).toMatchObject({ status: 'ok', created: 0, updated: 0, removed: 0 });
    }, 180_000);
  },
);
