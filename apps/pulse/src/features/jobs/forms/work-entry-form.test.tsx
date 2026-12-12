/**
 * Scrapped and Overtime in the day form (fix F-27). On a job a program in Projects feeds (from builds
 * or the warehouse bill) they hide, unless the day already holds a value, so nothing saved goes out
 * of sight. On any other job they show as before.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ProductionEntryDTO } from '@/lib/types';
import type { WorkDay } from '../work-days';
import { WorkEntryForm } from './work-entry-form';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/log/entries',
  useSearchParams: () => new URLSearchParams(),
}));

const row = (overtimeHours: string): ProductionEntryDTO =>
  ({
    id: 'e1',
    version: 1,
    jobId: 'j1',
    workDate: '2026-12-10',
    shift: 'day',
    laborClassId: 'lc1',
    pmTaskId: null,
    headcount: '3.00',
    hours: '22.50',
    setupHours: '0.00',
    overtimeHours,
    unitsGood: '322.000',
    unitsScrap: '0.000',
    unitsRework: '0.000',
  }) as unknown as ProductionEntryDTO;

const day = (scrap: string, overtime: string): WorkDay =>
  ({
    workDate: '2026-12-10',
    rows: [row(overtime)],
    unitsGood: '322.000',
    unitsScrap: scrap,
    headcount: '3.00',
    hours: '22.50',
    setupHours: '0.00',
    overtimeHours: overtime,
    hoursConfirmed: true,
    laborCostCents: null,
    rateCents: null,
    needsRate: false,
    locked: false,
    pace: null,
    notes: [],
  }) as unknown as WorkDay;

const render = (workDay: WorkDay, extrasHidden: boolean) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <WorkEntryForm
        jobId="j1"
        unit="units"
        day={workDay}
        days={[workDay]}
        today="2026-12-11"
        shiftHours="8"
        laborClasses={[{ id: 'lc1', name: 'Packer' } as never]}
        defaultLaborClassId="lc1"
        onSaved={() => undefined}
        onOpenDay={() => undefined}
        extrasHidden={extrasHidden}
      />
    </TooltipProvider>,
  );

describe('WorkEntryForm Scrapped and Overtime (F-27)', () => {
  it('shows both on a job no program feeds', () => {
    const html = render(day('0.000', '0.00'), false);
    expect(html).toContain('data-testid="work-scrap"');
    expect(html).toContain('data-testid="work-overtime"');
  });

  it('hides both on a fed job when the day holds none', () => {
    const html = render(day('0.000', '0.00'), true);
    expect(html).not.toContain('data-testid="work-scrap"');
    expect(html).not.toContain('data-testid="work-overtime"');
    expect(html).toContain('data-testid="work-people"');
  });

  it('keeps a saved value in sight on a fed job', () => {
    const html = render(day('3.000', '1.50'), true);
    expect(html).toContain('data-testid="work-scrap"');
    expect(html).toContain('data-testid="work-overtime"');
  });
});
