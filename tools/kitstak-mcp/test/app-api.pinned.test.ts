/**
 * Pins the words `AppApi` gives for an answer an app refused (T-13), so a move to the shared
 * reader `readApiError` cannot change them. Every expectation here is what the client did before
 * the move. No database and no network: the fetcher is a stub.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AppApi, AppApiError, type AppRequest } from '../src/app-api.js';

const TOKEN = 'kst_secret_token';
const SAVED_OR_NOT = '\nThe change may or may not have been saved: look it up before trying again.';

class TestApi extends AppApi {
  call(request: Partial<AppRequest> = {}): Promise<unknown> {
    return this.send({ method: 'GET', path: '/x', dryRun: null, ...request });
  }
}

function api(status: number, body: unknown, headers?: Record<string, string>): TestApi {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new TestApi(
    'KitStak CRM',
    'https://crm.test',
    TOKEN,
    async () => new Response(text, { status, headers }),
  );
}

/** The message of the error the call fails with, after checking its class and own properties. */
async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AppApiError);
    assert.equal(error.name, 'Error');
    assert.deepEqual(Object.keys(error), []);
    assert.ok(!error.message.includes(TOKEN));
    return error.message;
  }
  throw new Error('Expected the call to fail');
}

describe('AppApi: the contract error body', () => {
  it('gives the message alone', async () => {
    assert.equal(
      await refusal(api(403, { error: { code: 'FORBIDDEN', message: 'You cannot do that' } }).call()),
      'You cannot do that',
    );
  });

  it('reads it next to the CRM `ok: false`', async () => {
    assert.equal(
      await refusal(api(404, { ok: false, error: { code: 'NOT_FOUND', message: 'No such board' } }).call()),
      'No such board',
    );
  });

  it('lists each field problem under the message', async () => {
    assert.equal(
      await refusal(
        api(422, {
          error: {
            code: 'VALIDATION',
            message: 'Some fields are invalid',
            fields: { name: 'Too long', 'owner.email': 'Not an email' },
          },
        }).call(),
      ),
      'Some fields are invalid\nname: Too long\nowner.email: Not an email',
    );
  });

  it('lists `details.issues` instead of `fields` when both are there', async () => {
    assert.equal(
      await refusal(
        api(422, {
          ok: false,
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Some fields are invalid',
            fields: { 'body.name': 'Too long' },
            details: {
              issues: [
                { path: 'body.name', message: 'Too long' },
                { path: 'body.name', message: 'No emoji' },
              ],
            },
          },
        }).call(),
      ),
      'Some fields are invalid\nbody.name: Too long\nbody.name: No emoji',
    );
  });

  it('falls back to `fields` when `details.issues` is empty', async () => {
    assert.equal(
      await refusal(
        api(422, {
          error: {
            code: 'VALIDATION',
            message: 'Invalid',
            fields: { name: 'Required' },
            details: { issues: [] },
          },
        }).call(),
      ),
      'Invalid\nname: Required',
    );
  });

  it('lists at most 20 problems', async () => {
    const fields = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`f${i}`, 'Bad']));
    const message = await refusal(
      api(422, { error: { code: 'VALIDATION', message: 'Invalid', fields } }).call(),
    );
    const lines = message.split('\n');
    assert.equal(lines.length, 21);
    assert.equal(lines[0], 'Invalid');
    assert.equal(lines[20], 'f19: Bad');
  });

  it('ignores requestId, module and other details', async () => {
    assert.equal(
      await refusal(
        api(402, {
          error: {
            code: 'entitlement.missing',
            message: 'Your plan does not include the CRM',
            module: 'crm',
            requestId: 'req_1',
            details: { plan: 'free' },
          },
        }).call(),
      ),
      'Your plan does not include the CRM',
    );
  });

  it('is a refusal even on a success status, and even with data next to it', async () => {
    assert.equal(
      await refusal(
        api(200, { data: { id: 1 }, error: { code: 'CONFLICT', message: 'Already changed' } }).call(),
      ),
      'Already changed',
    );
  });
});

describe('AppApi: 401 and 429', () => {
  it('a 401 gives the server message as sent', async () => {
    assert.equal(
      await refusal(
        api(401, { error: { code: 'UNAUTHENTICATED', message: 'The token is not valid' } }).call(),
      ),
      'The token is not valid',
    );
  });

  it('a 401 with no readable body names the app and the status, not a sign in message', async () => {
    assert.equal(await refusal(api(401, '').call()), 'KitStak CRM answered with status 401.');
    assert.equal(
      await refusal(api(401, '<html>Sign in</html>').call()),
      'KitStak CRM answered with status 401.',
    );
  });

  it('a 429 adds the wait from retry-after to the message', async () => {
    assert.equal(
      await refusal(
        api(
          429,
          { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } },
          { 'retry-after': '17' },
        ).call(),
      ),
      'Too many requests. Try again in 17 seconds.',
    );
  });

  it('a 429 with no retry-after says 60 seconds', async () => {
    assert.equal(
      await refusal(api(429, { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } }).call()),
      'Too many requests. Try again in 60 seconds.',
    );
  });

  it('a 429 does not read the wait from `details`', async () => {
    assert.equal(
      await refusal(
        api(429, {
          error: { code: 'RATE_LIMITED', message: 'Slow down.', details: { retryAfterSeconds: 5 } },
        }).call(),
      ),
      'Slow down. Try again in 60 seconds.',
    );
  });

  it('a 429 that is not JSON still says how long to wait, before the field list', async () => {
    assert.equal(
      await refusal(api(429, 'Too Many Requests', { 'retry-after': '3' }).call()),
      'KitStak CRM answered with status 429. Try again in 3 seconds.',
    );
    assert.equal(
      await refusal(
        api(
          429,
          { error: { code: 'RATE_LIMITED', message: 'Wait.', fields: { a: 'b' } } },
          { 'retry-after': '3' },
        ).call(),
      ),
      'Wait. Try again in 3 seconds.\na: b',
    );
  });
});

describe('AppApi: a body that is not the contract', () => {
  for (const [name, status, body] of [
    ['a proxy page', 502, '<html><body>Bad gateway</body></html>'],
    ['an empty body', 500, ''],
    ['an empty object', 500, {}],
    ['JSON null', 500, null],
    ['an array', 500, []],
    ['a JSON string', 500, '"down"'],
    ['an error object with no message', 400, { error: { code: 'BAD_REQUEST' } }],
    [
      'the older body with the message as a string in `error`',
      403,
      { error: 'Not allowed', code: 'FORBIDDEN' },
    ],
    ['a failed status with data and no error', 500, { data: { id: 1 } }],
  ] as const) {
    it(`${name} names the app and the status`, async () => {
      assert.equal(await refusal(api(status, body).call()), `KitStak CRM answered with status ${status}.`);
    });
  }

  it('a success status with no `data` names the app and the status', async () => {
    assert.equal(await refusal(api(200, { ok: true }).call()), 'KitStak CRM answered with status 200.');
    assert.equal(await refusal(api(200, 'OK').call()), 'KitStak CRM answered with status 200.');
  });

  it('keeps an empty message as sent', async () => {
    assert.equal(await refusal(api(400, { error: { code: 'BAD_REQUEST', message: '' } }).call()), '');
  });

  it('keeps the message of an error with keys the contract does not know, or no code', async () => {
    assert.equal(
      await refusal(api(409, { error: { code: 'CONFLICT', message: 'Busy', hint: 'reload' } }).call()),
      'Busy',
    );
    assert.equal(await refusal(api(400, { error: { message: 'Nope' } }).call()), 'Nope');
  });

  it('`error: null` on a failed status names the app and the status', async () => {
    assert.equal(
      await refusal(api(500, { error: null, data: 1 }).call()),
      'KitStak CRM answered with status 500.',
    );
  });
});

describe('AppApi: what a write says about being saved', () => {
  const write = { method: 'POST', path: '/x', body: {}, dryRun: false } as const;

  it('a refusal the app worded is certain: nothing is added', async () => {
    assert.equal(
      await refusal(
        api(422, { error: { code: 'VALIDATION', message: 'Invalid', fields: { a: 'b' } } }).call(write),
      ),
      'Invalid\na: b',
    );
    assert.equal(
      await refusal(
        api(429, { error: { code: 'RATE_LIMITED', message: 'Wait.' } }, { 'retry-after': '2' }).call(write),
      ),
      'Wait. Try again in 2 seconds.',
    );
  });

  it('a 5xx, even worded by the app, may have been saved', async () => {
    assert.equal(
      await refusal(api(500, { error: { code: 'INTERNAL', message: 'Something broke' } }).call(write)),
      `Something broke${SAVED_OR_NOT}`,
    );
  });

  it('an answer that cannot be read may have been saved', async () => {
    assert.equal(
      await refusal(api(502, '<html></html>').call(write)),
      `KitStak CRM answered with status 502.${SAVED_OR_NOT}`,
    );
    assert.equal(
      await refusal(api(400, {}).call(write)),
      `KitStak CRM answered with status 400.${SAVED_OR_NOT}`,
    );
    assert.equal(
      await refusal(api(200, { ok: true }).call(write)),
      `KitStak CRM answered with status 200.${SAVED_OR_NOT}`,
    );
  });

  it('the older string error counts as worded by the app: status line, nothing added', async () => {
    assert.equal(
      await refusal(api(403, { error: 'Not allowed' }).call(write)),
      'KitStak CRM answered with status 403.',
    );
  });

  it('a read or a dry run never adds it', async () => {
    assert.equal(await refusal(api(502, '').call({ dryRun: null })), 'KitStak CRM answered with status 502.');
    assert.equal(
      await refusal(api(502, '').call({ method: 'POST', body: {}, dryRun: true })),
      'KitStak CRM answered with status 502.',
    );
  });
});

describe('AppApi: no answer, and success', () => {
  const silent = () =>
    new TestApi('KitStak CRM', 'https://crm.test', TOKEN, async () => {
      throw new Error(`socket closed ${TOKEN}`);
    });

  it('says nothing was changed for a read or a dry run', async () => {
    const expected = 'KitStak CRM did not answer at https://crm.test. Nothing was changed.';
    assert.equal(await refusal(silent().call()), expected);
    assert.equal(await refusal(silent().call({ method: 'POST', body: {}, dryRun: true })), expected);
  });

  it('says the write may have been saved', async () => {
    assert.equal(
      await refusal(silent().call({ method: 'POST', body: {}, dryRun: false })),
      'KitStak CRM did not answer at https://crm.test. The change may or may not have been saved: look it up before trying again.',
    );
  });

  it('resolves with `data`, from both answer shapes', async () => {
    assert.deepEqual(await api(200, { ok: true, data: { id: 1 } }).call(), { id: 1 });
    assert.deepEqual(await api(200, { data: null }).call(), null);
  });

  it('does not believe a dry run the app did not confirm', async () => {
    assert.equal(
      await refusal(api(200, { data: { id: 1 } }).call({ method: 'POST', body: {}, dryRun: true })),
      'KitStak CRM did not confirm the dry run, so the change may have been saved. Look it up before doing anything else.',
    );
    assert.deepEqual(
      await api(200, { data: { id: 1 }, meta: { dryRun: true } }).call({
        method: 'POST',
        body: {},
        dryRun: true,
      }),
      { id: 1 },
    );
  });
});
