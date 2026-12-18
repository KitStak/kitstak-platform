import { apiRoute } from '@/server/http/api';
import { requireProject } from '@/server/domain';
import { searchPulseJobs } from '@/server/integrations/pulse-profit';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/v1/programs/pulse-jobs?q=&purpose=bills_to|related&program=|programId=|build=&customer=
 *
 * Open Pulse jobs for the "Link a Pulse job" picker (programs, builds and projects, F-66). The
 * picker asked this path before it was served, so it always said Pulse jobs could not be listed.
 * `customer` (a shared customer id) narrows the list to that client's jobs when Pulse has the client.
 */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => {
    const purpose = searchParams.get('purpose') === 'related' ? 'related' : 'bills_to';
    const key = searchParams.get('program');
    let programId = searchParams.get('programId');
    if (!programId && key) programId = (await requireProject(ctx, { key })).project.id;
    const target = searchParams.get('build')
      ? { kind: 'build' as const, programId: null }
      : { kind: 'program' as const, programId: programId && UUID.test(programId) ? programId : null };
    return searchPulseJobs(ctx, {
      q: searchParams.get('q') ?? '',
      purpose,
      customerId: searchParams.get('customer'),
      target,
    });
  },
  { permission: 'core.org.read', provider: () => 'pulse' },
);
