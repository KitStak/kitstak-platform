import { describe, expect, it } from 'vitest';
import {
  API_ERROR_STATUSES,
  apiErrorEnvelopeSchema,
  apiErrorKind,
  readApiError,
} from '@kitstak/contracts/api-error';
import { AppError, ERROR_CODES, ERROR_STATUS, toAppError } from '@/server/api/errors';
import { failure, failureBody, jsonError } from '@/server/api/envelope';
import { entitlementMissingError, planReadOnlyError } from '@/server/auth/entitlements';

describe('WMS answers API errors in the one contract', () => {
  it('for every code it can throw', async () => {
    for (const code of ERROR_CODES) {
      const error = new AppError(code, 'Plain words.', {
        fieldErrors: { sku: ['Give it a SKU.', 'Too long.'], blank: [] },
      });
      const response = jsonError(error, 'r1');
      const body: unknown = await response.json();
      expect(apiErrorEnvelopeSchema.safeParse(body).success, code).toBe(true);
      expect(body, code).toEqual({
        success: false,
        error: { code, message: 'Plain words.', fields: { sku: 'Give it a SKU.' }, requestId: 'r1' },
        code,
        fieldErrors: { sku: ['Give it a SKU.', 'Too long.'], blank: [] },
        requestId: 'r1',
      });
      expect(response.status).toBe(ERROR_STATUS[code]);
      expect(API_ERROR_STATUSES, code).toContain(response.status);
      expect(apiErrorKind(response.status) === 'internal', code).toBe(code === 'INTERNAL');
      expect(readApiError(response.status, body)).toMatchObject({ code, message: 'Plain words.' });
    }
  });

  it('keeps the plan link next to the error and hides unknown errors', () => {
    const limit = new AppError('PLAN_SEAT_LIMIT', 'Add a seat.', { details: { planUrl: 'https://p/plan' } });
    expect(failureBody(limit)).toEqual({
      success: false,
      error: { code: 'PLAN_SEAT_LIMIT', message: 'Add a seat.' },
      code: 'PLAN_SEAT_LIMIT',
      planUrl: 'https://p/plan',
    });
    expect(failureBody(toAppError(new Error('relation "secret" does not exist')))).toEqual({
      success: false,
      error: { code: 'INTERNAL', message: 'Internal server error' },
      code: 'INTERNAL',
    });
    expect(apiErrorEnvelopeSchema.safeParse(failure('NOT_IMPLEMENTED', 'Not yet.')).success).toBe(true);
  });

  it('names the app of a missing entitlement in error.module', () => {
    const missing = failureBody(entitlementMissingError());
    expect(apiErrorEnvelopeSchema.safeParse(missing).success).toBe(true);
    expect(missing.error).toEqual({
      code: 'ENTITLEMENT_MISSING',
      message: 'WMS is not in your plan yet. Add it in the Portal to use it.',
      module: 'wms',
    });
    const sibling = new AppError('ENTITLEMENT_MISSING', 'CRM is not in your plan.', {
      details: { module: 'crm' },
    });
    expect(failureBody(sibling).error).toMatchObject({ module: 'crm' });
    expect(failureBody(planReadOnlyError()).error).not.toHaveProperty('module');
  });
});
