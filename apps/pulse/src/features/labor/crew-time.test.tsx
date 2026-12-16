import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
const renderPanel = (node: React.ReactNode) =>
  renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

vi.mock('@/features/shell/shell-context', () => ({ useShell: () => ({ can: () => true }) }));
vi.mock('@/lib/hooks/use-action', () => ({ useServerAction: () => ({ pending: false }) }));
vi.mock('@/lib/hooks/use-data', () => ({
  useJobs: () => ({}),
  useSites: () => ({}),
  useMemberRoles: () => ({}),
}));
vi.mock('@/features/log/other-time', () => ({}));
vi.mock('@/features/views/saved-views-bar', () => ({}));
vi.mock('@/components/charts/charts.css', () => ({}));
vi.mock('@/server/actions/floor', () => ({
  createDeviceLinkAction: vi.fn(),
  renewDeviceLinkAction: vi.fn(),
  revokeDeviceLinkAction: vi.fn(),
  setMyKioskPinAction: vi.fn(),
  savePunchesAction: vi.fn(),
  deletePunchesAction: vi.fn(),
  restorePunchesAction: vi.fn(),
}));
vi.mock('@/server/actions/settings', () => ({}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/features/log/floor-hooks', () => ({
  floorKeys: { deviceLinks: () => [], myPin: () => [] },
  useMyKioskPin: () => ({}),
  usePunches: () => ({
    data: [
      {
        id: 'p',
        source: 'manual',
        workDate: '2026-01-01',
        employeeCode: 'Past worker',
        hours: '8',
        overtimeHours: '0',
      },
      {
        id: 'c',
        source: 'crew',
        workDate: '2026-01-01',
        employeeCode: 'Crew worker',
        hours: '8',
        overtimeHours: '0',
      },
    ],
  }),
  useDeviceLinks: () => ({
    data: [
      { id: 'active', name: 'Tablet', status: 'active', expiresAt: '2026-12-31' },
      { id: 'inactive', name: 'Spare', status: 'expired' },
    ],
  }),
}));

const { PunchesPanel } = await import('./time-view');
const { DeviceLinksPanel } = await import('../kiosk/device-links-panel');

it('keeps past punches visible and reopens manual and file controls when Crew is unavailable', () => {
  const render = (crewTime: boolean) =>
    renderPanel(
      <PunchesPanel
        crewTime={crewTime}
        sites={[]}
        laborClasses={[]}
        siteId={null}
        from="2026-01-01"
        to="2026-01-01"
        today="2026-01-01"
      />,
    );
  const closed = render(true);
  expect(closed).toContain('Past worker');
  expect(closed).toContain('correct time in Crew');
  const standalone = render(false);
  expect(standalone).toContain('Crew worker');
  expect(standalone).not.toContain('Remove the punch of Crew worker');
  for (const label of ['Add a punch', 'Import a time clock file', 'Remove the punch of Past worker']) {
    expect(closed).not.toContain(label);
    expect(standalone).toContain(label);
  }
});

it('pauses kiosk creation and renewal without preventing revocation or changing wall displays', () => {
  const render = (kind: 'wall' | 'kiosk', crewTime: boolean) =>
    renderPanel(<DeviceLinksPanel kind={kind} crewTime={crewTime} />);
  const closed = render('kiosk', true);
  expect(closed).toContain('Turn off Tablet');
  expect(closed).toContain('Paused');
  const standalone = render('kiosk', false);
  const wall = render('wall', true);
  for (const label of ['Make a link', 'Turn on for 90 days']) {
    expect(closed).not.toContain(label);
    expect(standalone).toContain(label);
    expect(wall).toContain(label);
  }
});

const readiness = vi.hoisted(() => vi.fn());
vi.mock('@/server/domain', () => ({
  crewReady: readiness,
  getImportBatch: async () => ({ stream: 'time_punches', streamName: 'Time punches' }),
}));
vi.mock('@/server/page', () => ({ pulsePage: async () => ({ ctx: {}, access: { role: 'owner' } }) }));
vi.mock('@/features/imports/import-center', () => ({}));
vi.mock('@/features/imports/import-upload', () => ({ ImportUpload: () => <div>Upload file</div> }));
vi.mock('@/features/imports/import-batch', () => ({
  ImportBatch: ({ crewTime }: { crewTime: boolean }) => <div>{crewTime ? 'View only' : 'Edit import'}</div>,
}));

it('closes direct punch uploads and edits while leaving paid hours available', async () => {
  const { NewImportPage, ImportBatchPage } = await import('@/features/imports/imports-page');
  const upload = async (stream: string) =>
    renderPanel(await NewImportPage({ searchParams: Promise.resolve({ stream }) }));
  const history = async () =>
    renderPanel(await ImportBatchPage({ params: Promise.resolve({ batchId: 'demo' }) }));
  readiness.mockResolvedValue(true);
  expect(await upload('time_punches')).toContain('correct worked time in Crew');
  expect(await upload('paid_hours')).toContain('Upload file');
  expect(await history()).toContain('View only');
  readiness.mockResolvedValue(false);
  expect(await upload('time_punches')).toContain('Upload file');
  expect(await history()).toContain('Edit import');
});
