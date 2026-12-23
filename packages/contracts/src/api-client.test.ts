import { describe, expect, it } from 'vitest';
import { ApiClientError, ApiStatusError } from './api-client';

describe('ApiClientError', () => {
  it('says what kind of failure a status is and what to do next', () => {
    const read = (status: number) => {
      const error = new ApiClientError('X', 'Message.', status);
      return [error.kind, error.recovery];
    };
    expect(read(401)).toEqual(['unauthenticated', 'sign_in']);
    expect(read(402)).toEqual(['plan', 'change_plan']);
    expect(read(403)).toEqual(['forbidden', 'none']);
    expect(read(409)).toEqual(['conflict', 'reload']);
    expect(read(422)).toEqual(['invalid', 'fix_input']);
    expect(read(429)).toEqual(['rate_limited', 'retry_later']);
    expect(read(500)).toEqual(['internal', 'retry_later']);
    expect(read(502)).toEqual(['unavailable', 'retry_later']);
  });

  it('counts a request that never arrived as unavailable', () => {
    const error = new ApiClientError('NETWORK_ERROR', 'Offline.', 0);
    expect([error.kind, error.recovery]).toEqual(['unavailable', 'retry_later']);
  });

  it('adds nothing to what is copied or logged from the error', () => {
    expect(Object.keys(new ApiClientError('X', 'Message.', 409, { a: 'b' })).sort()).toEqual([
      'code',
      'fields',
      'name',
      'status',
    ]);
  });
});

describe('ApiStatusError', () => {
  it('gives an app with its own error class the same kind and recovery', () => {
    class AppError extends ApiStatusError {
      readonly status = 409;
    }
    const error = new AppError('Changed by someone else.');
    expect(error).toBeInstanceOf(Error);
    expect([error.message, error.status, error.kind, error.recovery]).toEqual([
      'Changed by someone else.',
      409,
      'conflict',
      'reload',
    ]);
    expect(Object.keys(error)).toEqual(['status']);
  });
});
