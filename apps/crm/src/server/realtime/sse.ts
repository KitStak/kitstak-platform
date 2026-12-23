/**
 * Server-Sent Events stream for a board page. Forwards org events for the board (and
 * notification events addressed to the user), sends a heartbeat comment every 25s so
 * proxies keep the connection open, and cleans up on client disconnect.
 *
 * Access (AZ-23). Nothing reaches the subscriber on the strength of an old answer. An event is
 * held until an access check (`revalidate`) that STARTED AFTER the event arrived has passed, so a
 * subscriber whose session ended, who left the organization, was switched off, lost the
 * permission or can no longer see the board or dashboard receives no event published after that
 * change, whoever made it and in whichever app. The check is the one a fresh request would
 * meet, so "the next event" follows the same rule as "the next request".
 *
 *  - Cost. A stream with no events runs one check per heartbeat. A busy stream runs at most one
 *    check per `CHECK_MIN_GAP_MS`, however many events arrive: they wait together for the next
 *    check, at most `MAX_HELD_FRAMES` of them (more collapse into one resync). The price of a
 *    burst is delay, never a stale answer. Every delivered hint makes the client refetch through
 *    the API anyway, which costs more than the check.
 *  - Fails closed. False, a throw, or no answer within `CHECK_TIMEOUT_MS` closes the stream and
 *    drops what was held. The browser reconnects and the connect gives the real answer.
 *  - The heartbeat check closes an idle stream of a subscriber who lost access. One check runs
 *    at a time, and a heartbeat that falls while one is running is not skipped: its check runs
 *    next. The timeout is shorter than the heartbeat, so a slow check cannot hold later ones off.
 *
 * Wire format:
 *   event: ready    data: {"boardId": ...}
 *   event: change   data: <RealtimeEvent>
 *   event: resync   data: {}           (events may have been missed: refetch everything)
 *   : heartbeat
 */
import type { RealtimeEvent } from './events';
import { getRealtimeListener } from './listener';

export const HEARTBEAT_MS = 25_000;
/** A check with no answer in this time counts as a refusal. Shorter than the heartbeat. */
export const CHECK_TIMEOUT_MS = 10_000;
/** The least time between the starts of two checks on one connection. */
export const CHECK_MIN_GAP_MS = 1_000;
/** Events held for one check; more than this collapse into a resync. */
export const MAX_HELD_FRAMES = 50;

export interface StreamOptions {
  readonly orgId: string;
  readonly userId: string;
  readonly boardId: string | null;
  readonly signal: AbortSignal;
  /** Custom delivery filter (replaces the board filter), e.g. a dashboard's source boards. */
  readonly deliver?: (event: RealtimeEvent) => boolean;
  /**
   * Whether the subscriber may still receive this stream. Runs before events are delivered and on
   * every heartbeat, with the same resolution the connect used (`streamRevalidator`). Anything
   * but true (false, a throw, no answer in time) closes the stream.
   */
  readonly revalidate: () => Promise<boolean>;
}

/** Whether a subscriber for `options` should receive `event`. */
export function shouldDeliver(
  event: RealtimeEvent,
  options: Pick<StreamOptions, 'orgId' | 'userId' | 'boardId'>,
): boolean {
  if (event.orgId !== options.orgId) return false;
  if (event.type === 'notifications.changed') return event.userIds.includes(options.userId);
  if (event.type === 'workspace.changed') return true;
  if (options.boardId === null) return false;
  return event.boardId === options.boardId;
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createBoardEventStream(options: StreamOptions): Response {
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      // Frames waiting for a check that starts after they arrived.
      let held: string[] = [];
      let overflowed = false;
      let checking = false;
      let heartbeatDue = false;
      let lastCheckAt = Number.NEGATIVE_INFINITY;
      let gapTimer: ReturnType<typeof setTimeout> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          close();
        }
      };

      /** The check, as a plain yes or no. Only an answer of true, in time, is a yes. */
      const stillAllowed = () =>
        new Promise<boolean>((resolve) => {
          const settle = (allowed: boolean) => {
            if (timeoutTimer) clearTimeout(timeoutTimer);
            timeoutTimer = null;
            resolve(allowed);
          };
          timeoutTimer = setTimeout(() => settle(false), CHECK_TIMEOUT_MS);
          try {
            options.revalidate().then(
              (allowed) => settle(allowed === true),
              () => settle(false),
            );
          } catch {
            settle(false);
          }
        });

      const runCheck = async () => {
        checking = true;
        lastCheckAt = Date.now();
        heartbeatDue = false;
        // Only what arrived before this check started may leave on its answer.
        const batch = held;
        const resync = overflowed;
        held = [];
        overflowed = false;
        const allowed = await stillAllowed();
        checking = false;
        if (closed) return;
        if (!allowed) {
          close();
          return;
        }
        if (resync) send(frame('resync', {}));
        else for (const chunk of batch) send(chunk);
        if (held.length > 0 || overflowed || heartbeatDue) requestCheck();
      };

      /** Starts a check now, or as soon as the running one ends and the gap has passed. */
      function requestCheck() {
        if (closed || checking || gapTimer) return;
        const wait = lastCheckAt + CHECK_MIN_GAP_MS - Date.now();
        if (wait <= 0) {
          void runCheck();
          return;
        }
        gapTimer = setTimeout(() => {
          gapTimer = null;
          void runCheck();
        }, wait);
      }

      /** A resync replaces every held hint: the client refetches everything. */
      const holdResync = () => {
        if (closed) return;
        held = [];
        overflowed = true;
        requestCheck();
      };

      const hold = (chunk: string) => {
        if (closed) return;
        if (!overflowed) {
          if (held.length >= MAX_HELD_FRAMES) {
            holdResync();
            return;
          }
          held.push(chunk);
        }
        requestCheck();
      };

      const unsubscribe = getRealtimeListener().subscribe({
        orgId: options.orgId,
        onEvent: (event) => {
          if (!(options.deliver ? options.deliver(event) : shouldDeliver(event, options))) return;
          hold(frame('change', event));
        },
        onResync: holdResync,
      });

      const heartbeat = setInterval(() => {
        send(': heartbeat\n\n');
        heartbeatDue = true;
        requestCheck();
      }, HEARTBEAT_MS);

      function close() {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        if (gapTimer) clearTimeout(gapTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        held = [];
        unsubscribe();
        options.signal.removeEventListener('abort', close);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
      cleanup = close;
      options.signal.addEventListener('abort', close);
      send('retry: 3000\n\n');
      send(frame('ready', { boardId: options.boardId }));
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
