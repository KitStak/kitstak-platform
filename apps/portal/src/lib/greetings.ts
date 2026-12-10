/**
 * The greeting over the search box on the home page ("Good morning," then the first name).
 * Twenty greetings: four that belong to a time of day, and sixteen that fit any time. Each visit
 * picks one from the greeting for the current time of day plus the sixteen general ones.
 */

export type DayPart = 'morning' | 'afternoon' | 'evening' | 'night';

/** One greeting for each part of the day. */
export const TIME_GREETINGS: Readonly<Record<DayPart, string>> = {
  morning: 'Good morning',
  afternoon: 'Good afternoon',
  evening: 'Good evening',
  night: 'Up late',
};

/** Greetings that fit any hour. `{weekday}` becomes the day's name ("Happy Tuesday"). */
export const ANYTIME_GREETINGS: readonly string[] = [
  'Welcome back',
  'Hey there',
  'Hello again',
  'Back at it',
  'Ready when you are',
  "Let's get to work",
  'Nice to see you',
  'Good to see you',
  "Let's keep things moving",
  "Let's make it a good one",
  "Here's to a smooth shift",
  'Back in the stack',
  "Let's get it done",
  'Fresh day ahead',
  "Let's stack some wins",
  'Happy {weekday}',
];

/** 5:00 to 11:59 morning, 12:00 to 16:59 afternoon, 17:00 to 21:59 evening, the rest night. */
export function dayPartOf(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'night';
}

/** The hour (0 to 23) and weekday name at `now` in `timeZone`. An unknown zone falls back to UTC. */
export function localTime(now: Date, timeZone: string): { readonly hour: number; readonly weekday: string } {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hour: 'numeric',
      hourCycle: 'h23',
      weekday: 'long',
    }).formatToParts(now);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0') % 24;
    const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
    return { hour, weekday };
  };
  try {
    return read(timeZone);
  } catch {
    return read('UTC');
  }
}

/**
 * Picks the greeting for this visit. `random` is a number in [0, 1) (Math.random by default), so a
 * test can choose which one it gets.
 */
export function pickGreeting(now: Date, timeZone: string, random: () => number = Math.random): string {
  const { hour, weekday } = localTime(now, timeZone);
  const pool = [TIME_GREETINGS[dayPartOf(hour)], ...ANYTIME_GREETINGS];
  const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return (pool[index] ?? TIME_GREETINGS[dayPartOf(hour)]).replace('{weekday}', weekday);
}

/** The first word of a person's name, or null when there is none to show. */
export function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}
