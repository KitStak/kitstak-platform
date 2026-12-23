import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, type Capability } from '../src/registry';

const lifecycle = readFileSync(
  fileURLToPath(new URL('../../../../docs/architecture/SUBSCRIPTION_LIFECYCLE.md', import.meta.url)),
  'utf8',
);
/** The fallback table rows of section 4.2: id to partner apps. */
const documented = new Map(
  [...lifecycle.matchAll(/^\| (FB-0\d) +\| [^|]+\| ([^|]+)\|/gm)].map((row) => [
    row[1]!,
    row[2]!
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  ]),
);
/** The apps a capability needs. A requirement may name alternatives: all of them count. */
const appsOf = (capability: Capability): string[] => capability.requires.flat();
/** A capability one app hosts and another app must be there for. Portal and Core host for every app. */
const crossApp = Object.entries<Capability>(CAPABILITIES).filter(([id, capability]) => {
  const host = id.split('.')[0]!;
  return !['core', 'portal'].includes(host) && appsOf(capability).some((app) => app !== host);
});

describe('standalone fallbacks (FB-01 to FB-09)', () => {
  it('reads the nine fallback rows of the lifecycle specification', () => {
    expect([...documented.keys()]).toEqual([
      'FB-01',
      'FB-02',
      'FB-03',
      'FB-04',
      'FB-05',
      'FB-06',
      'FB-07',
      'FB-08',
      'FB-09',
    ]);
  });

  it('names what the host does without the partner for every cross-app capability', () => {
    expect(crossApp.length).toBeGreaterThan(30);
    expect(crossApp.filter(([, capability]) => !capability.fallback?.trim()).map(([id]) => id)).toEqual([]);
  });

  it('cites only documented fallbacks, each for a capability that needs the partner app', () => {
    const cited = new Set<string>();
    for (const [id, capability] of crossApp) {
      for (const match of capability.fallback!.matchAll(/FB-0\d/g)) {
        const partners = documented.get(match[0]);
        expect(partners, `${id} cites ${match[0]}`).toBeDefined();
        // The capability sits between the two apps the fallback row is about, whichever side hosts it.
        expect(
          appsOf(capability).some((app) => partners!.includes(app)),
          `${id} cites ${match[0]}, whose partner is ${partners!.join(', ')}`,
        ).toBe(true);
        cited.add(match[0]);
      }
    }
    // The fallbacks that replace a capability are all tied to one in the registry.
    expect([...cited].sort()).toEqual(['FB-01', 'FB-02', 'FB-04', 'FB-05', 'FB-07']);
  });

  it('keeps every fallback free of the partner: no fallback text sends the user to the missing app', () => {
    for (const [id, capability] of crossApp) {
      const host = id.split('.')[0]!;
      const partners = appsOf(capability).filter((app) => app !== host);
      for (const partner of partners) {
        // "Export the approved quote from CRM" names the host. A fallback may not need the partner.
        expect(
          new RegExp(`\\b(?:in|from|through|with|by) ${partner}\\b`, 'i').test(capability.fallback!),
          `${id}: "${capability.fallback}" relies on ${partner}`,
        ).toBe(false);
      }
    }
  });
});
