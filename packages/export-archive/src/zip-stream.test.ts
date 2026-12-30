import { describe, expect, it } from 'vitest';
import { collector, readZip } from './read-zip.test-helper';
import { INCOMPLETE_COMMENT } from './readme';
import { streamFromSink, ZipStream } from './zip-stream';

const encoder = new TextEncoder();

describe('ZipStream', () => {
  it('writes entries a reader opens, with UTF-8 names and contents', async () => {
    const out = collector();
    const zip = new ZipStream(out.sink, new Date('2026-12-23T10:20:30Z'));
    await zip.text('README.txt', 'hello');
    await zip.file('données.csv', async (push) => {
      await push(encoder.encode('a,b\r\n'));
      await push(encoder.encode('1,é\r\n'));
    });
    await zip.file('empty.csv', async () => undefined);
    await zip.end();
    const files = readZip(out.bytes());
    expect([...files.keys()]).toEqual(['README.txt', 'données.csv', 'empty.csv']);
    expect(files.get('README.txt')).toBe('hello');
    expect(files.get('données.csv')).toBe('a,b\r\n1,é\r\n');
    expect(files.get('empty.csv')).toBe('');
    expect(zip.bytesWritten).toBe(out.bytes().length);
  });

  it('deflates a large entry pushed in many pieces', async () => {
    const out = collector();
    const zip = new ZipStream(out.sink);
    const line = encoder.encode(`${'x'.repeat(200)}\r\n`);
    await zip.file('big.csv', async (push) => {
      for (let i = 0; i < 20_000; i += 1) await push(line);
    });
    await zip.end();
    const bytes = out.bytes();
    expect(bytes.length).toBeLessThan(200_000);
    expect(readZip(bytes).get('big.csv')?.length).toBe(20_000 * 202);
  });

  it('closes a file whose reading fails in the middle, goes on, and still opens', async () => {
    const out = collector();
    const zip = new ZipStream(out.sink);
    const boom = new Error('relation does not exist');
    await zip.text('before.csv', 'a');
    const failure = await zip.tryFile('broken.csv', async (push) => {
      await push(encoder.encode('id\r\n1\r\n'));
      throw boom;
    });
    expect(failure).toEqual({ error: boom });
    expect(await zip.tryFile('after.csv', async (push) => push(encoder.encode('b')))).toBeNull();
    await zip.end('incomplete');
    const files = readZip(out.bytes());
    expect([...files]).toEqual([
      ['before.csv', 'a'],
      ['broken.csv', 'id\r\n1\r\n'],
      ['after.csv', 'b'],
    ]);
    expect(new TextDecoder().decode(out.bytes()).endsWith(INCOMPLETE_COMMENT)).toBe(true);
  });

  it('does not take a reader that went away for a file that failed', async () => {
    const zip = new ZipStream(() => {
      throw new Error('reader gone');
    });
    await expect(zip.tryFile('a.csv', async () => undefined)).rejects.toThrow('reader gone');
  });

  it('fails the writer when the sink fails, and never hangs', async () => {
    let calls = 0;
    const zip = new ZipStream(() => {
      calls += 1;
      if (calls > 1) throw new Error('reader gone');
    });
    const chunk = new Uint8Array(1 << 16).map((_, i) => (i * 31) & 0xff);
    await expect(
      zip.file('a.csv', async (push) => {
        for (let i = 0; i < 400; i += 1) await push(chunk);
      }),
    ).rejects.toThrow('reader gone');
  });
});

describe('streamFromSink', () => {
  it('delivers the bytes in order and closes', async () => {
    const stream = streamFromSink(async (sink) => {
      for (let i = 0; i < 5; i += 1) await sink(new Uint8Array(700_000).fill(i));
    });
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    expect(bytes.length).toBe(3_500_000);
    expect([bytes[0], bytes[700_000], bytes[3_499_999]]).toEqual([0, 1, 4]);
  });

  it('passes a failure of the run to the reader', async () => {
    const stream = streamFromSink(async (sink) => {
      await sink(new Uint8Array(10));
      throw new Error('database went away');
    });
    await expect(new Response(stream).arrayBuffer()).rejects.toThrow('database went away');
  });

  it('stops the run when the download is cancelled', async () => {
    let stopped: unknown = null;
    const stream = streamFromSink(async (sink) => {
      try {
        for (;;) await sink(new Uint8Array(600_000));
      } catch (error) {
        stopped = error;
        throw error;
      }
    });
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBeInstanceOf(Error);
  });
});
