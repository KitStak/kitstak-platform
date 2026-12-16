import { expect, it } from 'vitest';
import { zipHeader } from '../scripts/download-checks';

it('accepts split ZIP headers and stops reading before the archive contents', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(80, 75));
      controller.enqueue(Uint8Array.of(3, 4, 0));
    },
    cancel() {
      cancelled = true;
    },
  });
  expect(await zipHeader(new Response(body, { headers: { 'content-type': 'application/zip' } }))).toBe(true);
  expect(cancelled).toBe(true);
});
it.each([
  ['text/html', [80, 75, 3, 4]],
  ['application/zip', [80, 75]],
  ['application/zip', [80, 75, 0, 0]],
  ['application/zip', []],
] as const)('rejects wrong content or type %s %j', async (type, bytes) => {
  expect(await zipHeader(new Response(Uint8Array.from(bytes), { headers: { 'content-type': type } }))).toBe(
    false,
  );
});
