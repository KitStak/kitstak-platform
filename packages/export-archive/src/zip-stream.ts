/**
 * A streaming ZIP writer for "Export everything" (T-26, LIFE-04; shared by the apps since F-138).
 *
 * Entries are deflated, and each entry is written as it is produced (sizes and CRC follow the
 * data in a data descriptor), so a table of any length never sits in memory and the archive
 * leaves the server as a stream: a serverless function may not answer with a buffer of more than
 * 4.5 MB. Names are UTF-8. Every unzip tool reads this form. No ZIP64: the caller stops before
 * 4 GB.
 *
 * Once the first byte is sent an error can no longer be answered as one: the browser would save a
 * broken file and call it done. So a file whose reading fails is closed where it stands
 * (`tryFile`), the archive goes on, and `end` marks it as not complete for the browser
 * (`./download`). Only a reader that went away stops the archive.
 *
 * Server code only. The guard is the imports below: `node:zlib` and `node:events` do not exist
 * in a browser bundle, so a client component that imports this file fails the build. The package
 * does not depend on `server-only` (no shared package does, and it throws under plain Node, where
 * the tests of this package run); the app modules that call the writer carry that import.
 */
import { once } from 'node:events';
import { crc32, createDeflateRaw } from 'node:zlib';
import { INCOMPLETE_COMMENT, TOO_LARGE_COMMENT, type ExportEnding } from './readme';

/** Receives the bytes of the archive in order. May wait (backpressure) or throw (reader gone). */
export type ZipSink = (chunk: Uint8Array) => Promise<void> | void;

/** Hands one piece of an entry's content to the archive. */
export type ZipPush = (bytes: Uint8Array) => Promise<void>;

const END_COMMENTS: Readonly<Record<ExportEnding, string>> = {
  complete: '',
  too_large: TOO_LARGE_COMMENT,
  incomplete: INCOMPLETE_COMMENT,
};

interface Entry {
  readonly name: Uint8Array;
  readonly offset: number;
  readonly crc: number;
  readonly compressed: number;
  readonly size: number;
}

const encoder = new TextEncoder();
/** Bit 3: sizes follow the data. Bit 11: the name is UTF-8. */
const FLAGS = 0x0808;
const DEFLATE = 8;

/** DOS date and time of a moment, as ZIP stores them. */
function dosTime(at: Date): { readonly time: number; readonly date: number } {
  const year = Math.max(1980, at.getUTCFullYear());
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

export class ZipStream {
  private readonly entries: Entry[] = [];
  private offset = 0;
  /** Set once the sink refused a chunk: the reader went away and nothing more can be written. */
  private sinkFailed = false;
  private readonly stamp: { readonly time: number; readonly date: number };

  constructor(
    private readonly sink: ZipSink,
    at: Date = new Date(),
  ) {
    this.stamp = dosTime(at);
  }

  /** Bytes handed to the sink so far. */
  get bytesWritten(): number {
    return this.offset;
  }

  private async emit(chunk: Uint8Array): Promise<void> {
    this.offset += chunk.length;
    try {
      await this.sink(chunk);
    } catch (error) {
      this.sinkFailed = true;
      throw error;
    }
  }

  /**
   * Adds one file whose reading may fail. When `write` throws, the entry is closed with what was
   * pushed so far, the archive stays valid, and the error is returned for the caller to report.
   * Null when the file is whole. Still throws when the sink fails: there is no reader any more.
   */
  async tryFile(
    name: string,
    write: (push: ZipPush) => Promise<void>,
  ): Promise<{ readonly error: unknown } | null> {
    try {
      await this.file(name, write);
      return null;
    } catch (error) {
      if (this.sinkFailed) throw error;
      return { error };
    }
  }

  /**
   * Adds one file. `write` pushes its content piece by piece; the entry closes when it returns.
   * When `write` throws, the entry is closed all the same and the error is thrown on.
   */
  async file(name: string, write: (push: ZipPush) => Promise<void>): Promise<void> {
    const nameBytes = encoder.encode(name);
    const offset = this.offset;
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, FLAGS, true);
    lv.setUint16(8, DEFLATE, true);
    lv.setUint16(10, this.stamp.time, true);
    lv.setUint16(12, this.stamp.date, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    await this.emit(local);

    let crc = 0;
    let size = 0;
    let compressed = 0;
    const deflater = createDeflateRaw();
    const pump = (async () => {
      for await (const chunk of deflater as AsyncIterable<Buffer>) {
        compressed += chunk.length;
        await this.emit(chunk);
      }
    })();
    // A sink that fails (the reader went away) must also free a writer waiting on the deflater.
    const failed = new Promise<never>((_resolve, reject) => {
      pump.catch((error: unknown) => {
        deflater.destroy();
        reject(error instanceof Error ? error : new Error('The archive could not be written'));
      });
    });
    failed.catch(() => undefined);
    const push: ZipPush = async (bytes) => {
      if (bytes.length === 0) return;
      if (deflater.destroyed) await failed;
      crc = crc32(bytes, crc);
      size += bytes.length;
      if (!deflater.write(bytes)) await Promise.race([once(deflater, 'drain'), failed]);
    };
    let failure: { readonly error: unknown } | null = null;
    try {
      await write(push);
    } catch (error) {
      if (this.sinkFailed) {
        deflater.destroy();
        await pump.catch(() => undefined);
        throw error;
      }
      failure = { error };
    }
    deflater.end();
    await pump;

    const descriptor = new Uint8Array(16);
    const dv = new DataView(descriptor.buffer);
    dv.setUint32(0, 0x08074b50, true);
    dv.setUint32(4, crc, true);
    dv.setUint32(8, compressed, true);
    dv.setUint32(12, size, true);
    await this.emit(descriptor);
    this.entries.push({ name: nameBytes, offset, crc, compressed, size });
    if (failure) throw failure.error;
  }

  /** Adds one small file whose content is already in hand. */
  async text(name: string, content: string): Promise<void> {
    await this.file(name, async (push) => await push(encoder.encode(content)));
  }

  /**
   * Writes the directory of the archive. Nothing may be added after it. An
   * archive that is not complete says why in its end record, which is how the browser knows.
   */
  async end(ending: ExportEnding = 'complete'): Promise<void> {
    const start = this.offset;
    for (const entry of this.entries) {
      const central = new Uint8Array(46 + entry.name.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, FLAGS, true);
      cv.setUint16(10, DEFLATE, true);
      cv.setUint16(12, this.stamp.time, true);
      cv.setUint16(14, this.stamp.date, true);
      cv.setUint32(16, entry.crc, true);
      cv.setUint32(20, entry.compressed, true);
      cv.setUint32(24, entry.size, true);
      cv.setUint16(28, entry.name.length, true);
      cv.setUint32(42, entry.offset, true);
      central.set(entry.name, 46);
      await this.emit(central);
    }
    const size = this.offset - start;
    const comment = encoder.encode(END_COMMENTS[ending]);
    const end = new Uint8Array(22 + comment.length);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, this.entries.length, true);
    ev.setUint16(10, this.entries.length, true);
    ev.setUint32(12, size, true);
    ev.setUint32(16, start, true);
    ev.setUint16(20, comment.length, true);
    end.set(comment, 22);
    await this.emit(end);
  }
}

/**
 * A web `ReadableStream` fed by `run` through a sink that waits while the reader is behind, so
 * the archive is produced at the pace it is downloaded. A cancelled download stops the run.
 */
export function streamFromSink(run: (sink: ZipSink) => Promise<void>): ReadableStream<Uint8Array> {
  let wake: (() => void) | null = null;
  let cancelled = false;
  const release = (): void => {
    wake?.();
    wake = null;
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const sink: ZipSink = async (chunk) => {
          if (cancelled) throw new Error('The download was cancelled');
          controller.enqueue(chunk);
          if ((controller.desiredSize ?? 1) <= 0)
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          if (cancelled) throw new Error('The download was cancelled');
        };
        void run(sink).then(
          () => {
            if (!cancelled) controller.close();
          },
          (error: unknown) => {
            if (!cancelled) controller.error(error);
          },
        );
      },
      pull() {
        release();
      },
      cancel() {
        cancelled = true;
        release();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 1 << 20 }),
  );
}
