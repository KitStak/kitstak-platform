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
    width: 1600,
    height: 640,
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
    note: 'Workspace rules that watch the other apps.',
    file: '/projects/shots/cross-app.webp',
    width: 1600,
    height: 560,
    alt: 'KitStak Projects cross-app recipes: deal won starts the work from the CRM, receipt discrepancy opens an urgent task from the WMS, and count variance opens a task to investigate.',
  },
} as const satisfies Readonly<Record<string, AppShotSlot>>;
