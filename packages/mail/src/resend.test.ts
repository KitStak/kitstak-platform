import { describe, expect, it, vi } from 'vitest';
import {
  CUSTOMER_EMAIL_HELD,
  customerEmailAllowed,
  encodeAttachments,
  idempotencyKeyFor,
  MAX_ATTACHMENT_BYTES,
  resendReady,
  resolveEmailProvider,
  sendWithResend,
  type FetchLike,
} from './resend';

const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as NodeJS.ProcessEnv;
const READY = env({ RESEND_API_KEY: 're_test_123', EMAIL_FROM: 'KitStak <onboarding@resend.dev>' });
const MESSAGE = {
  to: 'ana@example.com',
  subject: 'Reset your password',
  text: 'Open this link.',
  audience: 'account' as const,
};

it('holds every audience even when a caller passes its own settings and a working provider', async () => {
  const fetch = vi.fn<FetchLike>();
  const settings = { ...READY, KITSTAK_MAIL_HOLD: '0', EMAIL_CUSTOMER_SENDS: 'on' };
  try {
    vi.stubEnv('KITSTAK_MAIL_HOLD', '1');
    expect(resolveEmailProvider(settings)).toBe('none');
    expect(resendReady(settings)).toBe(false);
    for (const audience of ['customer', 'team', 'account'] as const) {
      expect(customerEmailAllowed(MESSAGE.to, audience, settings)).toBe(false);
      expect(await sendWithResend({ ...MESSAGE, audience }, { env: settings, fetch })).toMatchObject({
        ok: false,
        kind: 'config',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

it('fails closed on production when a hold setting goes missing', () => {
  try {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('KITSTAK_MAIL_HOLD', undefined);
    expect(resolveEmailProvider(READY)).toBe('none');
  } finally {
    vi.unstubAllEnvs();
  }
});

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

function fakeResend(status: number, body: string) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      body: JSON.parse(init.body) as Record<string, unknown>,
    });
    return { status, text: async () => body };
  };
  return { fetch, calls };
}

describe('resolveEmailProvider', () => {
  it.each([
    [{ RESEND_API_KEY: 're_x' }, 'resend'],
    [{ RESEND_API_KEY: 're_x', EMAIL_PROVIDER: 'RESEND' }, 'resend'],
    [{ RESEND_API_KEY: 're_x', EMAIL_PROVIDER: 'outbox' }, 'outbox'],
    [{ RESEND_API_KEY: 're_x', EMAIL_PROVIDER: 'outbox', NODE_ENV: 'production' }, 'resend'],
    [{ RESEND_API_KEY: '   ' }, 'outbox'],
    [{}, 'outbox'],
    [{ NODE_ENV: 'production' }, 'none'],
  ] as const)('%o gives %s', (values, expected) => {
    expect(resolveEmailProvider(env(values))).toBe(expected);
  });
});

describe('resendReady', () => {
  it('needs both the key and a sender', () => {
    expect(resendReady(READY)).toBe(true);
    expect(resendReady(env({ RESEND_API_KEY: 're_x' }))).toBe(false);
    expect(resendReady(env({ EMAIL_FROM: 'a@b.c' }))).toBe(false);
  });

  it('is false when the outbox is chosen locally', () => {
    expect(resendReady(env({ ...READY, EMAIL_PROVIDER: 'outbox' }))).toBe(false);
  });
});

describe('sendWithResend', () => {
  it('posts the message to Resend with the key and returns the message id', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"msg_1"}');
    const result = await sendWithResend(MESSAGE, { env: READY, fetch });

    expect(result).toEqual({ ok: true, messageId: 'msg_1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers.Authorization).toBe('Bearer re_test_123');
    expect(calls[0]!.body).toEqual({
      from: 'KitStak <onboarding@resend.dev>',
      to: ['ana@example.com'],
      subject: 'Reset your password',
      text: 'Open this link.',
    });
  });

  it('sends html, an idempotency key and a reply-to when given', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"msg_2"}');
    await sendWithResend(
      { ...MESSAGE, html: '<p>Open</p>', dedupeKey: 'reset:1', replyTo: 'ops@acme.test' },
      { env: env({ ...READY, EMAIL_REPLY_TO: 'help@kitstak.test' }), fetch },
    );

    expect(calls[0]!.headers['Idempotency-Key']).toBe(idempotencyKeyFor('reset:1'));
    expect(calls[0]!.body.html).toBe('<p>Open</p>');
    expect(calls[0]!.body.reply_to).toBe('ops@acme.test');
  });

  it('falls back to EMAIL_REPLY_TO and sends no idempotency key without a dedupe key', async () => {
    const { fetch, calls } = fakeResend(200, '{}');
    const result = await sendWithResend(MESSAGE, {
      env: env({ ...READY, EMAIL_REPLY_TO: 'help@kitstak.test' }),
      fetch,
    });

    expect(result).toEqual({ ok: true, messageId: null });
    expect(calls[0]!.headers['Idempotency-Key']).toBeUndefined();
    expect(calls[0]!.body.reply_to).toBe('help@kitstak.test');
  });

  it('does not call Resend without a key or a sender', async () => {
    const { fetch, calls } = fakeResend(200, '{}');
    expect(await sendWithResend(MESSAGE, { env: env({ EMAIL_FROM: 'a@b.c' }), fetch })).toMatchObject({
      ok: false,
      kind: 'config',
    });
    expect(await sendWithResend(MESSAGE, { env: env({ RESEND_API_KEY: 're_x' }), fetch })).toMatchObject({
      ok: false,
      kind: 'config',
    });
    expect(calls).toHaveLength(0);
  });

  it('refuses an empty address without calling Resend', async () => {
    const { fetch, calls } = fakeResend(200, '{}');
    expect(await sendWithResend({ ...MESSAGE, to: '  ' }, { env: READY, fetch })).toMatchObject({
      ok: false,
      kind: 'fatal',
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [401, 'config'],
    [403, 'config'],
    [429, 'config'],
    [400, 'fatal'],
    [409, 'fatal'],
    [422, 'fatal'],
    [500, 'retry'],
    [503, 'retry'],
  ] as const)('classifies status %i as %s', async (status, kind) => {
    const { fetch } = fakeResend(
      status,
      '{"name":"validation_error","message":"The domain is not verified"}',
    );
    const result = await sendWithResend(MESSAGE, { env: READY, fetch });

    expect(result).toEqual({
      ok: false,
      kind,
      error: `Resend answered ${status}. validation_error: The domain is not verified`,
    });
  });

  it('reports a network failure as retry and never leaks the key', async () => {
    const fetch: FetchLike = async () => {
      throw new Error('socket hang up');
    };
    const result = await sendWithResend(MESSAGE, { env: READY, fetch });

    expect(result).toEqual({ ok: false, kind: 'retry', error: 'Could not reach Resend. socket hang up' });
    expect(JSON.stringify(result)).not.toContain('re_test_123');
  });
});

describe('idempotencyKeyFor', () => {
  it('is stable and inside the 256 character limit', () => {
    const long = 'x'.repeat(1000);
    expect(idempotencyKeyFor(long)).toBe(idempotencyKeyFor(long));
    expect(idempotencyKeyFor(long).length).toBeLessThanOrEqual(256);
    expect(idempotencyKeyFor('a')).not.toBe(idempotencyKeyFor('b'));
  });
});

describe('attachments', () => {
  it('sends no attachments field when there are none, so existing mail is unchanged', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"m"}');
    await sendWithResend({ ...MESSAGE, attachments: [] }, { env: READY, fetch });
    expect(calls[0]!.body).not.toHaveProperty('attachments');
  });

  it('encodes bytes as base64 and passes a base64 string through, with the content type', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"m"}');
    const bytes = new TextEncoder().encode('%PDF-1.7 hello');
    const result = await sendWithResend(
      {
        ...MESSAGE,
        attachments: [
          { filename: 'INV-1042.pdf', contentType: 'application/pdf', content: bytes },
          { filename: 'note.txt', base64: 'aGk=' },
        ],
      },
      { env: READY, fetch },
    );
    expect(result).toEqual({ ok: true, messageId: 'm' });
    expect(calls[0]!.body.attachments).toEqual([
      {
        filename: 'INV-1042.pdf',
        content: Buffer.from(bytes).toString('base64'),
        content_type: 'application/pdf',
      },
      { filename: 'note.txt', content: 'aGk=' },
    ]);
  });

  it('refuses a bad file name or bad base64 without calling Resend', async () => {
    const { fetch, calls } = fakeResend(200, '{}');
    expect(
      await sendWithResend(
        { ...MESSAGE, attachments: [{ filename: '../x.pdf', base64: 'aGk=' }] },
        { env: READY, fetch },
      ),
    ).toMatchObject({ ok: false, kind: 'fatal' });
    expect(
      await sendWithResend(
        { ...MESSAGE, attachments: [{ filename: 'x.pdf', base64: 'not base64!' }] },
        { env: READY, fetch },
      ),
    ).toMatchObject({ ok: false, kind: 'fatal' });
    expect(
      await sendWithResend(
        { ...MESSAGE, attachments: [{ filename: '  ', base64: 'aGk=' }] },
        { env: READY, fetch },
      ),
    ).toMatchObject({ ok: false, kind: 'fatal' });
    expect(calls).toHaveLength(0);
  });

  it('refuses attachments above the size limit', () => {
    const big = new Uint8Array(MAX_ATTACHMENT_BYTES + 3);
    expect(encodeAttachments([{ filename: 'big.pdf', content: big }])).toMatchObject({ ok: false });
    expect(encodeAttachments(undefined)).toEqual({ ok: true, value: [] });
  });
});

describe('customer email hold', () => {
  it('lets account and team mail through and holds customer mail by default', () => {
    expect(customerEmailAllowed('ana@example.com', 'account', env({}))).toBe(true);
    expect(customerEmailAllowed('ana@example.com', 'team', env({}))).toBe(true);
    expect(customerEmailAllowed('ana@example.com', 'customer', env({}))).toBe(false);
    expect(customerEmailAllowed('ana@example.com', undefined, env({}))).toBe(false);
  });

  it.each(['on', 'true', '1', 'YES'])('sends customer mail when EMAIL_CUSTOMER_SENDS is %s', (value) => {
    expect(customerEmailAllowed('ana@example.com', 'customer', env({ EMAIL_CUSTOMER_SENDS: value }))).toBe(
      true,
    );
  });

  it('keeps holding for any other EMAIL_CUSTOMER_SENDS value', () => {
    expect(customerEmailAllowed('ana@example.com', 'customer', env({ EMAIL_CUSTOMER_SENDS: 'off' }))).toBe(
      false,
    );
  });

  it('lets allowlisted addresses and domains through while customer mail is off', () => {
    const allow = env({ EMAIL_CUSTOMER_ALLOWLIST: ' Me@Team.test , @kitstak.test,example.org' });
    expect(customerEmailAllowed('me@team.test', 'customer', allow)).toBe(true);
    expect(customerEmailAllowed('bo@kitstak.test', 'customer', allow)).toBe(true);
    expect(customerEmailAllowed('bo@example.org', 'customer', allow)).toBe(true);
    expect(customerEmailAllowed('you@team.test', 'customer', allow)).toBe(false);
    expect(customerEmailAllowed('bo@notkitstak.test', 'customer', allow)).toBe(false);
  });

  it('never calls Resend for held customer mail', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"x"}');
    const result = await sendWithResend({ ...MESSAGE, audience: 'customer' }, { env: READY, fetch });
    expect(result).toEqual({ ok: false, kind: 'fatal', error: CUSTOMER_EMAIL_HELD });
    expect(calls).toHaveLength(0);
  });

  it('treats mail with no audience as customer mail', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"x"}');
    const { audience: _ignored, ...plain } = MESSAGE;
    const result = await sendWithResend(plain, { env: READY, fetch });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('sends customer mail once EMAIL_CUSTOMER_SENDS is on', async () => {
    const { fetch, calls } = fakeResend(200, '{"id":"x"}');
    const result = await sendWithResend(
      { ...MESSAGE, audience: 'customer' },
      { env: env({ ...READY, EMAIL_CUSTOMER_SENDS: 'on' } as Record<string, string>), fetch },
    );
    expect(result).toEqual({ ok: true, messageId: 'x' });
    expect(calls).toHaveLength(1);
  });
});
