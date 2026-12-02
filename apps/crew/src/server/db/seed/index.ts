/**
 * `pnpm --filter kitstak-crew db:seed [--org=<slug>]` (docs/crew/SPEC.md section 10).
 *
 * Phase 0 seeds the setup rows for org `kitstak`: settings, sites MLT1 (default) and KS2 with the
 * Federal preset, and five areas per site. Phase 1 adds labor classes, the Brightway Staffing
 * agency, 48 people with their leads and logins, and the explicit Crew roles. Phase 2 adds shift templates, last week and
 * this week published and a draft of next week. Phase 3 adds a time clock per site, the MLT1 fence and
 * punches from the start of last week up to now. Phase 4 makes four punch edits with reasons, approves KS2 last
 * week and sends it to payroll once, and leaves MLT1 last week waiting on purpose (a forgotten clock out to fix).
 * Idempotent: run it as often as you like. `--reset-clock` first takes away the clock story (punches, fixes, time
 * cards, approvals, payroll files) so Phases 3 and 4 make it again with today's dates. Later phases
 * add punches and the `northwind-robotics` and `crew-only` stories.
 */
import { closeSeed, seedContext } from './context';
import { seedPhase0 } from './phase0';
import { SEED_PIN, seedPhase1 } from './phase1';
import { seedPhase2 } from './phase2';
import { seedPhase3 } from './phase3';
import { seedPhase4 } from './phase4';
import { resetClock } from './reset-clock';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const slug = argument('org') ?? 'kitstak';
  if (slug !== 'kitstak') throw new Error(`Phases 0 to 4 have a seed for org kitstak only (asked for ${slug}).`);
  const ctx = await seedContext(slug);
  const started = Date.now();
  const summary = await seedPhase0(ctx);
  process.stdout.write(`db:seed: phase 0 for ${slug} as ${ctx.userName} in ${Date.now() - started} ms ${JSON.stringify(summary)}\n`);
  const crew = await seedPhase1(ctx);
  process.stdout.write(`db:seed: phase 1 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(crew)}\n`);
  const schedule = await seedPhase2(ctx);
  process.stdout.write(`db:seed: phase 2 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(schedule)}\n`);
  if (process.argv.includes('--reset-clock')) {
    const reset = await resetClock(ctx.orgId);
    process.stdout.write(`db:seed: reset the clock story for ${slug} ${JSON.stringify(reset)}
`);
  }
  const clock = await seedPhase3(ctx, { appUrl: process.env.NEXT_PUBLIC_APP_URL ?? process.env.BETTER_AUTH_URL });
  process.stdout.write(`db:seed: phase 3 for ${slug} in ${Date.now() - started} ms ${JSON.stringify({ devices: clock.devices, punches: clock.punches })}\n`);
  for (const link of clock.kioskLinks) process.stdout.write(`db:seed: time clock ${link} (local dev only)\n`);
  const hours = await seedPhase4(ctx);
  process.stdout.write(`db:seed: phase 4 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(hours)}\n`);
  if (process.env.NODE_ENV !== 'production') process.stdout.write(`db:seed: every seeded person has kiosk PIN ${SEED_PIN} (local dev only)\n`);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`db:seed failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
