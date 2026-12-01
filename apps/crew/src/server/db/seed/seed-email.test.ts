import { describe, expect, it } from 'vitest';
import { kitstakPeople, seedEmail } from './phase1';

describe('seeded people', () => {
  it('never carry a mailbox that could be real, linked logins included', () => {
    const people = kitstakPeople();
    expect(people.some((row) => row.userEmail !== null)).toBe(true);
    const emails = people.map(seedEmail);
    expect(emails.filter((email) => !email.endsWith('@crew-seed.example'))).toEqual([]);
    expect(new Set(emails).size).toBe(people.length);
  });
});
