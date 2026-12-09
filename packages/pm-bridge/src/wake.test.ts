import { describe, expect, it } from 'vitest';
import { eventWakeToken, verifyEventWake } from './wake';

const SECRET = 'x'.repeat(40);
const ORG = '0b7f1c3e-5a3d-4f8e-9c1a-2d4e6f8a0b1c';

describe('event wake token (F-44)', () => {
  it('verifies a token made for the same org and secret', () => {
    expect(verifyEventWake(SECRET, ORG, eventWakeToken(SECRET, ORG))).toBe(true);
  });
  it('refuses another org, another secret, a missing secret or no token', () => {
    const token = eventWakeToken(SECRET, ORG);
    expect(verifyEventWake(SECRET, '1b7f1c3e-5a3d-4f8e-9c1a-2d4e6f8a0b1c', token)).toBe(false);
    expect(verifyEventWake('y'.repeat(40), ORG, token)).toBe(false);
    expect(verifyEventWake(undefined, ORG, token)).toBe(false);
    expect(verifyEventWake(SECRET, ORG, null)).toBe(false);
    expect(verifyEventWake(SECRET, ORG, 'short')).toBe(false);
  });
});
