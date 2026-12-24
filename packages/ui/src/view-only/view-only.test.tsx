import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PlanBannerNotice } from '../plan-banner';
import {
  READ_LABEL,
  VIEW_ONLY_MESSAGE,
  ViewOnlyGuard,
  ViewOnlyPage,
  WRITE_COMMAND,
  WRITE_COMMAND_OPERATIONS,
  WRITE_LABEL,
  controlLabel,
  isWayOut,
  isWriteLabel,
  isWritePath,
  leavesApp,
} from './index';

const ENDED: PlanBannerNotice = {
  kind: 'trial_ended',
  tone: 'danger',
  text: 'Your free trial ended on Dec 7. Your data is safe. Pick a plan to keep working.',
  action: { label: 'Pick a plan', href: 'https://portal.test/billing/plan?from=pulse' },
  testId: 'plan-notice-trial_ended',
};
const MEMBER: PlanBannerNotice = {
  ...ENDED,
  text: 'This app is view only right now. Ask Maya Chen to pick a plan.',
  action: null,
};

describe('isWritePath', () => {
  it('matches a create screen by its whole path or by its end, and nothing else', () => {
    expect(isWritePath('/jobs/new', ['/jobs/new'])).toBe(true);
    expect(isWritePath('/jobs/new/', ['/jobs/new'])).toBe(true);
    expect(isWritePath('/acme/jobs/new', ['/jobs/new'])).toBe(true);
    expect(isWritePath('/jobs', ['/jobs/new'])).toBe(false);
    expect(isWritePath('/jobs/new/review', ['/jobs/new'])).toBe(false);
    expect(isWritePath('/projects/new', [/^\/projects\/new(\/|$)/])).toBe(true);
    expect(isWritePath('/projects', [])).toBe(false);
    expect(isWritePath('/projects')).toBe(false);
  });
});

describe('WRITE_COMMAND, for an app where a record name is itself a control', () => {
  const write = (label: string) => isWriteLabel(label, WRITE_COMMAND);

  it('knows the fixed write labels of the CRM and Projects', () => {
    for (const label of [
      'Add task',
      '+ Add a task here',
      'New deal',
      'New task in Projects',
      'Add member',
      'Invite / 7',
      'Import from CSV or Excel',
      'Create Pulse job',
      'Delete board…',
      'Archive',
      'Save changes',
      'Save as template',
      'Approve quote',
      'Assign to me',
      'Log work',
    ])
      expect(write(label), label).toBe(true);
  });

  it('never takes the name of a task, a deal or a board for a write control', () => {
    for (const label of [
      'Approve the budget for second-supplier samples',
      'Update the pricing page',
      'New York warehouse',
      'Add barcode scanner to line 3',
      'Import duties Q4',
      'Transfer Logistics Inc',
      'New task board for Acme',
      'Edit-a-thon',
    ]) {
      expect(isWriteLabel(label, WRITE_LABEL), label).toBe(true);
      expect(write(label), label).toBe(false);
    }
  });

  it("still leaves a person's own view alone", () => {
    for (const label of ['Add filter', 'Save view', 'Remove sort', 'Export'])
      expect(write(label), label).toBe(false);
  });
});

describe('WRITE_COMMAND_OPERATIONS, for Pulse, Crew, Ledger and the WMS (F-211)', () => {
  const write = (label: string) => isWriteLabel(label, WRITE_COMMAND_OPERATIONS);

  it('knows their write labels, with a count, a slash or brackets in them too', () => {
    for (const label of [
      'Add LP capacity',
      'Bulk import/update',
      'Assign/unassign user-client',
      'Create retailer (UCC) label',
      'Create 12 labels',
      'Transfer 1,200 rows',
      'Save labor rules',
      'Import paid hours',
      'Remove this break check',
      'New recurring bill',
      'Delete the jobs if not started',
      'Edit',
      '+ New order',
    ])
      expect(write(label), label).toBe(true);
  });

  it('never takes the name of a vendor, a client, a product or a rule for a write control', () => {
    for (const label of [
      'Transfer Logistics Inc',
      'New Balance Athletics',
      'New York warehouse',
      'Create & Barrel Home',
      'Assign Dallas orders to line 2',
      'Import Specialists of Ohio',
      'Edit-a-thon',
    ]) {
      expect(isWriteLabel(label, WRITE_LABEL), label).toBe(true);
      expect(write(label), label).toBe(false);
    }
  });

  it("still leaves a person's own view alone, and its words out of the CRM and Projects", () => {
    for (const label of ['Add filter', 'Save view', 'Edit columns', 'Export'])
      expect(write(label), label).toBe(false);
    expect(isWriteLabel('Receive purchase orders', WRITE_COMMAND)).toBe(false);
    expect(write('Receive purchase orders')).toBe(true);
  });
});

describe('isWriteLabel', () => {
  const write = (label: string) => isWriteLabel(label, WRITE_LABEL, READ_LABEL);

  it('knows the labels that start a change in the WMS and in Pulse', () => {
    for (const label of [
      'Create client',
      'Add client',
      'Bulk import/update',
      'Import clients',
      'Update clients',
      'Add a labor class',
      'Save the rate',
      'Save',
      'Edit',
      'New job',
      'Log work',
      'Log many days',
      'Delete',
      '+ Add user',
      'Create warehouse',
      'Duplicate',
      'Upload',
      'Change status',
    ])
      expect(write(label), label).toBe(true);
  });

  it("leaves reading, exporting and a person's own view alone", () => {
    for (const label of [
      'Export',
      'Open',
      'Newest first',
      'Add filter',
      'Save view',
      'Save as view',
      'Edit columns',
      'New tab',
      'Restore defaults',
      'Remove Status filter',
      'Save filter',
      'Create new view',
      'Import and export',
      'Import details',
      'Change Log',
      'Change Password',
      'Connected apps',
      'Search',
      'Close',
      'Cancel',
      'Pick a plan',
      '',
    ])
      expect(write(label), label).toBe(false);
  });

  it('tells a group that is a record from a group in a filter (F-225)', () => {
    for (const label of [
      'Create product group',
      'Create location group',
      'New product group',
      'Edit location group',
      'New group',
      'Add group above',
      'Rename group',
      'Duplicate this group',
      'Delete group',
    ])
      for (const rule of [WRITE_LABEL, WRITE_COMMAND_OPERATIONS])
        expect(isWriteLabel(label, rule), label).toBe(true);
    for (const label of ['Add group', 'Remove group', 'Remove condition group', 'Edit group by'])
      expect(write(label), label).toBe(false);
  });

  it('reads the label a person sees, then the one a screen reader says', () => {
    expect(controlLabel({ textContent: '  Create\n   client ', getAttribute: () => null })).toBe(
      'Create client',
    );
    expect(
      controlLabel({ textContent: '', getAttribute: (name) => (name === 'aria-label' ? 'Add user' : null) }),
    ).toBe('Add user');
    expect(controlLabel({ textContent: null, getAttribute: () => null })).toBe('');
  });
});

/** A stand in for an element: `inside` lists the selectors of its ancestors, `href` makes it a link. */
function fakeControl(options: { inside?: readonly string[]; href?: string } = {}): Element {
  const link = options.href ? { href: options.href, getAttribute: () => options.href ?? null } : null;
  return {
    closest(selector: string) {
      if (selector === 'a[href]') return link;
      return selector.split(',').some((part) => (options.inside ?? []).includes(part.trim())) ? {} : null;
    },
  } as unknown as Element;
}

describe('the way out of view only is never held back (review round 4)', () => {
  const here = 'http://localhost:3000/dashboard';

  it('the banner button labels are write labels, which is why the banner must be left alone', () => {
    // "Add WMS" and "Update card" match `WRITE_LABEL`. Before the fix the guard dimmed them and
    // caught the first press. The label rule stays as it is; the banner is exempt by where it sits.
    expect(isWriteLabel('Add WMS', WRITE_LABEL, READ_LABEL)).toBe(true);
    expect(isWriteLabel('Update card', WRITE_LABEL, READ_LABEL)).toBe(true);
  });

  it('leaves the plan banner, the lock screen and the app switcher alone', () => {
    expect(isWayOut(fakeControl({ inside: ['.ks-planbanner'] }))).toBe(true);
    expect(isWayOut(fakeControl({ inside: ['.ks-planlock-frame'] }))).toBe(true);
    expect(isWayOut(fakeControl({ inside: ['.ks-appswitcher-menu'] }))).toBe(true);
    expect(isWayOut(fakeControl({ inside: ['[data-plan-way-out]'] }))).toBe(true);
    expect(isWayOut(fakeControl({ inside: ['.ks-viewonly'] }))).toBe(true);
    expect(isWayOut(fakeControl({ inside: ['[data-plan-read]'] }))).toBe(true);
  });

  it('a button of the app itself is not a way out', () => {
    expect(isWayOut(fakeControl())).toBe(false);
    expect(isWayOut(fakeControl({ inside: ['.some-toolbar'] }))).toBe(false);
  });

  it('a link to the Portal leaves the app, a link inside the app does not', () => {
    expect(
      leavesApp(fakeControl({ href: 'http://localhost:3300/billing/plan?add=wms&from=wms' }), here),
    ).toBe(true);
    expect(
      leavesApp(
        fakeControl({ href: 'https://kitstak.app/billing?fix=payment' }),
        'https://wms.kitstak.app/dashboard',
      ),
    ).toBe(true);
    expect(leavesApp(fakeControl({ href: 'http://localhost:3000/jobs/new' }), here)).toBe(false);
    expect(leavesApp(fakeControl({ href: '/jobs/new' }), here)).toBe(false);
    expect(leavesApp(fakeControl(), here)).toBe(false);
    expect(leavesApp(null, here)).toBe(false);
    // No page address (server render): nothing is called a way out by accident.
    expect(leavesApp(fakeControl({ href: 'https://kitstak.app/billing' }), '')).toBe(false);
  });
});

describe('ViewOnlyPage', () => {
  it('shows the banner words and button in the page, with a way back', () => {
    const html = renderToStaticMarkup(<ViewOnlyPage notice={ENDED} homeHref="/jobs" />);
    expect(html).toContain('class="ks-viewonly-page"');
    expect(html).toContain('Your plan is view only right now');
    expect(html).toContain('Your free trial ended on Dec 7. Your data is safe. Pick a plan to keep working.');
    expect(html).toContain(
      '<a href="https://portal.test/billing/plan?from=pulse" class="ks-viewonly-primary" data-testid="view-only-action">Pick a plan</a>',
    );
    expect(html).toContain(
      '<a href="/jobs" class="ks-viewonly-secondary" data-testid="view-only-back">Go back</a>',
    );
    expect(html).not.toContain('<dialog');
  });

  it('a member with no billing rights sees who to ask and no pay button', () => {
    const html = renderToStaticMarkup(<ViewOnlyPage notice={MEMBER} />);
    expect(html).toContain('Ask Maya Chen to pick a plan.');
    expect(html).not.toContain('view-only-action');
  });
});

describe('ViewOnlyGuard', () => {
  it('renders nothing while the plan is not view only', () => {
    expect(
      renderToStaticMarkup(
        <ViewOnlyGuard active={false} notice={ENDED} pathname="/jobs/new" writePaths={['/jobs/new']} />,
      ),
    ).toBe('');
  });

  it('repeats the banner words and the banner button', () => {
    const html = renderToStaticMarkup(
      <ViewOnlyGuard active notice={ENDED} pathname="/jobs" writePaths={['/jobs/new']} />,
    );
    expect(html).toContain('Your plan is view only right now');
    expect(html).toContain('Your free trial ended on Dec 7. Your data is safe. Pick a plan to keep working.');
    expect(html).toContain(
      '<a href="https://portal.test/billing/plan?from=pulse" class="ks-viewonly-primary" data-testid="view-only-action">Pick a plan</a>',
    );
    expect(html).toContain('data-mode="dialog"');
    expect(html).toContain('data-testid="view-only-close"');
  });

  it('a member with no billing rights sees who to ask and no pay button', () => {
    const html = renderToStaticMarkup(<ViewOnlyGuard active notice={MEMBER} pathname="/jobs" />);
    expect(html).toContain('Ask Maya Chen to pick a plan.');
    expect(html).not.toContain('view-only-action');
  });

  it('falls back to the one shared sentence when there is no banner', () => {
    expect(renderToStaticMarkup(<ViewOnlyGuard active notice={null} pathname="/" />)).toContain(
      VIEW_ONLY_MESSAGE,
    );
  });

  it('on a create screen it covers the page and offers a way back instead of Close', () => {
    const html = renderToStaticMarkup(
      <ViewOnlyGuard
        active
        notice={ENDED}
        pathname="/jobs/new"
        writePaths={['/jobs/new']}
        homeHref="/jobs"
      />,
    );
    expect(html).toContain('data-mode="page"');
    expect(html).toContain(
      '<a href="/jobs" class="ks-viewonly-secondary" data-testid="view-only-back">Go back</a>',
    );
    expect(html).not.toContain('view-only-close');
  });

  it('opens no dialog for a create screen when the app shell shows the message in the page', () => {
    const html = renderToStaticMarkup(
      <ViewOnlyGuard
        active
        notice={ENDED}
        pathname="/jobs/new"
        writePaths={['/jobs/new']}
        writePage="inline"
      />,
    );
    expect(html).toContain('data-mode="dialog"');
    expect(html).toContain('view-only-close');
  });

  it('uses no dash and keeps sentences short', () => {
    expect(VIEW_ONLY_MESSAGE).not.toMatch(/[–—]|-{2}/);
    for (const sentence of VIEW_ONLY_MESSAGE.split(/(?<=[.?!])\s+/))
      expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
  });
});
