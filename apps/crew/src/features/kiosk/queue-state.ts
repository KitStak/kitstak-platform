/** The kiosk's view of a person while punches wait in the queue (docs/crew/SPEC.md 6.2). Pure module. */
import type { KioskPerson } from '@/server/domain/kiosk-public';
import { nextState, type ClockState } from '@/lib/time/segments';
import type { QueuedPunch } from './kiosk-store';

/** The person's state as the tablet knows it: the roster's state plus punches still in the queue. */
export function withQueue(person: KioskPerson, queue: readonly QueuedPunch[]): KioskPerson {
  let state: ClockState = person.state;
  let since = person.since;
  let areaId = person.areaId;
  let breakKind = person.breakKind;
  for (const punch of queue.filter((row) => row.personId === person.id)) {
    const next = nextState(state, punch.kind);
    if (!next) continue;
    if (punch.kind === 'in') {
      since = punch.deviceTime;
      areaId = punch.areaId;
    }
    if (punch.kind === 'switch') areaId = punch.areaId ?? areaId;
    if (punch.kind === 'break_start') {
      breakKind = punch.breakKind;
      since = punch.deviceTime;
    }
    if (punch.kind === 'out') {
      since = null;
      areaId = null;
    }
    state = next;
  }
  return { ...person, state, since, areaId, breakKind: state === 'on_break' ? breakKind : null };
}

