import { describeAgent } from '@/server/agent/endpoint';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What the platform API token of this request is and may run (the MCP server asks at startup). */
export async function GET(request: Request) {
  return describeAgent(request);
}
