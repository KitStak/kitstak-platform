/**
 * The configuration matrix for Pulse (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher, the Programs menu
 * entry, and every sibling gate Pulse owns, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-pulse test:matrix` against DATABASE_URL.
 */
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
const handler = apiRoute(async () => ({ ok: true }));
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

/**
 * A Projects link on a job of the matrix workspace (made in `setup`), for the link change probe.
 * An unlink that passes its gate removes it, so the probe makes it again (Projects is full then).
 */
const MATRIX_PROJECT = '00000000-0000-4000-8000-0000000000b7';
const matrixLink = { jobId: '', linkId: '' };
async function makeProjectLink(org: MatrixOrg): Promise<void> {
  const links = await addJobLink(ctx(org), matrixLink.jobId, {
    targetType: 'pm_project',
    targetId: MATRIX_PROJECT,
    importsTime: true,
    title: 'Matrix project',
  });
  matrixLink.linkId = links.find((link) => link.targetType === 'pm_project')?.id ?? '';
}

/**
 * "Count its time" and unlink on that Projects link: `off` when the server refuses them for
 * Projects' access, `on` when they pass. Neither changes anything but Pulse's own link row.
 */
const LINK_REFUSED = /^KitStak Projects is not active on your plan right now/;
async function linkChangeGate(org: MatrixOrg): Promise<string> {
  const gate = async (run: () => Promise<unknown>): Promise<string> => {
    try {
      await run();
      return 'on';
    } catch (error) {
      if (error instanceof Error && LINK_REFUSED.test(error.message)) return 'off';
      throw error;
    }
  };
  const time = await gate(() => setLinkImportsTime(ctx(org), matrixLink.linkId, true));
  const unlink = await gate(() => removeJobLink(ctx(org), matrixLink.linkId));
  if (unlink === 'on') await makeProjectLink(org);
  const undo = await undoGate(org);
  return time === unlink && unlink === undo
    ? time
    : `setLinkImportsTime ${time}, removeJobLink ${unlink}, undoImportBatch ${undo}`;
}

/**
 * Undoing a saved job file that changed a job's Projects link puts the old link back, a link change
 * like an unlink. The probe keeps one such batch on a second job (made in `setup`): an undo that
 * passes its gate uses it up, so the probe saves the next one then (Projects is full then).
 */
const undoJob = { id: '', number: '', clientCode: '', project: 'MATRIX-UNDO-A', batchId: '' };
async function saveUndoBatch(org: MatrixOrg): Promise<void> {
  const next = undoJob.project === 'MATRIX-UNDO-A' ? 'MATRIX-UNDO-B' : 'MATRIX-UNDO-A';
  const csv = `job_number,name,client_code,project_key\n${undoJob.number},Matrix undo job,${undoJob.clientCode},${next}`;
  const parsed = parseCsv(csv);
  const start = await createImportBatch(ctx(org), {
    stream: 'jobs',
    fileName: 'matrix-jobs.csv',
    fileSize: csv.length,
    headers: parsed.headers,
    delimiter: parsed.delimiter,
  });
  await appendImportRows(
    ctx(org),
    start.batch.id,
    parsed.rows.map((cells, index) => ({ n: parsed.rowNumbers[index] as number, cells })),
    { done: true },
  );
  try {
    await checkImportBatch(ctx(org), start.batch.id, { options: { mode: 'all_or_nothing' } });
    await commitImportBatch(ctx(org), start.batch.id);
  } catch (error) {
    // Refused below full access: the batch is dropped so the workspace stays under its open limit.
    await discardImportBatch(ctx(org), start.batch.id);
    throw error;
  }
  undoJob.batchId = start.batch.id;
  undoJob.project = next;
}
async function undoGate(org: MatrixOrg): Promise<string> {
  // A batch is missing only after an undo passed where the next one could not be saved (Projects
  // below full access, so that undo should have been refused). Saving one works again at full.
  if (!undoJob.batchId) {
    try {
      await saveUndoBatch(org);
    } catch {
      return 'not probed (no batch since an earlier undo passed below full access)';
    }
  }
  try {
    await undoImportBatch(ctx(org), undoJob.batchId);
  } catch (error) {
    if (error instanceof Error && LINK_REFUSED.test(error.message)) return 'off';
    throw error;
  }
  undoJob.batchId = '';
  undoJob.project = undoJob.project === 'MATRIX-UNDO-A' ? 'MATRIX-UNDO-B' : 'MATRIX-UNDO-A';
  await saveUndoBatch(org).catch(() => undefined);
  return 'on';
}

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
  sibling('pulse.crm.deals', 'crm', 'write'),
  sibling('pulse.wms.jobs', 'wms', 'read'),
  sibling('pulse.wms.jobs', 'wms', 'write'),
  sibling('pulse.projects.time', 'projects', 'read'),
  {
    // Projects at the write use, two ways: what `integrationAvailability` answers (syncs, pickers,
    // Connected apps), and the server gates of a Projects link's "Count its time", unlink, and the
    // undo of a job file that changed it. A
    // gate dropped or moved below full access answers `on` while Projects is view only.
    surface: 'cap:pulse.projects.time#write',
    expected: (s) => expectedCapability('pulse.projects.time', s, { use: 'write', answers: 'level' }),
    actual: async (org) => {
      const found = await integrationAvailability(ctx(org), 'write');
      const level = levelOf(found.projects, found.readOnly.projects);
      const links = await linkChangeGate(org);
      return links === (level === 'full' ? 'on' : 'off') ? level : `${level}, but the link changes ${links}`;
    },
  },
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
    // The job and its Projects link are made with every app open, then the gate goes back on.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    try {
      const client = await createClient(ctx(org), { name: 'Matrix client' });
      const job = await createJob(ctx(org), { name: 'Matrix job', clientId: client.id, status: 'active' });
      matrixLink.jobId = job.id;
      await makeProjectLink(org);
      const other = await createJob(ctx(org), {
        name: 'Matrix undo job',
        clientId: client.id,
        status: 'active',
        links: [{ targetType: 'pm_project', targetId: undoJob.project, title: 'Matrix undo project' }],
      });
      Object.assign(undoJob, { id: other.id, number: other.number, clientCode: client.code });
      await saveUndoBatch(org);
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    }
    if (!matrixLink.linkId) throw new Error('The matrix job has no Projects link.');
    if (!undoJob.batchId) throw new Error('The matrix undo job has no saved batch.');
  },
  beforeEach: (org) => {
    session.current = ownerContext(org);
    clockOffset += 61_000;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
  },
});
