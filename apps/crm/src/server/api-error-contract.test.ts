import { describe, expect, it, vi } from 'vitest';
import { API_ERROR_STATUSES, apiErrorEnvelopeSchema, apiErrorKind } from '@kitstak/contracts/api-error';

vi.mock('@/server/auth/session', () => ({ getSessionFromHeaders: vi.fn(), findOrgMembership: vi.fn() }));
vi.mock('@/server/audit', () => ({ recordAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/server/auth/password-change', () => ({ mustChangePassword: vi.fn().mockResolvedValue(false) }));
vi.mock('@/server/db', () => ({ db: { execute: vi.fn().mockResolvedValue([]) } }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => ['http://localhost:3100'] }));

const { withApi } = await import('./api');
const { AppError, ERROR_CODES, RateLimitedError, ValidationError, toAppError } =
  await import('./http/errors');

const noParams = { params: Promise.resolve({}) };
type Code = keyof typeof ERROR_CODES;

describe('CRM answers API errors in the one contract', () => {
  it('for every code it can throw', () => {
    for (const code of Object.keys(ERROR_CODES) as Code[]) {
      const error = new AppError(code, 'Plain words.');
      const body = { ok: false, error: error.toBody() };
      expect(apiErrorEnvelopeSchema.safeParse(body).success, code).toBe(true);
      expect(body.error).toEqual({
        code,
        message: 'Plain words.',
        ...(code === 'entitlement.missing' ? { module: 'crm' } : {}),
      });
      expect(API_ERROR_STATUSES, code).toContain(error.status);
      expect(apiErrorKind(error.status) === 'internal', code).toBe(code === 'INTERNAL');
    }
  });

  it('gives one message per field next to the full issue list', () => {
    const issues = [
      { path: 'name', message: 'Required' },
      { path: 'name', message: 'Too short' },
      { path: 'cells.due', message: 'Not a date', code: 'invalid_date' },
    ];
    const body = new ValidationError(issues).toBody();
    expect(body).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Some fields are invalid',
      fields: { name: 'Required', 'cells.due': 'Not a date' },
      details: { issues },
    });
    expect(apiErrorEnvelopeSchema.safeParse({ error: body }).success).toBe(true);
  });

  it('keeps details for the codes that carry them and hides unknown errors', () => {
    expect(new RateLimitedError(2.2).toBody()).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down and try again shortly.',
      details: { retryAfterSeconds: 3 },
    });
    expect(toAppError(new Error('relation "secret" does not exist')).toBody()).toEqual({
      code: 'INTERNAL',
      message: 'Something went wrong on our side',
    });
  });

  it('through the route wrapper', async () => {
    const handler = withApi({ permission: 'public', auth: 'none' }, () => {
      throw new ValidationError([{ path: 'q', message: 'Too long' }]);
    });
    const response = await handler(new Request('http://localhost:3100/api/v1/test'), noParams);
    expect(response.status).toBe(422);
    const body = apiErrorEnvelopeSchema.parse(await response.json());
    expect(body).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', fields: { q: 'Too long' } },
    });
  });
});
