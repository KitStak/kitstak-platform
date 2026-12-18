// T-19 §2.4. Revisit the same seeded records with the missing sibling and with
// exactly the release pair enabled. No hard-coded row UUIDs survive a reseed.
import { ok } from 'node:assert/strict';

export async function checkFlows({ page, app, configuration, capture, slug, origin, expect }) {
  const show = (path, ready, name) => capture(path, ready, [app, configuration, name].join('-'));
  const absent = (selector) => expect(page.locator(selector)).toHaveCount(0);
  // Arm all observers before opening the record. The cards hydrate independently.
  const read = async (apiPath) => {
    const response = await page.waitForResponse(
      (r) => r.request().method() === 'GET' && r.url() === origin + apiPath,
    );
    ok(response.ok());
    return (await response.json()).data;
  };
  if (app === 'crm' && configuration === 'C-01') {
    await show('/' + slug + '/crm/pipeline', '[data-testid="crm-metric-open"]', 'pipeline');
  }
  if (app === 'crew' && configuration === 'C-16') {
    await show('/time', '[data-testid="time-week-label"]', 'time');
  }
  if (app === 'pulse') {
    if (configuration === 'C-08') {
      await show('/jobs/J-1026', '[data-testid="job-overview"]', 'job');
      await absent('a[href="/programs"]');
    }
    if (configuration === 'C-12') {
      await show('/programs', '[data-testid="program-row"]', 'programs');
    }
  }
  if (app === 'projects' && ['C-04', 'C-05'].includes(configuration)) {
    const crm = configuration === 'C-05';
    // Projects can prime its React Query cache during server rendering.
    // Check the API explicitly even when the browser needs no follow-up read.
    const overview =
      '[data-testid="project-overview"]:not(:has([aria-label="Loading client"],[aria-label="Loading profit from KitStak Pulse"]))';
    await show('/p/ORN', crm ? overview + ' [data-testid="c360-deal-name"]' : overview, 'overview');
    const body = await page.evaluate(async () => {
      const session = await (await fetch('/api/auth/get-session')).json();
      const response = await fetch('/api/v1/projects/ORN/customer-360', {
        headers: { 'x-org-id': session.session.activeOrganizationId },
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok) throw new Error('Project customer lookup failed');
      const { data } = await response.json();
      return { available: data.available, crm: Boolean(data.crm), notes: data.risks.length };
    });
    ok(body.available.crm === crm && body.crm === crm);
    if (body.notes) {
      // Streaming may seed CRM before the header hydrates. The health
      // popover must still become interactive and show the loaded notes.
      await page
        .locator('button[data-testid="health-chip"],button[data-testid="health-mismatch"]')
        .first()
        .click();
      await expect(page.getByTestId('health-customer-notes').locator('li')).toHaveCount(
        Math.min(4, body.notes),
      );
      await page.keyboard.press('Escape');
    }
    if (!crm) await absent('[data-testid="customer-360"]');
  }
  if (app === 'ledger' && ['C-32', 'C-40'].includes(configuration)) {
    const pulse = configuration === 'C-40';
    const source = 'a[href="/invoices/new?from=pulse"]';
    await show('/invoices', pulse ? source : '[data-testid="tab-open"]', 'invoices');
    await absent('a[href="/invoices/new?from=wms"], [data-testid="from-program"]');
    if (pulse) {
      await show(
        '/invoices/new?from=pulse',
        'section:has(button:has-text("Draft invoice for")) li',
        'pulse-work',
      );
    } else {
      await absent(source);
      await show('/reports/cash', '[data-testid="cash-report"]', 'cash');
    }
  }
  if (app === 'wms') {
    const record = async (path, selector, name) => {
      await show(path, selector, name);
      const href = await page.locator(selector).first().getAttribute('href');
      ok(href && new URL(href, origin).origin === origin && href.startsWith(path + '/'));
      return href;
    };
    if (configuration === 'C-03') {
      const path = await record('/clients', 'tr[data-row-id] a[href^="/clients/"]', 'clients');
      const [crm, projects, pulse] = await Promise.all([
        read('/api' + path + '/crm'),
        read('/api' + path + '/projects'),
        read('/api' + path + '/pulse'),
        show(path, '[data-testid="client-app-prompt-crm"], [data-testid="client-app-link-crm"]', 'crm'),
      ]);
      ok(crm.available === true);
      ok(projects.available === false && projects.projects.length === 0);
      ok(pulse.available === false && pulse.client === null && pulse.jobs.length === 0);
      await absent(
        '[data-testid^="client-app-prompt-projects"], [data-testid^="client-app-link-projects"], [data-testid^="client-app-prompt-pulse"], [data-testid^="client-app-link-pulse"]',
      );
    }
    if (configuration === 'C-02' || configuration === 'C-34') {
      const ledger = configuration === 'C-34';
      const bill = '2611010000000005';
      const path = await record(
        '/billing/reports',
        'a[href^="/billing/reports/"]:has-text("' + bill + '")',
        'bills',
      );
      const [body] = await Promise.all([
        read('/api/billing-reports/' + path.split('/').pop() + '/ledger'),
        show(path, ledger ? 'p:has-text("On invoice") a' : 'text=' + bill, 'bill'),
      ]);
      ok(body.available === ledger && Boolean(body.invoice) === ledger);
      if (!ledger) await absent('p:has-text("On invoice") a,button:has-text("Send to Ledger")');
    }
  }
}
