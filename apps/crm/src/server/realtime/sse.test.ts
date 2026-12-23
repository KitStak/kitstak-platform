/**
 * AZ-23, the stream itself: access is checked again on every heartbeat, and a subscriber who
 * fails the check (or whose check throws) is disconnected. No database: the listener is a stub
 * and the check is a function the test controls.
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

const { createBoardEventStream, HEARTBEAT_MS } = await import('./sse');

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

function open(revalidate?: () => Promise<boolean>) {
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
  const publish = () => {
    for (const subscriber of listener.subscribers) (subscriber as Subscriber).onEvent(event);
  };
  return { next, publish, abort };
}

describe('AZ-23 a stream subscriber is checked again on every heartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listener.subscribers.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays open while the check passes, and closes at the first heartbeat after it fails', async () => {
    let allowed = true;
    const check = vi.fn(async () => allowed);
    const stream = open(check);
    expect(await stream.next()).toBe('retry: 3000\n\n');
    expect(await stream.next()).toContain('event: ready');
    expect(check).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(check).toHaveBeenCalledTimes(1);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    stream.publish();
    expect(await stream.next()).toContain('event: change');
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
    const stream = open(async () => {
      throw new Error('database is down');
    });
    await stream.next();
    await stream.next();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(listener.subscribers.size).toBe(0);
    expect(await stream.next()).toBe(': heartbeat\n\n');
    expect(await stream.next()).toBeNull();
  });

  it('never runs two checks at once on one connection', async () => {
    let release: (value: boolean) => void = () => undefined;
    const check = vi.fn(() => new Promise<boolean>((resolve) => (release = resolve)));
    open(check);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(check).toHaveBeenCalledTimes(1);
    release(true);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
