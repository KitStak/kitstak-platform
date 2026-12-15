import { describe, expect, it } from 'vitest';
import {
  apiErrorBody,
  BASE_ERROR_STATUS,
  BaseDomainError,
  createDomainErrors,
  domainErrorHelpers,
  publicError,
  validationIssues,
  validationMessages,
  zodFields,
} from './domain-errors';

it('returns plain server action fields while preserving inherited field names', () => {
  const fields = zodFields({
    issues: [
      { path: ['constructor'], message: 'First' },
      { path: ['constructor'], message: 'Second' },
      { path: ['__proto__'], message: 'Required' },
    ],
  });
  expect(Object.getPrototypeOf(fields)).toBe(Object.prototype);
  expect(Object.entries(fields)).toEqual([
    ['constructor', 'First'],
    ['__proto__', 'Required'],
  ]);
});

it('keeps CRM issue codes, WMS arrays and first-message clients compatible', () => {
  const input = {
    issues: [
      { path: [], message: 'Form', code: 'custom', input: 'private' },
      { path: ['lines', 1, 'cost'], message: 'First' },
      { path: ['lines', 1, 'cost'], message: 'Second' },
    ],
  };
  expect(validationIssues(input)[0]).toEqual({ path: '', message: 'Form', code: 'custom' });
  expect(validationMessages(input)).toEqual({ _: ['Form'], 'lines.1.cost': ['First', 'Second'] });
  expect(zodFields(input)).toEqual({ form: 'Form', 'lines.1.cost': 'First' });
});

it('projects normalized errors without leaking private metadata to legacy adapters', () => {
  const failure = {
    code: 'FORBIDDEN',
    message: 'Access denied',
    cause: Error('internal'),
    details: { private: true },
    headers: { private: true },
  };
  expect(publicError(failure)).toEqual({ code: 'FORBIDDEN', message: 'Access denied' });
});

const STATUS = { ...BASE_ERROR_STATUS, LOCKED: 423 } as const;
it('separates app constructors and keeps extra statuses local', () => {
  const a = createDomainErrors(STATUS);
  const b = createDomainErrors(BASE_ERROR_STATUS);
  const locked = new a.DomainError('LOCKED', 'Closed');
  expect(locked.status).toBe(423);
  expect(a.isDomainError(locked)).toBe(true);
  expect(b.isDomainError(locked)).toBe(false);
  expect(b.ERROR_CODES).not.toContain('LOCKED');
  expect(b.invalid('Missing', { title: 'Required' })).toMatchObject({
    status: 422,
    fields: { title: 'Required' },
  });
  expect(a.isDomainError(b.forbidden())).toBe(false);
});
type Code = keyof typeof STATUS;

class AppError extends BaseDomainError<Code> {
  constructor(code: Code, message: string, fields?: Record<string, string>) {
    super(code, STATUS, message, fields);
  }
}
class OtherAppError extends BaseDomainError<keyof typeof BASE_ERROR_STATUS> {
  constructor(code: keyof typeof BASE_ERROR_STATUS, message: string) {
    super(code, BASE_ERROR_STATUS, message);
  }
}

const helpers = domainErrorHelpers((code, message, fields) => new AppError(code, message, fields));

describe('BaseDomainError', () => {
  it('takes its status from the app map, extra codes included', () => {
    expect(new AppError('NOT_ENTITLED', 'x').status).toBe(402);
    expect(new AppError('plan.read_only', 'x').status).toBe(402);
    expect(new AppError('LOCKED', 'Closed day.').status).toBe(423);
    const error = new AppError('VALIDATION', 'Check the form.', { name: 'Give it a name.' });
    expect(error).toMatchObject({
      name: 'DomainError',
      code: 'VALIDATION',
      status: 422,
      message: 'Check the form.',
    });
    expect(error.fields).toEqual({ name: 'Give it a name.' });
  });

  it("keeps each app's class apart", () => {
    expect(new AppError('CONFLICT', 'x')).not.toBeInstanceOf(OtherAppError);
    expect(new OtherAppError('CONFLICT', 'x')).not.toBeInstanceOf(AppError);
    expect(new AppError('CONFLICT', 'x')).toBeInstanceOf(Error);
  });
});

describe('domainErrorHelpers', () => {
  it("builds the app's own errors with the shared copy", () => {
    const missing = helpers.notFound('That job');
    expect(missing).toBeInstanceOf(AppError);
    expect(missing).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(missing.message).toBe("That job doesn't exist or you no longer have access to it.");
    expect(helpers.forbidden()).toMatchObject({
      code: 'FORBIDDEN',
      message: "You don't have permission to do that.",
    });
    expect(helpers.conflict('Taken.')).toMatchObject({ code: 'CONFLICT', status: 409 });
    expect(helpers.invalid('Fix it.', { a: 'b' })).toMatchObject({ code: 'VALIDATION', fields: { a: 'b' } });
  });
});

it('keeps safe fields and excludes exception metadata from API failures', () => {
  const error = Object.assign(new AppError('VALIDATION', 'Correct it', { name: 'Required' }), {
    detail: 'private',
  });
  expect(apiErrorBody(error)).toEqual({
    error: { code: 'VALIDATION', message: 'Correct it', fields: { name: 'Required' } },
  });
  expect(apiErrorBody(new AppError('LOCKED', 'Held'))).toEqual({
    error: { code: 'LOCKED', message: 'Held' },
  });
  expect(apiErrorBody()).toEqual({
    error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
  });
});
