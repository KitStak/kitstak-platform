import { describe, expect, it } from 'vitest';
import { PASSWORD_MAX_LENGTH as SERVER_MAX, PASSWORD_MIN_LENGTH as SERVER_MIN } from '@/server/auth/options';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordStrength } from './form-parts';
import { onboardingSchema } from './onboarding';

describe('password limits', () => {
  it('match the server auth configuration', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(SERVER_MIN);
    expect(PASSWORD_MAX_LENGTH).toBe(SERVER_MAX);
  });
});

describe('passwordStrength', () => {
  it('scores empty, weak and strong passwords', () => {
    expect(passwordStrength('').score).toBe(0);
    expect(passwordStrength('short').score).toBe(0);
    expect(passwordStrength('longerpassword').score).toBe(2);
    expect(passwordStrength('Longer-Passw0rd!').score).toBe(4);
  });
});

describe('onboardingSchema', () => {
  it('trims and validates the organization name', () => {
    expect(onboardingSchema.parse({ organizationName: '  Acme  ' }).organizationName).toBe('Acme');
    expect(onboardingSchema.safeParse({ organizationName: 'A' }).success).toBe(false);
  });
});
