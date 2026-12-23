/**
 * AZ-23, the stream itself. No event leaves on an old answer: each one waits for an access check
 * that started after it arrived, and a subscriber who fails the check (or whose check throws or
 * does not answer in time) is disconnected with nothing delivered. The same check runs on every
 * heartbeat. No database: the listener is a stub and the check is a function the test controls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeEvent } from './events';
import type { Subscriber } from './listener';

const listener = vi.hoisted(() => ({ subscribers: new Set<unknown>() }));
vi.mock('./listener', () => ({
  getRealtimeListener: () => ({
    subscribe: (subscriber: unknown) => {
      listener.subscribers.add(subscriber);
      return () => listener.subscribers.delete(subscriber);
    },
  }),
}));

const { createBoardEventStream, HEARTBEAT_MS, CHECK_TIMEOUT_MS, CHECK_MIN_GAP_MS, MAX_HELD_FRAMES } =
  await import('./sse');

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const event: RealtimeEvent = {
  type: 'workspace.changed',
  orgId: ORG,
  boardId: null,
  ids: [],
  userIds: [],
  actorId: null,
  at: '2026-01-01T00:00:00.000Z',
};
const itemId = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;

function open(revalidate: () => Promise<boolean>) {
  const abort = new AbortController();
  const response = createBoardEventStream({
    orgId: ORG,
    userId: USER,
    boardId: null,
    signal: abort.signal,
    revalidate,
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const next = async () => {
    const chunk = await reader.read();
    return chunk.done ? null : decoder.decode(chunk.value);
  };
  /** Everything the server sent from here until it ended the stream. */
  const rest = async () => {
    const frames: string[] = [];
    for (let frame = await next(); frame !== null; frame = await next()) frames.push(frame);
    return frames;
  };
  const publish = (ids: string[] = []) => {
    for (const subscriber of listener.subscribers) (subscriber as Subscriber).onEvent({ ...event, ids });
  };
  const resync = () => {
    for (const subscriber of listener.subscribers) (subscriber as Subscriber).onResync?.();
  };
  return { next, rest, publish, resync, abort };
}

/** Opens a stream and reads past the two frames every connect starts with. */
async function connected(revalidate: () => Promise<boolean>) {
  const stream = open(revalidate);
  expect(await stream.next()).toBe('retry: 3000\n\n');
  expect(await stream.next()).toContain('event: ready');
  return stream;
}

/** A check the test answers by hand, one call at a time. */
function manualCheck() {
  const answers: Array<(allowed: boolean) => void> = [];
  const check = vi.fn(() => new Promise<boolean>((resolve) => answers.push(resolve)));
  return { check, answer: (call: number, allowed: boolean) => answers[call]!(allowed) };
}

beforeEach(() => {
  vi.useFakeTimers();
  listener.subscribers.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AZ-23 a stream subscriber is checked again on every heartbeat', () => {
  it('stays open while the check passes, and closes at the first heartbeat after it fails', async () => {
    let allowed = true;
    const check = vi.fn(async () => allowed);
    const stream = await connected(check);
    expect(check).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(check).toHaveBeenCalledTimes(1);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    expect(listener.subscribers.size).toBe(1);

    // The member loses the permission, is switched off or leaves: nothing but the check changes.
    allowed = false;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(check).toHaveBeenCalledTimes(2);
    expect(listener.subscribers.size).toBe(0);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    expect(await stream.next()).toBeNull();

    // Closed for good: no later check, no later frame.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('closes when the check throws (fails closed)', async () => {
    const stream = await connected(async () => {
      throw new Error('database is down');
    });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(listener.subscribers.size).toBe(0);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    expect(await stream.next()).toBeNull();
  });

  it('closes when the check gives no answer within the timeout (fails closed)', async () => {
    // The timeout has to end before the next heartbeat, or a slow check could hold later ones off.
    expect(CHECK_TIMEOUT_MS).toBeLessThan(HEARTBEAT_MS);
    const check = vi.fn(() => new Promise<boolean>(() => undefined));
    const stream = await connected(check);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1);
    expect(listener.subscribers.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(listener.subscribers.size).toBe(0);
    expect(await stream.next()).toBeNull();

    // The check that never answered is not stacked on: the stream is gone, nothing runs again.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('an answer that comes after the timeout cannot reopen or feed the stream', async () => {
    const { check, answer } = manualCheck();
    const stream = await connected(check);
    stream.publish();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    answer(0, true);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(await stream.rest()).toEqual([]);
  });

  it('a heartbeat that falls while a slow check is running still gets its own check', async () => {
    const { check, answer } = manualCheck();
    const stream = await connected(check);

    // An event starts a check two seconds before the heartbeat; the check takes five.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS - 2_000);
    stream.publish();
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    // One check at a time on one connection.
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3_000);
    answer(0, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(await stream.next()).toContain('event: change');
    // The heartbeat's check runs now. It does not wait 25 seconds for the next heartbeat.
    expect(check).toHaveBeenCalledTimes(2);

    // And that check is a real one: a refusal closes the stream.
    answer(1, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(await stream.next()).toBeNull();
  });

  it('never runs two checks at once on one connection', async () => {
    const { check, answer } = manualCheck();
    const stream = await connected(check);
    stream.publish();
    stream.publish();
    stream.resync();
    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS * 3);
    expect(check).toHaveBeenCalledTimes(1);
    answer(0, true);
    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS);
    expect(check).toHaveBeenCalledTimes(2);
    stream.abort.abort();
  });
});

describe('AZ-23 a revoked stream subscriber receives no further event', () => {
  it('delivers an event only after a check that started after it arrived', async () => {
    const { check, answer } = manualCheck();
    const stream = await connected(check);
    stream.publish([itemId(1)]);
    expect(check).toHaveBeenCalledTimes(1);

    // Nothing is sent while the check is open, however long that takes.
    let delivered = false;
    const frame = stream.next().then((value) => {
      delivered = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1);
    expect(delivered).toBe(false);
    answer(0, true);
    expect(await frame).toContain(itemId(1));
    stream.abort.abort();
  });

  it('receives nothing that was published after the revocation, with no heartbeat in between', async () => {
    let allowed = true;
    const check = vi.fn(async () => allowed);
    const stream = await connected(check);
    stream.publish([itemId(1)]);
    expect(await stream.next()).toContain(itemId(1));

    // Revoked. The very next event must not arrive: not within 25 seconds, not at all.
    allowed = false;
    stream.publish([itemId(2)]);
    stream.publish([itemId(3)]);
    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS);
    expect(listener.subscribers.size).toBe(0);
    expect(await stream.rest()).toEqual([]);
    // Well inside one heartbeat: the heartbeat check played no part.
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('an event that arrives during a passing check waits for the next check, and is dropped if that one fails', async () => {
    const { check, answer } = manualCheck();
    const stream = await connected(check);
    stream.publish([itemId(1)]);
    // The first check is still running (it read the database before the revocation) when the
    // member is revoked and a second event arrives.
    stream.publish([itemId(2)]);
    answer(0, true);
    expect(await stream.next()).toContain(itemId(1));

    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS);
    expect(check).toHaveBeenCalledTimes(2);
    answer(1, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(await stream.rest()).toEqual([]);
  });

  it('receives nothing when the check throws, gives no answer, or answers anything but true', async () => {
    const refusals: Array<() => Promise<boolean>> = [
      async () => {
        throw new Error('database is down');
      },
      () => new Promise<boolean>(() => undefined),
      async () => undefined as unknown as boolean,
      () => {
        throw new Error('thrown before any promise');
      },
    ];
    for (const refusal of refusals) {
      const stream = await connected(refusal);
      stream.publish([itemId(1)]);
      await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
      expect(await stream.rest()).toEqual([]);
    }
    expect(listener.subscribers.size).toBe(0);
  });

  it('holds a resync after a listener reconnect to the same rule', async () => {
    let allowed = true;
    const stream = await connected(async () => allowed);
    stream.resync();
    expect(await stream.next()).toBe('event: resync\ndata: {}\n\n');
    allowed = false;
    stream.resync();
    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS);
    expect(await stream.rest()).toEqual([]);
  });

  it('a burst costs one check, not one per event, and collapses into a resync past the limit', async () => {
    const check = vi.fn(async () => true);
    const stream = await connected(check);
    stream.publish([itemId(0)]);
    expect(await stream.next()).toContain(itemId(0));
    expect(check).toHaveBeenCalledTimes(1);

    // Up to the limit: every event, in order, after one more check.
    for (let n = 1; n <= MAX_HELD_FRAMES; n += 1) stream.publish([itemId(n)]);
    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS);
    expect(check).toHaveBeenCalledTimes(2);
    for (let n = 1; n <= MAX_HELD_FRAMES; n += 1) expect(await stream.next()).toContain(itemId(n));

    // Past the limit: one resync instead of the events.
    for (let n = 0; n <= MAX_HELD_FRAMES; n += 1) stream.publish([itemId(n)]);
    await vi.advanceTimersByTimeAsync(CHECK_MIN_GAP_MS);
    expect(check).toHaveBeenCalledTimes(3);
    expect(await stream.next()).toBe('event: resync\ndata: {}\n\n');

    // An idle stream goes back to one check per heartbeat.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(check).toHaveBeenCalledTimes(5);
    stream.abort.abort();
  });
});
