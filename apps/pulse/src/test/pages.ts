/** What a server page hands to the browser, for tests that open a page as one person. */
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { DomainContext } from '@/server/domain/_shared';

/** The request context of a signed in person, as `requirePageContext` returns it. */
export function signedIn(who: DomainContext) {
  const org = { id: who.orgId, name: 'Test', slug: who.orgSlug, logo: null, role: who.orgRole };
  return {
    session: null,
    user: { id: who.userId, name: who.userName, email: 'person@pulse-test.example', image: null },
    org,
    orgRole: who.orgRole,
    orgs: [org],
  };
}

/** The money fields of a Pulse answer, the same list `domain.db.test.ts` walks the reads with. */
const MONEY_KEY =
  /(cents|marginbp|marginfloorbp|marginbeforesharedbp|laborpctbp|payrolltaxbp|benefitsbp|burdenbp|unitprice|unitcost|materialcostperunit|unitamount|defaultprice|defaultcostperunit|wage)$/i;

/** The component the page returned, every value in its props, and the money fields that hold a value. */
export async function sentBy(page: Promise<ReactNode>) {
  const node = await page;
  const money: string[] = [];
  const text = JSON.stringify(node, function (this: unknown, key: string, value: unknown) {
    // The component itself is code, and may point back at itself. What it is given is what is sent.
    if (key === 'type' && isValidElement(this)) return undefined;
    if (typeof value === 'bigint') return String(value);
    if (MONEY_KEY.test(key) && value !== null && value !== undefined) money.push(key);
    return value;
  });
  const screen =
    isValidElement(node) && typeof node.type === 'function' ? (node.type as { name: string }).name : null;
  return { screen, text: text ?? '', money };
}

/** `src/app`, where the pages live. */
const APP = join(dirname(fileURLToPath(import.meta.url)), '../app');

/** Every page with a value in its address (`(app)/bills/[ref]/page.tsx`), read from the folder. */
export const pagesWithAddress = (): string[] =>
  readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\[[^\]]+\].*\/page\.tsx$/.test(file))
    .sort();

/** Runs the async server components of a tree, so what they read is in the answer too. */
async function resolved(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(resolved));
  if (!isValidElement(node)) return node;
  const { type, props } = node as ReactElement<Record<string, unknown>>;
  if (typeof type === 'function' && type.constructor.name === 'AsyncFunction')
    return resolved(await (type as (given: unknown) => Promise<unknown>)(props));
  const given = await Promise.all(
    Object.entries(props).map(async ([key, value]) => [key, await resolved(value)] as const),
  );
  return { ...node, props: Object.fromEntries(given) };
}

/** Opens the page in `file` as Next does, and returns what it hands to the browser. */
export async function openPage(
  file: string,
  params: Readonly<Record<string, string>>,
  query: Readonly<Record<string, string>> = {},
) {
  const { default: Page } = (await import(/* @vite-ignore */ join(APP, file))) as {
    default: (props: unknown) => ReactNode | Promise<ReactNode>;
  };
  const page = await Page({ params: Promise.resolve(params), searchParams: Promise.resolve(query) });
  return sentBy(resolved(page) as Promise<ReactNode>);
}
