/**
 * Whether the person has pressed a key or the pointer on the page yet.
 *
 * The home page search box takes the cursor as soon as the page loads, so a focus alone does not
 * mean the person meant to search. The Recent list opens on focus only after they did something:
 * a click or tap (the press comes before the focus), or Tab into the box (the key comes before the
 * focus). Typing and the arrow keys open it on their own.
 */
export interface UserIntent {
  readonly acted: () => boolean;
  readonly stop: () => void;
}

type IntentTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/** The events that count as the person doing something. Listened to before any element sees them. */
export const INTENT_EVENTS = ['pointerdown', 'keydown'] as const;

/** Capture: the page hears the press before the box, so it counts before the focus it causes. */
const CAPTURE = { capture: true } as const;

export function watchUserIntent(target: IntentTarget): UserIntent {
  let acted = false;
  const onEvent = () => {
    acted = true;
    stop();
  };
  const stop = () => {
    for (const type of INTENT_EVENTS) target.removeEventListener(type, onEvent, CAPTURE);
  };
  for (const type of INTENT_EVENTS) target.addEventListener(type, onEvent, CAPTURE);
  return { acted: () => acted, stop };
}

/** A focus opens the list only once the person has acted. A focus before that is the page loading. */
export function focusOpensPanel(intent: UserIntent | null): boolean {
  return intent?.acted() ?? false;
}
