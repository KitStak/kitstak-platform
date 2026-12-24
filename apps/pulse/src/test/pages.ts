/** What a server page hands to the browser, for tests that open a page as one person. */
import { isValidElement, type ReactNode } from 'react';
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
