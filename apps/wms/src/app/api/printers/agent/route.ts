/** `GET /api/printers/agent` — downloads the Direct Print agent (`kitstak-print-agent.mjs`), bound to this server's origin. */
import { fileResponse } from '@kitstak/auth/route-responses';
import { defineRoute } from '@/server/api/define-route';
import { PRINT_AGENT_FILENAME, printAgentSource } from '@/server/print-agent';

export const GET = defineRoute({
  permission: 'session',
  handler: ({ request }) => {
    const origin = new URL(request.url).origin;
    return fileResponse({
      fileName: PRINT_AGENT_FILENAME,
      contentType: 'text/javascript; charset=utf-8',
      body: printAgentSource(origin),
    });
  },
});
