/**
 * The standalone fallbacks of Projects as matrix checks (`SUBSCRIPTION_LIFECYCLE.md` section 4.2):
 * the material list kept by hand without the WMS (FB-01), hours logged by hand without Crew (FB-02)
 * and the Projects report without Pulse (FB-06). Two suites read them through the same runner:
 *
 * - `server/config-matrix.matrix.test.ts`, the whole release set, nightly (`pnpm test:matrix`);
 * - `server/standalone-fallbacks.db.test.ts`, the cut below, in the Projects job of every pull
 *   request (`pnpm test`).
 *
 * So a pull request that breaks a fallback fails for the reason the nightly would.
 */
import { sql } from 'drizzle-orm';
import {
  NOT_APPLICABLE,
  expectedGate,
  mergeCuts,
  ownerDomainContext,
  partnerCut,
  type Configuration,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';
import * as materials from '@/server/domain/materials';
import { getPortfolioReport } from '@/server/domain/portfolio';
import { createProject } from '@/server/domain/projects';
import { createTask } from '@/server/domain/tasks';
import * as time from '@/server/domain/time';

const domainContext = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;

/** The project the checks list materials on and its task they log hours on, made once per organization. */
const fixture = { projectId: '', taskId: '' };

/** Makes the project and the task of the checks. A suite passes it to the runner as `setup`. */
export async function setupFallbacks(org: MatrixOrg): Promise<void> {
  const ctx = domainContext(org);
  const project = await createProject(ctx, { key: 'FBK', name: 'Standalone work', visibility: 'org' });
  const task = await createTask(ctx, { projectId: project.id, title: 'Build by hand' });
  fixture.projectId = project.id;
  fixture.taskId = task.id;
}

export const fallbackChecks: MatrixCheck[] = [
  {
    // FB-01: project materials without the WMS are a list typed by hand. The same answer whether
    // the WMS is full, view only or locked: Projects never asks the WMS before it takes a line.
    surface: 'fallback:FB-01 manual materials',
    expected: (s) => (expectedGate(s, 'projects') === 'full' ? 'listed 12 box by hand' : NOT_APPLICABLE),
    actual: async (org) => {
      const ctx = domainContext(org);
      const line = await materials.createMaterial(ctx, fixture.projectId, {
        name: 'Corner brackets',
        quantity: 12,
        unit: 'box',
      });
      try {
        const listed = await materials.listMaterials(ctx, fixture.projectId);
        const row = listed.find((material) => material.id === line.id);
        return row ? `listed ${row.quantity} ${row.unit} by hand` : 'not saved';
      } finally {
        await materials.deleteMaterial(ctx, line.id);
      }
    },
  },
  {
    // FB-02: project labor without Crew is hours typed by hand. The same answer whether Crew is
    // full, view only or locked: Projects never asks Crew before it takes an entry.
    surface: 'fallback:FB-02 manual hours',
    expected: (s) => (expectedGate(s, 'projects') === 'full' ? 'logged 90 minutes by hand' : NOT_APPLICABLE),
    actual: async (org) => {
      const ctx = domainContext(org);
      const entry = await time.addManualTime(ctx, {
        taskId: fixture.taskId,
        minutes: 90,
        date: '2026-12-01',
      });
      try {
        const minutes = await db.execute<{ minutes: number; source: string }>(
          sql`select duration_minutes as minutes, source from pm.time_entries where id = ${entry.id} and org_id = ${org.orgId}`,
        );
        const row = minutes.rows[0];
        return row
          ? `logged ${row.minutes} minutes by ${row.source === 'manual' ? 'hand' : row.source}`
          : 'not saved';
      } finally {
        await time.deleteTimeEntry(ctx, entry.id);
      }
    },
  },
  {
    // FB-06: the Projects report is Projects' own and needs no Pulse.
    surface: 'fallback:FB-06 own report',
    expected: (s) => (expectedGate(s, 'projects') === 'locked' ? NOT_APPLICABLE : 'report on 1 project'),
    actual: async (org) => {
      const report = await getPortfolioReport(domainContext(org), { weeks: 4 });
      return report.scope.kind === 'portfolio'
        ? `report on ${report.scope.projectCount} project`
        : 'not a portfolio report';
    },
  },
];

/** A fallback row, the check that reads it, and the configurations the pull request job runs it in. */
export interface FallbackCut {
  readonly row: 'FB-01' | 'FB-02' | 'FB-06';
  readonly surface: string;
  readonly configurations: readonly Configuration[];
}

/**
 * The pull request cut, per row. Each takes Projects in the states the row is about and the partner
 * app in all four: full, view only, locked and absent (never in the plan).
 */
export const FALLBACK_CUTS: readonly FallbackCut[] = [
  {
    row: 'FB-01',
    surface: 'fallback:FB-01 manual materials',
    configurations: partnerCut('projects', ['F'], 'wms'),
  },
  {
    row: 'FB-02',
    surface: 'fallback:FB-02 manual hours',
    configurations: partnerCut('projects', ['F'], 'crew'),
  },
  {
    // The report is read, so it answers while Projects is view only too.
    row: 'FB-06',
    surface: 'fallback:FB-06 own report',
    configurations: partnerCut('projects', ['F', 'V'], 'pulse'),
  },
];

/** Every configuration of the cut, each once. */
export const FALLBACK_CONFIGURATIONS = mergeCuts(...FALLBACK_CUTS.map((cut) => cut.configurations));
