// Authenticated smoke routes for seeded organizations. Entry zero is the landing page.
// Wait for actual page content instead of accepting a shell, skeleton or sign-in form.
export const routes = {
  portal: [{ path: '/', ready: '[data-testid="launcher-search"]' }],
  crm: [
    { path: '/:org', ready: '[data-testid="home-page"]:not(:has(.ks-skeleton, [data-testid="home-retry"]))' },
  ],
  wms: [{ path: '/dashboard', ready: '[data-testid="dashboard-cards"]' }],
  projects: [
    {
      path: '/',
      ready:
        '[data-testid="home"]:not(:has([aria-busy="true"])) [data-testid="home-greeting"]:not(.opacity-0)',
    },
  ],
  pulse: [
    {
      path: '/',
      ready: '[data-testid="home-view"]:not(:has([aria-busy="true"])), [data-testid="home-first-run"]',
    },
  ],
  crew: [
    { path: '/', ready: '[data-testid="home-open-today"]' },
    { path: '/time', ready: '[data-testid="time-week-label"]' },
  ],
  ledger: [
    { path: '/', ready: '[data-testid="money-headline"]' },
    { path: '/invoices', ready: '[data-testid="tab-open"]' },
  ],
};
