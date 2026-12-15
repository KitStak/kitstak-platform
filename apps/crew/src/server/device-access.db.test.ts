import { expect, it } from 'vitest';
import { databaseReady } from '@/test/db';
import { POST as agency } from '@/app/api/v1/agency/[token]/route';
import { POST as identify } from '@/app/api/v1/kiosk/identify/route';
import { POST as state } from '@/app/api/v1/kiosk/state/route';
import { POST as punch } from '@/app/api/v1/kiosk/punch/route';
import { POST as photo } from '@/app/api/v1/kiosk/photo/route';
const ready = await databaseReady();
const url = 'https://qa.invalid';
const token = crypto.randomUUID();
function post(data: unknown, authorization = '', origin = url) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, authorization },
    body: JSON.stringify(data),
  });
}
it.skipIf(!ready).each([
  ['identify', identify, { number: '01' }],
  ['state', state, {}],
  ['punch', punch, { clientRef: 'synthetic', kind: 'in' }],
  ['photo', photo, { clientRef: 'synthetic', jpegBase64: 'test' }],
] as const)('%s refuses missing and unknown kiosk tokens', async (_, run, data) => {
  const auth = 'Kiosk ' + token;
  expect((await run(post(data, auth, 'https://other.invalid'))).status).toBe(403);
  expect((await run(post(data))).status).toBe(404);
  const r = await run(post(data, auth));
  expect(r.status).toBe(404);
  expect(r.headers.get('cache-control')).toBe('no-store');
  expect(await r.text()).not.toContain(token);
});
it.skipIf(!ready)('rejects an inactive agency link without echoing it', async () => {
  const r = await agency(post({ rows: [{ firstName: 'New', lastName: 'Person' }] }), {
    params: Promise.resolve({ token }),
  });
  expect(r.status).toBe(404);
  expect(await r.text()).not.toContain(token);
});
