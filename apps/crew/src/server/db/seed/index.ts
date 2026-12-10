/**
 * `pnpm --filter kitstak-crew db:seed [--org=<slug>]` (docs/crew/SPEC.md section 10).
 *
 * Phase 0 seeds the setup rows for org `kitstak`: settings, sites MLT1 (default) and KS2 with the
 * Federal preset, and five areas per site. Phase 1 adds labor classes, the Brightway Staffing
 * agency, 48 people with their leads and logins, and the explicit Crew roles. Phase 2 adds shift templates, last week and
 * this week published and a draft of next week. Phase 3 adds a time clock per site, the MLT1 fence and
 * punches from the start of last week up to now. Phase 4 makes four punch edits with reasons, approves KS2 last
 * week and sends it to payroll once, and leaves MLT1 last week waiting on purpose (a forgotten clock out to fix).
 * Phase 5 sets time off balances, makes 3 approved and 2 waiting time off requests, and runs the attendance day
 * rollover, which finds the story's lates, early out and no call no show from the punches. Phase 6 adds the
 * certification types, cards (2 ending within 30 days, 1 expired), skills and levels, what areas need, and a
 * Receiving shift next week with the expired card holder on it, then runs the card notices once. Phase 7 adds
 * the labor plan: target paces, the temp rate, work for the next 14 days and the last 7 at MLT1 with morning
 * snapshots, new work coming, and the story day (Tuesday next week at KS2: 85.00 hours, 11 needed, 8 in the draft, 3 short).
 * Phase 8 runs Sync now for every sibling app in this database (Pulse, Projects, WMS, CRM) and skips the rest.
 * Idempotent: run it as often as you like. `--reset-clock` first takes away the clock story (punches, fixes, time
 * cards, approvals, payroll files) so Phases 3 and 4 make it again with today's dates.
 *
 * `--org=northwind-robotics` and `--org=crew-only` seed the two small stories (small-orgs.ts): a California
 * build cell with daily overtime, double time and meal checks, and a co-packer with no other KitStak app
 * (the seed makes that workspace and its two logins first). Every seeded org gets a manual `crew` grant.
 * `--org=all` runs the three in turn.
 */
import { closeSeed, seedContext } from './context';
import { seedPhase0 } from './phase0';
import { SEED_PIN, seedPhase1 } from './phase1';
import { seedPhase2 } from './phase2';
import { seedPhase3 } from './phase3';
import { seedPhase4 } from './phase4';
import { seedPhase5 } from './phase5';
import { seedPhase6 } from './phase6';
import { seedPhase7 } from './phase7';
import { seedPhase8 } from './phase8';
import { resetClock } from './reset-clock';
import { isSmallOrgSlug, SMALL_ORG_PLANS, type SmallOrgSlug } from './small-org-plans';
import { CREW_ONLY_SLUG, ensureCrewOnlyOrg, grantSeedCrew } from './small-org-setup';
import { seedSmallOrg } from './small-orgs';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function seedSmall(slug: SmallOrgSlug): Promise<void> {
  const started = Date.now();
  if (slug === CREW_ONLY_SLUG) {
    const made = await ensureCrewOnlyOrg();
    process.stdout.write(`db:seed: workspace ${slug} ${made.made ? 'made' : 'found'} (${made.orgId})
`);
  }
  const ctx = await seedContext(slug);
  await grantSeedCrew(ctx.orgId);
  if (process.argv.includes('--reset-clock'))
    process.stdout
      .write(`db:seed: reset the clock story for ${slug} ${JSON.stringify(await resetClock(ctx.orgId))}
`);
  const summary = await seedSmallOrg(ctx, SMALL_ORG_PLANS[slug]);
  process.stdout
    .write(`db:seed: ${slug} as ${ctx.userName} in ${Date.now() - started} ms ${JSON.stringify(summary)}
`);
  if (summary.checks[0] !== 'ok') throw new Error(`${slug} checks failed: ${summary.checks.join('; ')}`);
}

async function main(): Promise<void> {
  const slug = argument('org') ?? 'kitstak';
  if (slug === 'all') {
    await seedKitstak();
    for (const small of ['northwind-robotics', 'crew-only'] as const) await seedSmall(small);
    return;
  }
  if (isSmallOrgSlug(slug)) return seedSmall(slug);
  if (slug !== 'kitstak')
    throw new Error(`The Crew seed knows kitstak, northwind-robotics and crew-only (asked for ${slug}).`);
  await seedKitstak();
}

async function seedKitstak(): Promise<void> {
  const slug = 'kitstak';
  const ctx = await seedContext(slug);
  await grantSeedCrew(ctx.orgId);
  const started = Date.now();
  const summary = await seedPhase0(ctx);
  process.stdout.write(
    `db:seed: phase 0 for ${slug} as ${ctx.userName} in ${Date.now() - started} ms ${JSON.stringify(summary)}\n`,
  );
  const crew = await seedPhase1(ctx);
  process.stdout.write(
    `db:seed: phase 1 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(crew)}\n`,
  );
  const schedule = await seedPhase2(ctx);
  process.stdout.write(
    `db:seed: phase 2 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(schedule)}\n`,
  );
  if (process.argv.includes('--reset-clock')) {
    const reset = await resetClock(ctx.orgId);
    process.stdout.write(`db:seed: reset the clock story for ${slug} ${JSON.stringify(reset)}
`);
  }
  const clock = await seedPhase3(ctx, {
    appUrl: process.env.NEXT_PUBLIC_APP_URL ?? process.env.BETTER_AUTH_URL,
  });
  process.stdout.write(
    `db:seed: phase 3 for ${slug} in ${Date.now() - started} ms ${JSON.stringify({ devices: clock.devices, punches: clock.punches })}\n`,
  );
  for (const link of clock.kioskLinks) process.stdout.write(`db:seed: time clock ${link} (local dev only)\n`);
  const hours = await seedPhase4(ctx);
  process.stdout.write(
    `db:seed: phase 4 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(hours)}\n`,
  );
  const attendance = await seedPhase5(ctx);
  process.stdout.write(
    `db:seed: phase 5 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(attendance)}\n`,
  );
  if (!attendance.checks[0]?.startsWith('ok'))
    throw new Error(`Phase 5 checks failed: ${attendance.checks.join('; ')}`);
  const skills = await seedPhase6(ctx);
  process.stdout.write(`db:seed: phase 6 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(skills)}
`);
  if (!skills.checks[0]?.startsWith('ok'))
    throw new Error(`Phase 6 checks failed: ${skills.checks.join('; ')}`);
  const plan = await seedPhase7(ctx);
  process.stdout.write(`db:seed: phase 7 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(plan)}
`);
  if (!plan.checks[0]?.startsWith('ok')) throw new Error(`Phase 7 checks failed: ${plan.checks.join('; ')}`);
  const synced = await seedPhase8(ctx);
  process.stdout.write(`db:seed: phase 8 for ${slug} in ${Date.now() - started} ms ${JSON.stringify(synced)}
`);
  if (!synced.checks[0]?.startsWith('ok'))
    throw new Error(`Phase 8 checks failed: ${synced.checks.join('; ')}`);
  if (process.env.NODE_ENV !== 'production')
    process.stdout.write(`db:seed: every seeded person has kiosk PIN ${SEED_PIN} (local dev only)\n`);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `db:seed failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
