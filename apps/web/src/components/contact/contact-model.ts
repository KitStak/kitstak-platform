import { priceOf } from '@/lib/pricing';
import {
  COMING_SOON_APPS,
  CONTACT,
  NOTIFY_LABEL,
  comingSoonSentence,
  isAnnouncedApp,
  isAppLive,
  isPlannedProductId,
  isProductId,
} from '../site-links';
import type { SiteProductId } from '../site-links';

/** Every topic the form knows. `TOPICS` below is the list a visitor can pick from today. */
const ALL_TOPICS = [
  {
    id: 'founder',
    label: 'Talk to the founder',
    note: 'Twenty minutes on a call about your operation and whether KitStak fits it.',
    prompt: 'What should the founder know before the call? Include a few times that work.',
    action: 'Request a call',
    subject: 'Talk to the founder',
  },
  {
    id: 'demo',
    label: 'Book a walkthrough',
    note: 'A guided tour of any app or the whole stack, using an operation like yours.',
    prompt: 'Which product do you want to see, and what does your operation look like?',
    action: 'Request a walkthrough',
    subject: 'Walkthrough request',
  },
  {
    id: 'projects',
    label: 'KitStak Projects',
    note: 'Add Projects to an organization you already run, or ask how it fits the way your team plans work.',
    prompt: 'Which organization is it for, and how does your team plan and track projects today?',
    action: 'Ask about Projects',
    subject: 'KitStak Projects',
  },
  {
    id: 'pulse',
    label: 'KitStak Pulse',
    // Nobody can add Pulse to an account until its app is open.
    note: isAppLive('pulse')
      ? 'Add Pulse to an organization you already run, or ask how it fits the way you track job profit today.'
      : 'Pulse is coming soon. Ask how it fits the way you track job profit today, or book a walkthrough.',
    prompt: 'What kind of jobs do you run, and how do you work out what each one made today?',
    action: 'Ask about Pulse',
    subject: 'KitStak Pulse',
  },
  {
    id: 'crew',
    label: 'KitStak Crew',
    note: 'Add Crew to an organization you already run, or ask how it fits the way you schedule the floor today.',
    prompt: 'How many people work your floor, and how do you schedule them and track their hours today?',
    action: 'Ask about Crew',
    subject: 'KitStak Crew',
  },
  {
    id: 'ledger',
    label: 'KitStak Ledger',
    note: 'Add Ledger to an organization you already run, or ask how it fits the way you invoice and close the month today.',
    prompt: 'What do you use for invoices and bills today, and how do you close the month?',
    action: 'Ask about Ledger',
    subject: 'KitStak Ledger',
  },
  {
    // Only offered while an announced app is not open yet. Both are live today, so it is hidden.
    id: 'notify',
    label: NOTIFY_LABEL,
    note: `${comingSoonSentence().trim() || 'New apps are on the way.'} We will email you once when you can start.`,
    prompt: 'Which app are you waiting for, and what do you use for it today?',
    action: 'Ask to be told',
    subject: "Tell me when it's ready",
  },
  {
    id: 'sales',
    label: 'Pricing and bundles',
    note: 'Questions about price, the bundle, larger teams, more warehouses or more people on the floor.',
    prompt: 'How many people and warehouses are you planning for?',
    action: 'Ask about pricing',
    subject: 'Pricing question',
  },
  {
    id: 'billing',
    label: 'Billing help',
    note: 'A charge, an invoice, a refund question or your card.',
    prompt: 'What happened? Add your company name and the invoice number if you have one.',
    action: 'Send message',
    subject: 'Billing help',
  },
  {
    id: 'other',
    label: 'Something else',
    note: 'Anything at all.',
    prompt: 'How can we help?',
    action: 'Send message',
    subject: 'Message from kitstak.com',
  },
] as const;

export type TopicId = (typeof ALL_TOPICS)[number]['id'];

/** The topics a visitor can pick. "Tell me when it's ready" is left out while no app is coming soon. */
export const TOPICS: readonly (typeof ALL_TOPICS)[number][] = ALL_TOPICS.filter(
  (topic) => topic.id !== 'notify' || COMING_SOON_APPS.length > 0,
);

export interface ContactDraft {
  readonly topic: TopicId;
  readonly name: string;
  readonly email: string;
  readonly company: string;
  readonly message: string;
}

/**
 * The topic from `?topic=`. An old "Tell me when it's ready" link for an app that is now live opens
 * that app's own topic, so `?topic=notify&product=crew` lands on KitStak Crew. Anything unknown is "other".
 */
export function parseTopic(value: string | null | undefined, product?: string | null): TopicId {
  const known = TOPICS.find((topic) => topic.id === value)?.id;
  if (known) return known;
  if (value === 'notify' && product && isAnnouncedApp(product) && isAppLive(product)) return product;
  return 'other';
}

/** Reads `?product=` from a walkthrough link. Null for anything that is not a product. */
export function parseProduct(value: string | null | undefined): SiteProductId | null {
  return value && (isProductId(value) || isPlannedProductId(value)) ? value : null;
}

/**
 * The first line of the message when a visitor books a walkthrough from one product page, so they
 * do not have to say which product they mean. Empty for every other way into the form.
 */
export function starterMessage(topic: TopicId, product: SiteProductId | null): string {
  if (product === null) return '';
  if (topic === 'notify') return `Please tell me when ${priceOf(product).name} is ready.`;
  if (topic !== 'demo') return '';
  return `I would like a walkthrough of ${priceOf(product).name}.`;
}

/** `mailto:` link that opens the visitor's own email app with the message filled in. */
export function buildMailto(draft: ContactDraft): string {
  const topic = TOPICS.find((t) => t.id === draft.topic) ?? TOPICS[TOPICS.length - 1]!;
  const company = draft.company.trim();
  const subject = company ? `${topic.subject}: ${company}` : topic.subject;
  const signature = [draft.name.trim(), company, draft.email.trim()].filter((line) => line !== '');

  // Some mail apps drop or cut very long mailto links, so shorten the message until the link fits.
  let message = draft.message.trim().replace(/\r?\n/g, '\r\n');
  let href = encodeMailto(subject, message, signature);
  while (href.length > MAX_MAILTO_LENGTH && message.length > 0) {
    message = message.slice(0, Math.floor(message.length * 0.85)).trimEnd();
    href = encodeMailto(subject, `${message}…`, signature);
  }
  return href;
}

/** Longest link the common mail handlers accept reliably. */
export const MAX_MAILTO_LENGTH = 1800;

function encodeMailto(subject: string, message: string, signature: readonly string[]): string {
  // Mail apps expect CRLF line breaks in a mailto body.
  const body = [...(message === '' ? [] : [message, '']), ...signature].join('\r\n');
  const params = new URLSearchParams({ subject, body });
  // URLSearchParams encodes spaces as "+", which mail apps show literally.
  return `mailto:${CONTACT.email}?${params.toString().replace(/\+/g, '%20')}`;
}
