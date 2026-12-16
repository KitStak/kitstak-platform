import { apiCsvRoute } from '@/server/http/api';
import { exportSetupStream } from '@/server/domain/setup-csv';
import { exportBookFile } from '@/server/domain/doc-exports';
import { SETUP_STREAMS, STREAMS } from '@/server/csv/streams';

/** `GET /api/v1/export/<file>.csv` (SPEC 7.1): the setup lists and the books, in the columns the import reads. */
export const GET = apiCsvRoute<{ file: string }>(
  async ({ ctx, params }) => {
    const stream = SETUP_STREAMS.find((id) => STREAMS[id].file === params.file);
    if (stream) return exportSetupStream(ctx, stream);
    return exportBookFile(ctx, params.file);
  },
  { permission: ['export:run'] },
);
