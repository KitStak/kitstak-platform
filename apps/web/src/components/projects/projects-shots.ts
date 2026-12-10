/**
 * Screenshot slots on /projects. Each is the running Projects app with its demo data, light theme,
 * WebP under 200 KB in public/projects/shots. The hero is the board shot the menus and the app tour
 * use. src/components/product/app-shot-files.test.ts checks every file is on disk with its size and alt.
 */
import type { AppShotSlot } from '../product/app-shot';
import { APP_SHOTS } from '../nav/app-shots';

const BOARD = APP_SHOTS.projects!;

export const PROJECTS_SHOTS = {
  hero: {
    screen: 'Project board',
    note: 'Tasks by status with labels, owners and due dates.',
    file: BOARD.src,
    width: BOARD.width,
    height: BOARD.height,
    alt: BOARD.alt,
  },
  templates: {
    screen: 'Templates',
    note: 'Plans with their statuses, tasks and rules, ready to start.',
    file: '/projects/shots/templates.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Projects template gallery: a robot pilot playbook, product launch, client onboarding, warehouse go-live, sales deal handoff, two-week sprint, event plan and marketing campaign, each with its statuses, tasks and automations.',
  },
  automations: {
    screen: 'Recipes',
    note: 'Rules that ship with the app, one click to use.',
    file: '/projects/shots/recipes.webp',
    width: 1232,
    height: 568,
    alt: 'KitStak Projects automation recipes: tell the owner when work is done, remind people the day before, raise the alarm on late work, finish the parent when all subtasks are done, and tell the team when a linked CRM deal changes stage.',
  },
  stack: {
    screen: 'Project overview',
    note: 'The customer from the CRM and the job profit from Pulse, on the project.',
    file: '/projects/shots/customer.webp',
    width: 1600,
    height: 1000,
    alt: 'A KitStak Projects overview for a pick-assist rollout: the customer live from the CRM with the won deal, its value, contacts and other deals, then profit by job from Pulse with revenue, cost and margin.',
  },
  crossApp: {
    screen: 'From CRM and WMS',
    note: 'A rule running in the workspace, the projects it started from won deals, and the recipes to add more.',
    file: '/projects/shots/cross-app.webp',
    width: 1232,
    height: 600,
    alt: 'KitStak Projects cross-app rules: "Start a project when a deal is won" is on and has started three projects from won CRM deals. Below it, recipes for deal won, receipt discrepancy and count variance.',
  },
} as const satisfies Readonly<Record<string, AppShotSlot>>;
