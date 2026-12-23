/**
 * A page load that fails: a missing or hidden record answers 404, a record the person can see but
 * whose page their role does not include shows the 403 screen (DYN-19), anything else is an error.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/server/session', () => ({ requirePageContext: vi.fn() }));
vi.mock('@/server/domain/_shared', () => ({ toDomainContext: vi.fn() }));
const notFoundSignal = new Error('NEXT_NOT_FOUND');
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw notFoundSignal;
  },
}));

const { deniedOrNotFound, recordExists } = await import('./page');
const { forbidden, notFound, conflict } = await import('./errors');

describe('deniedOrNotFound', () => {
  it('resolves a forbidden record to null so the page shows the 403 screen', () => {
    expect(deniedOrNotFound(forbidden())).toBeNull();
  });

  it('answers 404 for a record that is missing or hidden', () => {
    expect(() => deniedOrNotFound(notFound('That project'))).toThrow(notFoundSignal);
  });

  it('rethrows every other error', () => {
    const other = conflict('Taken');
    expect(() => deniedOrNotFound(other)).toThrow(other);
    const crash = new Error('database down');
    expect(() => deniedOrNotFound(crash)).toThrow(crash);
  });
});

describe('recordExists', () => {
  it('counts a forbidden record as existing, so the shell lets the 403 screen render', () => {
    expect(recordExists(forbidden())).toBe(true);
  });

  it('counts a missing or hidden record as not existing, so the shell answers 404', () => {
    expect(recordExists(notFound('That project'))).toBe(false);
  });

  it('rethrows every other error', () => {
    const crash = new Error('database down');
    expect(() => recordExists(crash)).toThrow(crash);
  });
});
