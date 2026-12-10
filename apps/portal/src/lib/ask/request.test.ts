import { describe, expect, test } from 'vitest';
import { parseAskRequest, parseFeedbackRequest } from './request';

const ID = '3f2b8c1e-6a4d-4e2b-9c1a-5d7e8f9a0b1c';

describe('parseAskRequest', () => {
  test('reads a question on its own', () => {
    expect(parseAskRequest({ q: '  What was our  margin on Mahco? ' })).toEqual({
      question: 'What was our margin on Mahco?',
      clientId: null,
      period: null,
      today: null,
    });
  });

  test('reads a chosen customer, a chosen period and the day it is for the person', () => {
    expect(
      parseAskRequest({
        q: 'margin on mahco',
        clientId: ID,
        from: '2026-07-01',
        to: '2026-09-30',
        today: '2026-12-02',
      }),
    ).toEqual({
      question: 'margin on mahco',
      clientId: ID,
      period: { from: '2026-07-01', to: '2026-09-30' },
      today: { year: 2026, month: 12, day: 2 },
    });
  });

  test.each([
    [null],
    ['margin'],
    [{}],
    [{ q: 42 }],
    [{ q: 'a' }],
    [{ q: 'x'.repeat(161) }],
    [{ q: 'margin on mahco', clientId: 'not-an-id' }],
    [{ q: 'margin on mahco', from: '2026-07-01' }],
    [{ q: 'margin on mahco', from: '2026-09-30', to: '2026-07-01' }],
    [{ q: 'margin on mahco', from: '2026-02-30', to: '2026-03-01' }],
    [{ q: 'margin on mahco', from: '1990-01-01', to: '2026-03-01' }],
    [{ q: 'margin on mahco', from: '07/01/2026', to: '2026-09-30' }],
    [{ q: 'margin on mahco', today: 'tomorrow' }],
  ])('gives null for %j', (body) => {
    expect(parseAskRequest(body)).toBeNull();
  });
});

describe('parseFeedbackRequest', () => {
  test('reads which answer and whether it helped', () => {
    expect(parseFeedbackRequest({ id: ID, helpful: true })).toEqual({ id: ID, helpful: true });
    expect(parseFeedbackRequest({ id: ID, helpful: false })).toEqual({ id: ID, helpful: false });
  });

  test('gives null for anything else', () => {
    expect(parseFeedbackRequest({ id: 'x', helpful: true })).toBeNull();
    expect(parseFeedbackRequest({ id: ID, helpful: 'yes' })).toBeNull();
    expect(parseFeedbackRequest(null)).toBeNull();
  });
});
