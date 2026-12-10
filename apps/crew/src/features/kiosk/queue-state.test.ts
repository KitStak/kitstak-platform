import { describe, expect, it } from 'vitest';
import type { KioskPerson } from '@/server/domain/kiosk-public';
import type { QueuedPunch } from './kiosk-store';
import { withQueue } from './queue-state';

const person: KioskPerson = {
  id: 'p1',
  number: '100',
  name: 'Maria L.',
  firstName: 'Maria',
  badgeHash: null,
  language: 'es',
  state: 'off',
  since: null,
  areaId: null,
  breakKind: null,
  usualAreaId: null,
  today: null,
  next: [],
  hasPin: true,
};
const queued = (kind: QueuedPunch['kind'], time: string, extra: Partial<QueuedPunch> = {}): QueuedPunch => ({
  clientRef: `k-${kind}-${time}`,
  personId: 'p1',
  kind,
  breakKind: kind === 'break_start' ? 'meal' : null,
  areaId: null,
  deviceTime: `2026-12-01T${time}:00.000Z`,
  via: 'number',
  pinCipher: 'x',
  keyVersion: 1,
  photo: null,
  attempts: 0,
  createdAt: 0,
  ...extra,
});

describe('the kiosk view of a person while punches wait (SPEC 6.2)', () => {
  it('shows the cached state plus the queue', () => {
    expect(withQueue(person, [queued('in', '12:00', { areaId: 'A' })])).toMatchObject({
      state: 'working',
      since: '2026-12-01T12:00:00.000Z',
      areaId: 'A',
    });
    expect(withQueue(person, [queued('in', '12:00'), queued('break_start', '16:00')])).toMatchObject({
      state: 'on_break',
      breakKind: 'meal',
    });
    expect(withQueue(person, [queued('in', '12:00'), queued('out', '20:00')])).toMatchObject({
      state: 'off',
      since: null,
    });
  });

  it('ignores punches of other people and taps out of sequence', () => {
    expect(withQueue(person, [queued('in', '12:00', { personId: 'p2' })]).state).toBe('off');
    expect(withQueue(person, [queued('out', '12:00')]).state).toBe('off');
  });
});
