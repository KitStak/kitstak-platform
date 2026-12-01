import { runAgentAction } from '@/server/agent/endpoint';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Runs one allowlisted action with a platform API token. Never reads a cookie. */
export async function POST(request: Request, route: { params: Promise<{ action: string }> }) {
  return runAgentAction(request, (await route.params).action);
}
