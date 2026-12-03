import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { db } from '@/server/db';
import { env } from '@/server/env';
import { runLedgerPastDueScanAllOrgs } from '@/server/services/ledger-bridge';

/**
 * Vercel Cron, once a day (vercel.json), with CRON_SECRET set: runs the automation trigger "An
 * account is past due by N days" for every org that has one (docs/ledger/SPEC.md 9.6). Reads KitStak
 * Ledger through the bridge, days only; does nothing for an org Ledger is not open to.
 */
export const dynamic = 'force-dynamic';

function authorized(request: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(request.headers.get('authorization') ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json(
      { ok: false, error: { code: 'UNAUTHENTICATED', message: 'This route is for the scheduler.' } },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const result = await runLedgerPastDueScanAllOrgs(db);
  return NextResponse.json({ ok: true, data: result }, { headers: { 'Cache-Control': 'no-store' } });
}
