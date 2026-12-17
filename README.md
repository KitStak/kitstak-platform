<p align="center">
  <a href="https://kitstak.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/kitstak-lockup-cream.png">
      <img src="apps/web/public/brand/kitstak-lockup-navy.png" alt="KitStak" width="280">
    </picture>
  </a>
</p>

<h3 align="center">Put the whole operation on one stack.</h3>

<p align="center">
  CRM, WMS, Projects, Pulse, Crew and Ledger for kitting, 3PL and contract packaging shops.<br>
  One sign-in, one list of customers and items, and you only pay for the apps you use.
</p>

<p align="center">
  <a href="https://kitstak.com"><b>Website</b></a> ·
  <a href="https://kitstak.com/products">Products</a> ·
  <a href="https://kitstak.com/pricing">Pricing</a> ·
  <a href="https://kitstak.com/docs">Docs</a> ·
  <a href="https://kitstak.com/security">Security</a> ·
  <a href="https://kitstak.com/get-started">Start a free trial</a>
</p>

<p align="center">
  <a href="https://github.com/KitStak/kitstak-platform/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/KitStak/kitstak-platform/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-Supabase-4169E1?style=flat-square&logo=postgresql&logoColor=white">
  <img alt="Turborepo" src="https://img.shields.io/badge/Turborepo-pnpm-EF4444?style=flat-square&logo=turborepo&logoColor=white">
  <img alt="Deployed on Vercel" src="https://img.shields.io/badge/Deployed%20on-Vercel-000000?style=flat-square&logo=vercel&logoColor=white">
  <img alt="MCP server" src="https://img.shields.io/badge/MCP-server-D97757?style=flat-square">
  <img alt="License: proprietary" src="https://img.shields.io/badge/license-proprietary-555555?style=flat-square">
</p>

<p align="center">
  <a href="https://kitstak.com">
    <img src=".github/assets/hero.webp" alt="The KitStak home page" width="100%">
  </a>
</p>

<details>
<summary><b>Contents</b></summary>

- [Why KitStak](#why-kitstak)
- [What's new](#whats-new)
- [The apps](#the-apps)
- [A look inside](#a-look-inside)
- [How the apps work together](#how-the-apps-work-together)
- [Architecture](#architecture)
- [Integrations](#integrations)
- [API tokens and AI agents](#api-tokens-and-ai-agents)
- [Security and privacy](#security-and-privacy)
- [Built with](#built-with)
- [Running it locally](#running-it-locally)
- [What's in the repo](#whats-in-the-repo)
- [Docs](#docs)
- [Reporting a security problem](#reporting-a-security-problem)
- [History](#history)
- [License](#license)

</details>

## Why KitStak

Sales is in one tool, the floor in another, payroll hours in a third and project work in a
spreadsheet. In most kitting and 3PL shops nobody knows which jobs made money until the books close.

A won deal can start a shipment request for the linked customer. Your warehouse team
reviews the items and shipping details in WMS before creating an order. A Projects build
can also start a work order. Approved Crew hours can flow into Pulse jobs.

Each app also works on its own. Start with the WMS, add the CRM next quarter, and your clients are
already there.

## What's new

The highlights since the last README, newest first. The full list is in the
[commit history](https://github.com/KitStak/kitstak-platform/commits/main).

| When     | What changed                                                                                                                                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dec 2026 | **QA fix list.** A full QA pass on Dec 1 became a [master fix list](docs/MASTER_FIX_LIST.md) of 75 items. Every P0 and P1 item has a fix merged, and a browser retest is in [`docs/retest-2026-12-09`](docs/retest-2026-12-09/RETEST.md).                                                                                                         |
| Dec 2026 | **CI and review on every pull request.** Every app is type checked, linted and unit tested against a real Postgres, one job per app, with a Prettier check on top ([`ci.yml`](.github/workflows/ci.yml)). Claude reviews each PR against the repo rules in [`CLAUDE.md`](CLAUDE.md), and Dependabot sends weekly dependency and security updates. |
| Dec 2026 | **WMS integrations.** A store and carrier catalog with official brand marks. Shopify orders follow the store SKU mapping and pick up cancellations and edits on download.                                                                                                                                                                         |
| Dec 2026 | **Portal home.** A search box across every app you have, and an answer box for questions like "profit last month" or "overhead last month". The answers are computed from your own data on our servers. No AI provider sees it.                                                                                                                   |
| Dec 2026 | **Overhead.** One view of what it costs to keep the doors open, across Pulse, Ledger and the Portal.                                                                                                                                                                                                                                              |
| Dec 2026 | **Crew and Ledger launch** as paid apps. Crew covers people, shifts, the time clock, attendance, skills and labor planning. Ledger covers invoices, collections, bills, expenses, bank reconciliation and month-end close.                                                                                                                        |
| Dec 2026 | **API tokens and agent writes.** Personal API tokens with scopes, and the [KitStak MCP server](tools/kitstak-mcp) can now change CRM, Projects, Pulse, Crew and Ledger data through the apps, always as a dry run first.                                                                                                                          |
| Nov 2026 | **Programs.** Recurring work on one price card, planned as builds in Projects, billed by the month and tracked for profit in Pulse.                                                                                                                                                                                                               |
| Nov 2026 | **One look across the apps.** A shared dashboard layout, quieter pages, on-brand email and docs for every app at [kitstak.com/docs](https://kitstak.com/docs).                                                                                                                                                                                    |

## The apps

| App                                                                                                                           | What it does                                                                                                                                                                                             | Lives in                         |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| <img src="apps/web/public/brand/apps/kitstak-icon-warehouse.svg" width="32" height="32" alt="" align="absmiddle"> **WMS**     | Receiving, inventory, orders, picking, packing, shipping and returns. Per-client catalogs, kits, work orders, cycle counts and 3PL billing. Every organization gets its own warehouse in its own schema. | [`apps/wms`](apps/wms)           |
| <img src="apps/web/public/brand/apps/kitstak-icon-crm.svg" width="32" height="32" alt="" align="absmiddle"> **CRM**           | Accounts, leads and deals on boards your team shapes. Automations for the follow-ups, dashboards for the reporting, and the warehouse orders and shipments on every account.                             | [`apps/crm`](apps/crm)           |
| <img src="apps/web/public/brand/apps/kitstak-icon-projects.svg" width="32" height="32" alt="" align="absmiddle"> **Projects** | Tasks, timelines and workload for the work between a deal and a delivery. Views, cycles, goals, templates, recipes and Programs.                                                                         | [`apps/projects`](apps/projects) |
| <img src="apps/web/public/brand/apps/kitstak-icon-pulse.svg" width="32" height="32" alt="" align="absmiddle"> **Pulse**       | Profit by job, job type, client and extra service. Log units and hours each day and see which open jobs are losing money, and why. Overhead and month close.                                             | [`apps/pulse`](apps/pulse)       |
| <img src="apps/web/public/brand/apps/kitstak-icon-crew.svg" width="32" height="32" alt="" align="absmiddle"> **Crew**         | People, shifts, a time clock and kiosk, attendance, skills and certifications, and a labor plan that shows the gap between the work coming and the people scheduled.                                     | [`apps/crew`](apps/crew)         |
| <img src="apps/web/public/brand/apps/kitstak-icon-ledger.svg" width="32" height="32" alt="" align="absmiddle"> **Ledger**     | Invoices and collections, vendor bills, expenses, bank reconciliation, profit and loss, balance sheet and month-end close. Syncs with QuickBooks Online.                                                 | [`apps/ledger`](apps/ledger)     |
| <img src="apps/web/public/brand/apps/kitstak-icon-portal.svg" width="32" height="32" alt="" align="absmiddle"> **Portal**     | The front door: sign-in, the app launcher, search and answers across every app, billing, API tokens and organization settings.                                                                           | [`apps/portal`](apps/portal)     |

The marketing site at [kitstak.com](https://kitstak.com) lives in [`apps/web`](apps/web).

## A look inside

Every screen below is the running app with demo data.

<table>
  <tr>
    <td width="50%"><a href="https://kitstak.com/wms"><img src=".github/assets/screens/wms.webp" alt="KitStak WMS"></a><p align="center"><b>WMS</b> · Dock. Shelf. Door.</p></td>
    <td width="50%"><a href="https://kitstak.com/crm"><img src=".github/assets/screens/crm.webp" alt="KitStak CRM"></a><p align="center"><b>CRM</b> · Track it. Chase it. Close it.</p></td>
  </tr>
  <tr>
    <td width="50%"><a href="https://kitstak.com/projects"><img src=".github/assets/screens/projects.webp" alt="KitStak Projects"></a><p align="center"><b>Projects</b> · Plan it. Run it. Land it.</p></td>
    <td width="50%"><a href="https://kitstak.com/pulse"><img src=".github/assets/screens/pulse.webp" alt="KitStak Pulse"></a><p align="center"><b>Pulse</b> · Know which jobs make money.</p></td>
  </tr>
  <tr>
    <td width="50%"><a href="https://kitstak.com/crew"><img src=".github/assets/screens/crew.webp" alt="KitStak Crew"></a><p align="center"><b>Crew</b> · The right people on the floor.</p></td>
    <td width="50%"><a href="https://kitstak.com/ledger"><img src=".github/assets/screens/ledger.webp" alt="KitStak Ledger"></a><p align="center"><b>Ledger</b> · Close the month on time.</p></td>
  </tr>
  <tr>
    <td width="50%"><a href="https://kitstak.com"><img src=".github/assets/screens/portal.webp" alt="KitStak Portal"></a><p align="center"><b>Portal</b> · Every app, one sign-in.</p></td>
    <td width="50%"><a href="https://kitstak.com/pulse"><img src=".github/assets/screens/pulse-dark.webp" alt="KitStak Pulse in dark mode"></a><p align="center"><b>Dark mode</b> · In every app.</p></td>
  </tr>
</table>

## How the apps work together

Sharing a workspace does not turn on every integration. An owner chooses which handoffs to enable.
Each app checks the current plan, permissions and source record before creating anything.

- **Approved pricing.** Review a deal's customer and price in CRM. Approve the quote and export it
  for standalone use. When quote conversion is enabled, open the approved quote in Projects and
  confirm creation of a private project. The approval alone does not create a project or invoice.
- **Won deals.** Winning a deal does not place an order. With shipment requests enabled, start a
  request from a won deal with a linked warehouse customer. Choose the items and delivery details
  in WMS and confirm there. A missing prerequisite leaves the deal won. A Projects recipe can also
  respond to a win when the workspace has configured it.
- **Builds.** Use **Request work order in WMS** on an eligible Projects build. The warehouse
  reviews the linked customer, kit and quantity before creating the work order. Work can continue
  in Projects when WMS is unavailable.
- **Job labor.** Enable Crew job hours in Pulse before approving a week in Crew. Sync approved
  hours in Pulse to see the time on the linked jobs. Unassigned hours stay unassigned. The sync
  preserves manual entries and closed months. Enabling it does not backfill earlier approvals.

Other integrations include warehouse issues linked to Projects tasks, Ledger costs in Pulse and
program billing. Access to a related record still requires permission in its app.

## Architecture

```mermaid
flowchart TB
  subgraph apps [Seven apps, each deployed on its own]
    direction LR
    portal[Portal] ~~~ crm[CRM] ~~~ wms[WMS] ~~~ projects[Projects] ~~~ pulse[Pulse] ~~~ crew[Crew] ~~~ ledger[Ledger]
  end

  subgraph shared [Shared packages]
    direction LR
    auth["auth<br/>one session"] ~~~ ent["entitlements + billing<br/>who has which app"] ~~~ bridges["pm, pulse, crew and<br/>ledger bridges"] ~~~ engine["programs-engine<br/>prices and plans"] ~~~ ui["ui + mail<br/>tokens, icons, email"]
  end

  subgraph db [One Postgres database]
    direction LR
    core[(core)] ~~~ crmdb[(crm)] ~~~ wmsdb[(wms, one per org)] ~~~ pm[(pm)] ~~~ pulsedb[(pulse)] ~~~ crewdb[(crew)] ~~~ ledgerdb[(ledger)]
  end

  agent["KitStak MCP server<br/>for AI agents"] -.->|"read-only role"| db
  agent -.->|"API token, through the apps"| apps
  apps --> shared
  shared --> db
  apps -->|"each app's own schema"| db
```

- **One sign-in.** [Better Auth](https://www.better-auth.com), with one session cookie shared by every app. Only the Portal and the CRM accept new sign-ups.
- **One core.** `core` holds organizations, people, customers, items, entitlements, billing and API tokens. Each app keeps its own data in its own schema, and the WMS gives every organization a schema of its own.
- **Licensing.** `@kitstak/entitlements` decides which organization can open which app. Billing runs through Stripe in `@kitstak/billing`, and two or more apps get the bundle discount.
- **No HTTP between apps.** Apps read each other's tables through small bridge packages. A bridge answers "not available" when the other app isn't there, so every app also runs alone.

## Integrations

| Area           | Connects to                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Sales channels | Shopify, Amazon, Walmart, WooCommerce, eBay, Etsy and TikTok Shop. Magento, BigCommerce, CartRover and Loop Returns are in beta. |
| Shipping       | UPS, FedEx, Stamps.com, ShipStation, EasyPost and Shippo, plus custom carriers.                                                  |
| Accounting     | QuickBooks Online, from Ledger.                                                                                                  |
| Payments       | Stripe, for KitStak subscriptions. Card numbers never reach KitStak.                                                             |
| Email          | Resend, through `@kitstak/mail`.                                                                                                 |
| Sign-in        | Email and password, email codes, Google and Microsoft in the Portal. Single sign-on for the WMS.                                 |
| AI agents      | Claude and other MCP clients, through the [KitStak MCP server](tools/kitstak-mcp).                                               |

## API tokens and AI agents

**Personal API tokens.** Anyone can make a token in the Portal and pick what it may do: read or
write, for each of CRM, Projects, Pulse, Crew and Ledger. A token never does more than the person who
made it, it always expires (90 days at most), and revoking it works on the next request.

**The KitStak MCP server** in [`tools/kitstak-mcp`](tools/kitstak-mcp) lets Claude and other MCP
clients answer questions across the WMS, CRM and Projects, like "which orders are late for Acme?" or
"how many of this kit can we build?".

- It reads through a database role that can only read, with a short query timeout, and it refuses to start on a role that could write. It can't see passwords, sessions, tokens or integration keys.
- Every tool runs fixed queries. The agent never writes SQL.
- With an API token it can also change data, but only through the apps, as you. Every change is a dry run first, and nothing runs until you agree.
- It never deletes. It archives, cancels or retires instead.

## Security and privacy

KitStak holds our customers' orders, inventory, people, books and billing, so security is built in
from the start rather than added later. The summary is below, and
[kitstak.com/security](https://kitstak.com/security) has the customer-facing version.

<details open>
<summary><b>Accounts and sign-in</b></summary>

- Passwords are stored only as salted scrypt hashes. The rules ask for a strong password and refuse common ones, the email name and the company name.
- After 5 wrong passwords the account locks for 15 minutes. A locked account and a wrong password get the same answer, and the timing doesn't give either away.
- Sign-in, sign-up, resets and codes are rate limited, and the limits are shared across every server.
- Session cookies are HTTP-only, same-site and secure. Sessions are checked against the database on every request, so signing out, resetting a password or switching someone off ends their access right away.
- Someone who is switched off is blocked at every app, not just one.

</details>

<details open>
<summary><b>Keeping organizations apart</b></summary>

- Every request is scoped to the signed-in person's organization and role.
- The WMS gives every organization its own Postgres schema. A query that misses the schema fails rather than reading someone else's warehouse.
- Crew and Ledger add database row-level security on top, so the database itself refuses another organization's rows.
- 3PL client users only ever see their own client's data.

</details>

<details open>
<summary><b>Secrets, payments and files</b></summary>

- Store, carrier, sign-on and QuickBooks credentials are encrypted with AES-256-GCM before they are saved. Screens only ever show the last 4 characters.
- API tokens are stored only as a SHA-256 hash and shown once.
- Card details stay with Stripe. KitStak keeps only the brand, the last 4 digits and the expiry date.
- Webhooks from Stripe and QuickBooks are signature checked, and the webhooks KitStak sends are signed.
- Uploaded files live in private storage and are only served through the app, after a permission check.
- Every app refuses to start in production without a strong sign-in secret.

</details>

<details open>
<summary><b>Your data</b></summary>

- Your data is never sold and never used to train AI models. The search and answer box on the Portal runs on our own servers, with no outside AI provider.
- The WMS, CRM, Pulse, Crew and Ledger export your data to CSV.
- Audit logs record sign-ins, permission denials, billing changes and every write made with an API token.

</details>

<details open>
<summary><b>How we build</b></summary>

- Every pull request is type checked, linted and unit tested against a real Postgres, one CI job per app, with read-only permissions and no secrets.
- Dependabot opens security updates as soon as an advisory lands, and grouped dependency updates every week.
- Strict TypeScript everywhere, and input validated with Zod at the edges.
- Security headers on every app: HSTS, no framing, no sniffing and a strict referrer policy. CRM, Pulse, Crew and Ledger also send a per-request nonce Content Security Policy.
- Written security reviews, like the [auth review](docs/security/auth-review-2026-11-11.md), with every finding tracked to a fix.

</details>

Found a problem? See [Reporting a security problem](#reporting-a-security-problem).

## Built with

| Layer         | What we use                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| App framework | [Next.js 16](https://nextjs.org) (App Router, Turbopack) and React 19                                       |
| Language      | TypeScript, strict everywhere                                                                               |
| Data          | PostgreSQL on [Supabase](https://supabase.com), [Drizzle ORM](https://orm.drizzle.team), Zod for validation |
| Auth          | [Better Auth](https://www.better-auth.com), one session across all apps                                     |
| Billing       | [Stripe](https://stripe.com) subscriptions, one price catalog shared by the site, sign-up and billing       |
| Email         | [Resend](https://resend.com) through `@kitstak/mail`, React Email templates                                 |
| UI            | Tailwind CSS 4, Radix, TanStack Table and Query, Recharts                                                   |
| Agents        | [Model Context Protocol](https://modelcontextprotocol.io) server in `tools/kitstak-mcp`                     |
| Testing       | Vitest, PGlite and Playwright, plus axe accessibility checks in the WMS                                     |
| Monorepo      | [Turborepo](https://turborepo.com) and pnpm workspaces                                                      |
| Hosting       | [Vercel](https://vercel.com), one project per app, functions next to the database                           |

## Running it locally

You need **Node 22.12 or newer** (see `.nvmrc`) and **pnpm 10**. You don't need Docker. The CRM ships
an embedded Postgres that every app shares in development.

```bash
git clone https://github.com/KitStak/kitstak-platform.git
cd kitstak-platform
pnpm install
```

Make a `.env.local` for each app. The script writes one per app with a shared sign-in secret made on
your machine, and never touches a file you already have. Crew and Ledger can copy the Projects file
with their own URL (`http://localhost:3800` and `http://localhost:3700`).

```bash
bash deploy/dev/env-init.sh
```

Start the database, then migrate in this order. Later apps read tables the earlier ones create.

```bash
pnpm --filter kitstak-crm db:start         # embedded Postgres on :5544, safe to run twice

pnpm --filter kitstak-crm db:migrate
pnpm --filter kitstak-wms db:migrate
pnpm --filter @kitstak/db db:migrate       # core: orgs, people, customers, items, entitlements
pnpm --filter kitstak-projects db:migrate
pnpm --filter kitstak-pulse db:migrate
pnpm --filter kitstak-crew db:migrate
pnpm --filter kitstak-ledger db:migrate
```

Seed whichever apps you want to click around in, then start them:

```bash
pnpm --filter kitstak-crm db:seed
pnpm --filter kitstak-wms db:seed
pnpm --filter kitstak-projects db:seed
pnpm --filter kitstak-pulse db:seed        # the biggest demo, give it a moment
pnpm --filter kitstak-crew db:seed
pnpm --filter kitstak-ledger db:seed

pnpm dev                                   # every app at once
```

| App      | Command             | URL                   |
| -------- | ------------------- | --------------------- |
| Portal   | `pnpm dev:portal`   | http://localhost:3300 |
| CRM      | `pnpm dev:crm`      | http://localhost:3100 |
| WMS      | `pnpm dev:wms`      | http://localhost:3000 |
| Projects | `pnpm dev:projects` | http://localhost:3400 |
| Pulse    | `pnpm dev:pulse`    | http://localhost:3500 |
| Ledger   | `pnpm dev:ledger`   | http://localhost:3700 |
| Crew     | `pnpm dev:crew`     | http://localhost:3800 |
| Website  | `pnpm dev:web`      | http://localhost:3600 |

Most app READMEs list their demo logins and the scripts only that app has.

> [!NOTE]
> Fresh checkouts use LF for text files. Older Windows checkouts may have CRLF migration files.
> If a migration hash differs, compare it with a fresh checkout of the same revision before proceeding.
> Keep applied migrations and their recorded hashes intact.

### Verify a demo workspace

Use the [plan and role fixtures](packages/config-matrix/scripts/dev-plan.md) on a disposable seed to
exercise a standalone or integrated app. For local screenshots, start the app and run
`node deploy/dev/shot.mjs --app crew --manifest` with the seeded owner. Replace `crew` with the
[app whose routes you want to verify](deploy/dev/shot-routes.mjs). The checks require an authenticated
page in the expected organization. Keep screenshots and browser sessions out of Git.

### Everyday commands

```bash
pnpm typecheck      # tsc in every app and package
pnpm lint           # ESLint
pnpm test           # Vitest
pnpm build          # production builds
pnpm format         # Prettier
```

To run one app's checks, filter by its package name, for example `pnpm --filter kitstak-wms test`.

## What's in the repo

```
apps/
  portal/            sign-in, launcher, search, billing, API tokens, organization settings
  crm/               accounts, deals, boards, automations
  wms/               receiving, inventory, orders, shipping, returns, 3PL billing
  projects/          tasks, timelines, workload, Programs
  pulse/             profit by job, client and service, overhead
  crew/              people, shifts, time clock, attendance, labor plan
  ledger/            invoices, bills, bank, month-end close
  web/               kitstak.com and its docs
packages/
  auth/              Better Auth setup shared by every app
  billing/           price catalog, quotes, Stripe, plan state, billing email
  db/                the core schema, its migrations and API tokens
  entitlements/      which organization has which app
  mail/              platform email through Resend
  programs-engine/   prices, accrual, schedules and forecasts for Programs
  pm-bridge/         read and link Projects data from the other apps
  pulse-bridge/      read and link Pulse job profit from the other apps
  crew-bridge/       read Crew hours, people and certifications from the other apps
  ledger-bridge/     read Ledger costs and access from the other apps
  ui/                design tokens, logos, app icons, the app switcher, dashboards
  config/            shared tsconfig and Vitest presets
tools/
  kitstak-mcp/       the MCP server for AI agents
docs/                specs, contracts and runbooks (see below)
deploy/              env sync, CI database setup and local dev helpers
```

More on each package in [`packages/README.md`](packages/README.md).

## Docs

| Topic                                      | Where                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Every doc, and whether it is still current | [`docs/README.md`](docs/README.md)                                                                       |
| Deploying to Vercel                        | [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)                                                               |
| Sign-up, trials and billing                | [`docs/billing/SPEC.md`](docs/billing/SPEC.md), [`docs/billing/CONTRACTS.md`](docs/billing/CONTRACTS.md) |
| Onboarding and demo workspaces             | [`docs/integration/ONBOARDING.md`](docs/integration/ONBOARDING.md)                                       |
| Projects and Programs                      | [`docs/projects/SPEC.md`](docs/projects/SPEC.md), [`docs/programs/SPEC.md`](docs/programs/SPEC.md)       |
| Pulse                                      | [`docs/pulse/SPEC.md`](docs/pulse/SPEC.md)                                                               |
| Crew                                       | [`docs/crew/SPEC.md`](docs/crew/SPEC.md), [`docs/crew/CONTRACTS.md`](docs/crew/CONTRACTS.md)             |
| Ledger                                     | [`docs/ledger/SPEC.md`](docs/ledger/SPEC.md)                                                             |
| WMS multi-tenancy                          | [`apps/wms/docs/MULTI_TENANCY.md`](apps/wms/docs/MULTI_TENANCY.md)                                       |
| MCP server and API tokens                  | [`tools/kitstak-mcp/README.md`](tools/kitstak-mcp/README.md)                                             |
| Dashboard layout shared by every app       | [`docs/design/UI-CLEANUP.md`](docs/design/UI-CLEANUP.md)                                                 |
| QA fix list                                | [`docs/MASTER_FIX_LIST.md`](docs/MASTER_FIX_LIST.md)                                                     |
| Customer docs                              | [kitstak.com/docs](https://kitstak.com/docs)                                                             |

## Reporting a security problem

If you find a security problem, please email **hello@kitstak.com** with "Security" in the subject
instead of opening a public issue. See [`SECURITY.md`](SECURITY.md) for what to include and what
happens next.

## History

The CRM and the WMS started as separate repos, [KitStak/KitStakCRM](https://github.com/KitStak/KitStakCRM)
and [KitStak/KitStakWMS](https://github.com/KitStak/KitStakWMS). Both were brought in with
`git subtree`, so their full commit history is still here. Projects, Pulse, Crew and Ledger were
built in this repo.

## License

Copyright © 2026 KitStak. All rights reserved.

The code is public so you can read it. It isn't open source, and no license to use, copy, modify or
redistribute it is granted. If you'd like to run KitStak, [start a free trial](https://kitstak.com/get-started)
or [get in touch](https://kitstak.com/contact).
