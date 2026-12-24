/**
 * The configuration matrix for Pulse (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher, the Programs menu
 * entry, and every sibling gate Pulse owns, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-pulse test:matrix` against DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import * as vitest from 'vitest';
import { vi } from 'vitest';
import { switcherApps } from '@kitstak/ui/app-switcher';
import {
  LOCAL_URLS,
  callApi,
  describeMatrix,
  expectedApi,
  expectedCapability,
  expectedGate,
  expectedSwitcher,
  levelOf,
  matrixPool,
  ownerContext,
  ownerDomainContext,
  switcherList,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/server/session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getApiContext: vi.fn(async () => session.current),
}));

const { apiRoute } = await import('@/server/http/api');
const { orgModuleFlags, orgPulseAccess } = await import('@/server/entitlements');
const { getPlanView } = await import('@/server/plan');
const { integrationAvailability } = await import('@/server/integrations/detect');
const { crewReady } = await import('@/server/integrations/crew');
const { getLedgerConnection } = await import('@/server/domain/sync-ledger');
const { ledgerMakesRepeats } = await import('@/server/domain/overhead');
const { getProgramsAvailability, trackProgram } = await import('@/server/domain/programs');
const { syncPrograms } = await import('@/server/domain/sync-programs');
const { setLinkImportsTime } = await import('@/server/domain/sync');
const { addJobLink, createJob, removeJobLink } = await import('@/server/domain/jobs');
const { createClient } = await import('@/server/domain/catalog');
const {
  appendImportRows,
  checkImportBatch,
  commitImportBatch,
  createImportBatch,
  discardImportBatch,
  undoImportBatch,
} = await import('@/server/domain/imports');
const { parseCsv } = await import('@/lib/csv/parse');
const { navFor } = await import('@/lib/nav');
type DomainContext = import('@/server/domain/_shared').DomainContext;

const ORIGIN = LOCAL_URLS.pulse;
// The undo probe saves a job file in many configurations, past the hourly upload limit.
process.env.PULSE_IMPORT_UPLOADS_PER_HOUR = '1000';
const handler = apiRoute(async () => ({ ok: true }), { permission: 'pulse:read' });
const ctx = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;
const plan = (org: MatrixOrg) => getPlanView({ orgId: org.orgId, userId: org.userId, role: 'owner' });

/**
 * Programs readiness keeps its answer for 60 seconds per workspace, like the entitlement cache.
 * The matrix changes the plan of one workspace many times a second, so each configuration moves
 * the clock past that window (a real workspace sees a plan change in Programs within a minute).
 */
let clockOffset = 0;
const realNow = Date.now.bind(Date);

/**
 * `trackProgram` with a program id no workspace has: its gate refuses with "not ready" before any
 * read or write when Projects is below full access; past the gate the unknown program is refused.
 */
const NOT_READY = 'Programs are not ready in this workspace yet. Ask an admin to update Projects.';
async function trackGate(org: MatrixOrg): Promise<string> {
  try {
    await trackProgram(ctx(org), '00000000-0000-4000-8000-0000000000a7');
    return 'threw nothing';
  } catch (error) {
    return error instanceof Error && error.message === NOT_READY ? 'off' : 'on';
  }
}

/**
 * The program sync step: past its gate it reads the edges first, so a stand in edge read that
 * throws stops it before anything is written. Gated off, it never reads them.
 */
const PAST_THE_GATE = 'matrix probe: past the program sync gate';
async function syncGate(org: MatrixOrg): Promise<string> {
  const tally = { created: 0, updated: 0, skipped: 0, skippedClosed: 0, counts: {} };
  try {
    await syncPrograms(ctx(org), tally, {
      readEdges: async () => {
        throw new Error(PAST_THE_GATE);
      },
    });
    return 'off';
  } catch (error) {
    if (error instanceof Error && error.message === PAST_THE_GATE) return 'on';
    throw error;
  }
}

/** The apps whose links Pulse changes, and the link of each the probe uses. */
type LinkApp = 'crm' | 'wms' | 'projects';
const PROBE: Readonly<
  Record<
    LinkApp,
    {
      /** The link the probe makes, unlinks and puts back with an undo. */
      readonly targetType: 'crm_deal' | 'wms_work_order' | 'pm_project';
      /** The record of the link on the matrix job. */
      readonly record: string;
      /** The job file column that changes the link, and the two records the undo job moves between. */
      readonly column: string;
      readonly undoRecords: readonly [string, string];
      /** The refusal of a change below full access, for this app only. */
      readonly refused: RegExp;
    }
  >
> = {
  crm: {
    targetType: 'crm_deal',
    // Real deals (`seedDeals`): Pulse links a deal only when the person can open it in the CRM.
    record: randomUUID(),
    column: 'crm_deal_id',
    undoRecords: [randomUUID(), randomUUID()],
    refused: /^KitStak CRM is not active on your plan right now/,
  },
  wms: {
    targetType: 'wms_work_order',
    record: 'MATRIX-WO-LINK',
    column: 'wms_work_order',
    undoRecords: ['MATRIX-WO-A', 'MATRIX-WO-B'],
    refused: /^KitStak WMS is not active on your plan right now/,
  },
  projects: {
    targetType: 'pm_project',
    record: '00000000-0000-4000-8000-0000000000b7',
    column: 'project_key',
    undoRecords: ['MATRIX-UNDO-A', 'MATRIX-UNDO-B'],
    refused: /^KitStak Projects is not active on your plan right now/,
  },
};
const LINK_APPS: readonly LinkApp[] = ['crm', 'wms', 'projects'];

/**
 * Runs with every app open, then puts the plan gate back as it was. Only the probe's own setup
 * runs this way (making a link or saving a job file again), never a gate it reads.
 */
async function allOpen<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.ENTITLEMENTS_DEV_ALLOW_ALL ?? '0';
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  try {
    return await run();
  } finally {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', before);
  }
}

/** The deals the CRM probe links, on a main deals board of the matrix workspace. They go with the org. */
async function seedDeals(org: MatrixOrg): Promise<void> {
  const pool = matrixPool();
  const insert = async (text: string, values: readonly unknown[]): Promise<string> =>
    (await pool.query<{ id: string }>(`${text} returning id`, [...values])).rows[0]!.id;
  try {
    const workspace = await insert(
      `insert into crm.workspaces (org_id, name, position) values ($1, 'Matrix', 'a0')`,
      [org.orgId],
    );
    const board = await insert(
      `insert into crm.boards (org_id, workspace_id, name, kind, position) values ($1, $2, 'Matrix deals', 'deals', 'a0')`,
      [org.orgId, workspace],
    );
    const group = await insert(
      `insert into crm.groups (org_id, board_id, title, position) values ($1, $2, 'Open', 'a0')`,
      [org.orgId, board],
    );
    for (const id of [PROBE.crm.record, ...PROBE.crm.undoRecords])
      await insert(
        `insert into crm.items (id, org_id, board_id, group_id, name, position) values ($1, $2, $3, $4, 'Matrix deal', 'a0')`,
        [id, org.orgId, board, group],
      );
  } finally {
    await pool.end();
  }
}

/**
 * One link per app on a job of the matrix workspace (made in `setup`), for the link change probe.
 * An unlink that passes its gate removes it, so the probe makes it again with every app open: a
 * gate that leaks then fails only in the configurations it leaks in.
 */
const matrixJob = { id: '' };
const matrixLinks: Record<LinkApp, string> = { crm: '', wms: '', projects: '' };
async function makeLink(org: MatrixOrg, app: LinkApp): Promise<void> {
  const { targetType, record } = PROBE[app];
  const links = await allOpen(() =>
    addJobLink(ctx(org), matrixJob.id, {
      targetType,
      targetId: record,
      importsTime: app === 'projects',
      title: `Matrix ${app} link`,
    }),
  );
  matrixLinks[app] = links.find((link) => link.targetType === targetType)?.id ?? '';
}

/**
 * Unlink of the app's link, "Count its time" on the Projects link, and the undo of a job file that
 * changed the app's link: `off` when the server refuses them for that app's access, `on` when they
 * pass. A refusal in another app's words is an error. None changes anything but Pulse's own rows.
 */
async function linkChangeGate(org: MatrixOrg, app: LinkApp): Promise<string> {
  const gate = async (run: () => Promise<unknown>): Promise<string> => {
    try {
      await run();
      return 'on';
    } catch (error) {
      if (error instanceof Error && PROBE[app].refused.test(error.message)) return 'off';
      throw error;
    }
  };
  const answers: [string, string][] = [];
  if (app === 'projects')
    answers.push([
      'setLinkImportsTime',
      await gate(() => setLinkImportsTime(ctx(org), matrixLinks.projects, true)),
    ]);
  const unlink = await gate(() => removeJobLink(ctx(org), matrixLinks[app]));
  if (unlink === 'on') await makeLink(org, app);
  answers.push(['removeJobLink', unlink]);
  answers.push(['undoImportBatch', await undoGate(org, app)]);
  const first = answers[0]![1];
  return answers.every(([, answer]) => answer === first)
    ? first
    : answers.map(([name, answer]) => `${name} ${answer}`).join(', ');
}

/**
 * Undoing a saved job file that changed a job's link puts the old link back, a link change like an
 * unlink. The probe keeps one such batch per app, each on its own job (made in `setup`), so each
 * undo changes only its own app's link: an undo that passes its gate uses it up, so the probe saves
 * the next one then, with every app open.
 */
const undoClient = { code: '' };
const undoJobs: Record<LinkApp, { id: string; number: string; record: string; batchId: string }> = {
  crm: { id: '', number: '', record: PROBE.crm.undoRecords[0], batchId: '' },
  wms: { id: '', number: '', record: PROBE.wms.undoRecords[0], batchId: '' },
  projects: { id: '', number: '', record: PROBE.projects.undoRecords[0], batchId: '' },
};
const otherRecord = (app: LinkApp, record: string): string => {
  const [a, b] = PROBE[app].undoRecords;
  return record === a ? b : a;
};
async function saveUndoBatch(org: MatrixOrg, app: LinkApp): Promise<void> {
  const job = undoJobs[app];
  const next = otherRecord(app, job.record);
  const csv = `job_number,name,client_code,${PROBE[app].column}\n${job.number},Matrix undo job,${undoClient.code},${next}`;
  const parsed = parseCsv(csv);
  await allOpen(async () => {
    const start = await createImportBatch(ctx(org), {
      stream: 'jobs',
      fileName: 'matrix-jobs.csv',
      fileSize: csv.length,
      headers: parsed.headers,
      delimiter: parsed.delimiter,
    });
    try {
      await appendImportRows(
        ctx(org),
        start.batch.id,
        parsed.rows.map((cells, index) => ({ n: parsed.rowNumbers[index] as number, cells })),
        { done: true },
      );
      await checkImportBatch(ctx(org), start.batch.id, { options: { mode: 'all_or_nothing' } });
      await commitImportBatch(ctx(org), start.batch.id);
    } catch (error) {
      // The batch is dropped so the workspace stays under its open limit.
      await discardImportBatch(ctx(org), start.batch.id);
      throw error;
    }
    job.batchId = start.batch.id;
    job.record = next;
  });
}
async function undoGate(org: MatrixOrg, app: LinkApp): Promise<string> {
  const job = undoJobs[app];
  try {
    await undoImportBatch(ctx(org), job.batchId);
  } catch (error) {
    if (error instanceof Error && PROBE[app].refused.test(error.message)) return 'off';
    throw error;
  }
  // The undo put the old record back. The next configuration needs a batch of its own to undo.
  job.batchId = '';
  job.record = otherRecord(app, job.record);
  await saveUndoBatch(org, app);
  return 'on';
}

/**
 * An app at the write use, two ways: what `integrationAvailability` answers (syncs, pickers,
 * Connected apps), and the server gates of a change to a link a job has in that app (unlink,
 * Projects' "Count its time", the undo of a job file that changed it). A gate dropped, moved below
 * full access or keyed on another app answers `on` (or another app's refusal) while the app is view
 * only or locked.
 */
const linkWrites = (id: string, app: LinkApp): MatrixCheck => ({
  surface: `cap:${id}#write`,
  expected: (s) => expectedCapability(id, s, { use: 'write', answers: 'level' }),
  actual: async (org) => {
    const found = await integrationAvailability(ctx(org), 'write');
    const level = levelOf(found[app], found.readOnly[app]);
    const links = await linkChangeGate(org, app);
    return links === (level === 'full' ? 'on' : 'off') ? level : `${level}, but the link changes ${links}`;
  },
});

const sibling = (id: string, app: 'crm' | 'wms' | 'projects', use: 'read' | 'write'): MatrixCheck => ({
  surface: use === 'read' ? `cap:${id}` : `cap:${id}#write`,
  expected: (s) => expectedCapability(id, s, { use, answers: 'level' }),
  actual: async (org) => {
    const found = await integrationAvailability(ctx(org), use);
    return levelOf(found[app], found.readOnly[app]);
  },
});

const checks: MatrixCheck[] = [
  { surface: 'gate', expected: (s) => expectedGate(s, 'pulse'), actual: (org) => orgPulseAccess(org.orgId) },
  {
    surface: 'page',
    expected: (s) => expectedGate(s, 'pulse'),
    actual: async (org) => {
      const view = await plan(org);
      if (view.access === 'locked') return view.lock ? 'locked' : 'locked without a lock screen';
      return view.access;
    },
  },
  {
    surface: 'api.read',
    expected: (s) => expectedApi(s, 'pulse', 'read'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'GET' }),
  },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'pulse', 'write'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'POST' }),
  },
  {
    surface: 'switcher',
    expected: (s) => expectedSwitcher(s, 'pulse'),
    actual: async (org) => {
      const [view, modules] = await Promise.all([plan(org), orgModuleFlags(org.orgId)]);
      const apps = switcherApps({
        current: 'pulse',
        urls: LOCAL_URLS,
        entitled: { ...modules, pulse: view.access !== 'locked' },
        planBadges: view.badges,
        notInPlan: [],
      });
      return switcherList(apps, 'pulse');
    },
  },
  sibling('pulse.crm.deals', 'crm', 'read'),
  linkWrites('pulse.crm.deals', 'crm'),
  sibling('pulse.wms.jobs', 'wms', 'read'),
  linkWrites('pulse.wms.jobs', 'wms'),
  sibling('pulse.projects.time', 'projects', 'read'),
  linkWrites('pulse.projects.time', 'projects'),
  {
    // The Programs entry of the menu, as the shell builds it.
    surface: 'cap:pulse.programs',
    expected: (s) => expectedCapability('pulse.programs', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => {
      const programs = await getProgramsAvailability(ctx(org));
      const nav = navFor('owner', true, { programs: programs.available });
      return nav.some((entry) => entry.id === 'programs') ? 'on' : 'off';
    },
  },
  {
    // The tracker's writes at full access only, three ways: the page offers Track in Pulse and
    // Sync now, `trackProgram` passes its server gate, and the program sync step passes its gate.
    // A gate moved to `read` (or dropped) answers `on` while Projects is view only and fails here.
    surface: 'cap:pulse.programs#write',
    expected: (s) => expectedCapability('pulse.programs', s, { use: 'write', answers: 'boolean' }),
    actual: async (org) => {
      const programs = await getProgramsAvailability(ctx(org));
      const offered = programs.available && !programs.readOnly ? 'on' : 'off';
      const [track, sync] = await Promise.all([trackGate(org), syncGate(org)]);
      return offered === track && track === sync
        ? offered
        : `offered ${offered}, trackProgram ${track}, syncPrograms ${sync}`;
    },
  },
  {
    surface: 'cap:pulse.labor.from_crew',
    expected: (s) =>
      expectedCapability('pulse.labor.from_crew', s, { use: 'closes_fallback', answers: 'boolean' }),
    actual: async (org) => ((await crewReady(ctx(org))) ? 'on' : 'off'),
  },
  {
    // The Ledger card on Connected apps: shown while Ledger is full or view only.
    surface: 'cap:pulse.ledger.feed',
    expected: (s) => expectedCapability('pulse.ledger.feed', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => ((await getLedgerConnection(ctx(org))).state === 'not_set_up' ? 'off' : 'on'),
  },
  {
    // The switch for Pulse's own repeating costs stays at the write use: a view only Ledger makes
    // no recurring bills, so Pulse makes them again. A move to `read` fails here.
    surface: 'cap:pulse.ledger.feed#write',
    expected: (s) => expectedCapability('pulse.ledger.feed', s, { use: 'write', answers: 'boolean' }),
    actual: async (org) => ((await ledgerMakesRepeats(ctx(org))) ? 'on' : 'off'),
  },
];

await describeMatrix(vitest, {
  app: 'pulse',
  warehouse: true,
  checks,
  setup: async (org) => {
    await seedDeals(org);
    // The jobs, their links and the saved job files are made with every app open, then the gate
    // goes back on.
    await allOpen(async () => {
      const client = await createClient(ctx(org), { name: 'Matrix client' });
      undoClient.code = client.code;
      const job = await createJob(ctx(org), { name: 'Matrix job', clientId: client.id, status: 'active' });
      matrixJob.id = job.id;
      for (const app of LINK_APPS) {
        await makeLink(org, app);
        const undoJob = undoJobs[app];
        const other = await createJob(ctx(org), {
          name: 'Matrix undo job',
          clientId: client.id,
          status: 'active',
          links: [
            { targetType: PROBE[app].targetType, targetId: undoJob.record, title: `Matrix undo ${app}` },
          ],
        });
        Object.assign(undoJob, { id: other.id, number: other.number });
        await saveUndoBatch(org, app);
      }
    });
    for (const app of LINK_APPS) {
      if (!matrixLinks[app]) throw new Error(`The matrix job has no ${app} link.`);
      if (!undoJobs[app].batchId) throw new Error(`The matrix undo job for ${app} has no saved batch.`);
    }
  },
  beforeEach: (org) => {
    session.current = ownerContext(org);
    clockOffset += 61_000;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
  },
});
