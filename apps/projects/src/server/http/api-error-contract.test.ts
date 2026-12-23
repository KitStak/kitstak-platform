import { describe, expect, it, vi } from 'vitest';
import { API_ERROR_STATUSES, apiErrorEnvelopeSchema, apiErrorKind } from '@kitstak/contracts/api-error';

vi.mock('@/server/session', () => ({ getApiContext: vi.fn(async () => null) }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => [] }));

import { DomainError, ERROR_CODES } from '@/server/errors';
import { apiRoute, errorResponse } from './api';

describe('Projects answers API errors in the one contract', () => {
  it('for every code it can throw, with nothing next to error', async () => {
    for (const code of ERROR_CODES) {
      const thrown = new DomainError(code, 'Plain words.', { name: 'Give it a name.' });
      const response = errorResponse(thrown);
      const body: unknown = await response.json();
      expect(body, code).toEqual({
        error: { code, message: 'Plain words.', fields: { name: 'Give it a name.' } },
      });
      expect(apiErrorEnvelopeSchema.safeParse(body).success, code).toBe(true);
      expect(API_ERROR_STATUSES, code).toContain(response.status);
      expect(apiErrorKind(response.status) === 'internal', code).toBe(code === 'INTERNAL');
    }
  });

  it('hides anything that is not a domain error', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = errorResponse(new Error('relation "secret" does not exist'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
    });
    quiet.mockRestore();
  });

  it('through the route wrapper', async () => {
    const request = new Request('https://projects.kitstak.test/api/v1/things');
    const response = await apiRoute(vi.fn(), { permission: 'core.org.read' })(request, {
      params: Promise.resolve({}),
    });
    expect(response.status).toBe(401);
    const body = apiErrorEnvelopeSchema.parse(await response.json());
    expect(body.error.code).toBe('UNAUTHENTICATED');
  });
});
