import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveEnd, saveExport } from './download';
import { collector } from './read-zip.test-helper';
import type { ExportEnding } from './readme';
import { ZipStream } from './zip-stream';

async function archive(ending: ExportEnding): Promise<Uint8Array<ArrayBuffer>> {
  const out = collector();
  const zip = new ZipStream(out.sink);
  await zip.text('README.txt', 'hello');
  await zip.end(ending);
  return new Uint8Array(out.bytes());
}

describe('archiveEnd', () => {
  it('tells a whole archive, an incomplete one and a broken one apart', async () => {
    const whole = await archive('complete');
    expect(await archiveEnd(new Blob([whole]))).toBe('complete');
    expect(await archiveEnd(new Blob([await archive('incomplete')]))).toBe('incomplete');
    expect(await archiveEnd(new Blob([await archive('too_large')]))).toBe('too_large');
    expect(await archiveEnd(new Blob([whole.slice(0, -1)]))).toBe('broken');
    expect(await archiveEnd(new Blob([whole.slice(0, 40)]))).toBe('broken');
    expect(await archiveEnd(new Blob([]))).toBe('broken');
  });
});

describe('saveExport', () => {
  const notify = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
  const link = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
  const answer = (body: BodyInit, init?: ResponseInit) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, init)),
    );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('document', { createElement: () => link, body: { appendChild: vi.fn() } });
    vi.stubGlobal('window', { setTimeout: vi.fn() });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('saves a whole archive under the name the server gave', async () => {
    answer(await archive('complete'), {
      headers: { 'content-disposition': 'attachment; filename="crew-a.zip"' },
    });
    await saveExport('/x.zip', notify);
    expect(link.download).toBe('crew-a.zip');
    expect(link.click).toHaveBeenCalledOnce();
    expect(notify.success).toHaveBeenCalledOnce();
  });

  it('saves an incomplete archive and says so', async () => {
    answer(await archive('incomplete'));
    await saveExport('/x.zip', notify);
    expect(link.click).toHaveBeenCalledOnce();
    expect(notify.warning).toHaveBeenCalledOnce();
    expect(notify.success).not.toHaveBeenCalled();
  });

  it('says that the data is too large for one download, and who can help', async () => {
    answer(await archive('too_large'));
    await saveExport('/x.zip', notify);
    expect(link.click).toHaveBeenCalledOnce();
    expect(notify.warning).toHaveBeenCalledExactlyOnceWith(
      'Your data is too large for one download',
      expect.stringContaining('Ask KitStak support'),
    );
  });

  it('saves nothing and shows an error when a 200 answer is cut off', async () => {
    answer((await archive('complete')).slice(0, 40));
    await saveExport('/x.zip', notify);
    expect(link.click).not.toHaveBeenCalled();
    expect(notify.error).toHaveBeenCalledWith('Export failed', expect.stringContaining('nothing was saved'));
  });

  it('shows the sentence of a refusal, and an error when the connection fails', async () => {
    answer(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Only an owner can do this.' } }), {
      status: 403,
    });
    await saveExport('/x.zip', notify);
    expect(notify.error).toHaveBeenLastCalledWith('Export failed', 'Only an owner can do this.');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('network'))),
    );
    await saveExport('/x.zip', notify);
    expect(notify.error).toHaveBeenCalledTimes(2);
    expect(link.click).not.toHaveBeenCalled();
  });
});
