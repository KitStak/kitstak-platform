/**
 * Health check (GL-6, ADR-024). Public, never cached, and only `{ status, app, database }`:
 *
 *   200 `ok`    the database answers.
 *   503 `down`  it does not (the cause goes to the log, not the response).
 *
 * No details such as version, migration or latency: the apps that show them ask for the health
 * token, and Projects has none yet. Never returns secrets or org data.
 */
import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { log } from '@/server/log';

export const dynamic = 'force-dynamic';

const APP = 'kitstak-projects';
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(): Promise<NextResponse> {
  try {
    await db.execute(sql`select 1`);
    return NextResponse.json({ status: 'ok', app: APP, database: 'ok' }, { headers: NO_STORE });
  } catch (error) {
    log.error('health check failed', { route: 'GET /api/health', err: error });
    return NextResponse.json(
      { status: 'down', app: APP, database: 'down' },
      { status: 503, headers: NO_STORE },
    );
  }
}
