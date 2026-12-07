/**
 * Screenshot slots on /crew. A `file` stays null until the real screen is captured; until then the
 * slot shows its ShotPlaceholder frame. Put each picture in public/crew/shots/<slot>.webp and fill in
 * `file`, `width`, `height` and `alt`. Crew went live without them; src/lib/go-live.test.ts checks
 * every slot that has a file.
 */
import type { AppShotSlot } from '../product/app-shot';

export const CREW_SHOTS = {
  hero: {
    screen: 'Weekly schedule',
    note: 'The week by site and area, with open shifts to fill.',
    file: '/crew/shots/hero.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Crew schedule for one site: First, Second and Weekend shifts across the week with how many spots are filled, a warning that the week is 22 people short of the labor plan, and each person on the kitting line with their shifts.',
    rows: 7,
  },
  people: {
    screen: 'People',
    note: 'Everyone on the floor, with site, labor class and agency.',
    file: '/crew/shots/people.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Crew People list: employees, temps and seasonal workers with their number, status, site, area, lead, staffing agency, start date and whether their clock PIN is set.',
  },
  shifts: {
    screen: 'Schedule',
    note: 'Shift templates laid out across the week.',
    file: '/crew/shots/shifts.webp',
    width: 1600,
    height: 680,
    alt: 'KitStak Crew shift templates for two sites: First, Second and Weekend with their hours, paid time, unpaid break and the days they run.',
    rows: 6,
  },
  kiosk: {
    screen: 'Kiosk',
    note: 'Big targets for a badge or a PIN at the door.',
    file: '/crew/shots/kiosk.webp',
    width: 1180,
    height: 820,
    alt: 'The KitStak Crew time clock on a tablet at the front door: the time and date in large type, a number pad to type your number, a Next button, and a switch to Spanish.',
  },
  attendance: {
    screen: 'Who is here',
    note: 'Today’s board of who is on site, late or out.',
    file: '/crew/shots/attendance.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Crew Today board: 8 working now, 1 late and 1 not here yet, then each area with who clocked in, who is scheduled but not here and who went home.',
  },
  skills: {
    screen: 'Skills',
    note: 'Certifications with their expiry dates, by person.',
    file: '/crew/shots/skills.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Crew skills grid: forklift, reach truck and hazmat cards with their expiry dates, and each kit and line with whether a person is in training, can do it, is skilled or can train others.',
  },
  plan: {
    screen: 'Labor plan',
    note: 'How many people each day needs, against how many are scheduled.',
    file: '/crew/shots/plan.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Crew labor plan for the next 14 days: each day marked right on plan or people short, then one day broken down into hours needed, people needed, people scheduled, temp cost and the work behind it.',
  },
  stack: {
    screen: 'Approved hours',
    note: 'A week of hours, ready to send to Pulse and payroll.',
    file: '/crew/shots/stack.webp',
    width: 1600,
    height: 1000,
    alt: 'KitStak Crew time cards for one week: hours by day for each person with regular, overtime and double time totals, and one card flagged for a missing clock out before the week can be approved.',
  },
} as const satisfies Readonly<Record<string, AppShotSlot>>;
