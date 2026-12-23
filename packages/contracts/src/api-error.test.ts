import { describe, expect, it } from 'vitest';
import {
  API_ERROR_KINDS,
  API_ERROR_STATUSES,
  INTERNAL_API_ERROR,
  apiError,
  apiErrorEnvelope,
  apiErrorEnvelopeSchema,
  apiErrorKind,
  apiErrorRecovery,
  apiErrorSchema,
  apiErrorSentence,
  readApiError,
} from './api-error';

describe('the API error contract', () => {
  it('builds the error from public parts only and leaves out what is empty', () => {
    const failure = { code: 'FORBIDDEN', message: 'No.', cause: Error('private'), headers: { a: 'b' } };
    expect(apiError(failure)).toEqual({ code: 'FORBIDDEN', message: 'No.' });
    expect(apiError({ code: 'VALIDATION', message: 'Check it.', fields: {} })).toEqual({
      code: 'VALIDATION',
      message: 'Check it.',
    });
    expect(
      apiErrorEnvelope({
        code: 'VALIDATION',
        message: 'Check it.',
        fields: { name: 'Give it a name.' },
        details: { issues: [] },
        requestId: 'r1',
        module: 'crm',
      }),
    ).toEqual({
      error: {
        code: 'VALIDATION',
        message: 'Check it.',
        fields: { name: 'Give it a name.' },
        details: { issues: [] },
        requestId: 'r1',
        module: 'crm',
      },
    });
    expect(apiErrorEnvelope()).toEqual({ error: INTERNAL_API_ERROR });
  });

  it('accepts the contract and refuses anything else under error', () => {
    expect(apiErrorSchema.safeParse({ code: 'X', message: 'Y' }).success).toBe(true);
    expect(apiErrorEnvelopeSchema.safeParse({ ok: false, error: { code: 'X', message: 'Y' } }).success).toBe(
      true,
    );
    for (const bad of [
      { error: 'A plain sentence' },
      { error: { code: 'X' } },
      { error: { code: '', message: 'Y' } },
      { error: { code: 'X', message: 'Y', stack: 'at ...' } },
      { error: { code: 'X', message: 'Y', fields: { name: ['a list'] } } },
      { code: 'X', message: 'Y' },
    ]) {
      expect(apiErrorEnvelopeSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('gives every allowed status one kind and every kind a recovery', () => {
    expect(Object.fromEntries(API_ERROR_STATUSES.map((status) => [status, apiErrorKind(status)]))).toEqual({
      400: 'invalid',
      401: 'unauthenticated',
      402: 'plan',
      403: 'forbidden',
      404: 'not_found',
      405: 'invalid',
      409: 'conflict',
      413: 'invalid',
      415: 'invalid',
      422: 'invalid',
      423: 'conflict',
      429: 'rate_limited',
      500: 'internal',
      503: 'unavailable',
    });
    expect([502, 504, 418, 599].map(apiErrorKind)).toEqual([
      'unavailable',
      'unavailable',
      'internal',
      'internal',
    ]);
    expect(Object.fromEntries(API_ERROR_KINDS.map((kind) => [kind, apiErrorRecovery(kind)]))).toEqual({
      unauthenticated: 'sign_in',
      forbidden: 'none',
      not_found: 'none',
      conflict: 'reload',
      invalid: 'fix_input',
      plan: 'change_plan',
      rate_limited: 'retry_later',
      unavailable: 'retry_later',
      internal: 'retry_later',
    });
  });
});

describe('readApiError', () => {
  it('reads the contract from any app', () => {
    expect(
      readApiError(422, {
        ok: false,
        error: { code: 'VALIDATION', message: 'Check it.', fields: { a: 'b' } },
      }),
    ).toEqual({
      code: 'VALIDATION',
      message: 'Check it.',
      fields: { a: 'b' },
      status: 422,
      kind: 'invalid',
      recovery: 'fix_input',
    });
  });

  it('still reads the older body with the message as a string', () => {
    expect(
      readApiError(402, {
        success: false,
        error: 'The plan is view only.',
        code: 'PLAN_READ_ONLY',
        fieldErrors: { sku: ['Give it a SKU.', 'Too long.'], empty: [] },
        requestId: 'r9',
      }),
    ).toEqual({
      code: 'PLAN_READ_ONLY',
      message: 'The plan is view only.',
      fields: { sku: 'Give it a SKU.' },
      requestId: 'r9',
      status: 402,
      kind: 'plan',
      recovery: 'change_plan',
    });
  });

  it('reads a bare message and takes the code from the status', () => {
    expect(readApiError(429, { ok: false, results: [], error: 'Too many searches.' })).toEqual({
      code: 'RATE_LIMITED',
      message: 'Too many searches.',
      status: 429,
      kind: 'rate_limited',
      recovery: 'retry_later',
    });
  });

  it('turns a body that is not the contract into a generic error for its status', () => {
    expect(readApiError(401, '<html>')).toMatchObject({ code: 'UNAUTHENTICATED', recovery: 'sign_in' });
    expect(readApiError(502, null)).toEqual({
      ...INTERNAL_API_ERROR,
      status: 502,
      kind: 'unavailable',
      recovery: 'retry_later',
    });
    expect(readApiError(500, { error: { code: 'X', message: 'Y', stack: 'leak' } })).toMatchObject({
      code: 'INTERNAL',
      message: INTERNAL_API_ERROR.message,
    });
  });
});

describe('apiErrorSentence', () => {
  it("shows the server's sentence, from the contract or the older plain string", () => {
    const error = { code: 'CONFLICT', message: 'The job is closed.' };
    expect(apiErrorSentence(409, { error }, 'Fallback.')).toBe('The job is closed.');
    expect(apiErrorSentence(409, { error: 'The job is closed.' }, 'Fallback.')).toBe('The job is closed.');
  });

  it.each([null, undefined, 'text', [], {}, { error: null }, { error: '' }])(
    'shows the fallback for a body that carries no error: %j',
    (body) => {
      expect(apiErrorSentence(500, body, 'Fallback.')).toBe('Fallback.');
    },
  );

  it('never shows an error it cannot read', () => {
    expect(apiErrorSentence(500, { error: { stack: 'secret' } }, 'Fallback.')).toBe(
      INTERNAL_API_ERROR.message,
    );
  });
});
