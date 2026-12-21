import { it, vi, expect } from 'vitest';
import { sendCompanyMail } from './company-mail';

it('stops before reading SMTP credentials, rendering or sending through any transport', async () => {
  try {
    vi.stubEnv('KITSTAK_MAIL_HOLD', '1');
    vi.stubEnv('EMAIL_CUSTOMER_SENDS', 'on');
    const db = new Proxy(
      {},
      {
        get: () => {
          throw Error('unexpected database access');
        },
      },
    );
    for (const audience of ['account', 'team', 'customer'] as const) {
      const result = await sendCompanyMail(db as Parameters<typeof sendCompanyMail>[0], {
        to: 'fixture@example.invalid',
        text: 'fixture',
        subject: 'fixture',
        audience,
      });
      expect(result).toEqual({ delivered: false, held: true, transport: 'log' });
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
