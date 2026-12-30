/**
 * The browser side of "Export everything": downloads the archive, checks that it is whole, saves
 * it and tells the person how it went.
 *
 * The archive is a stream, so the status is 200 before the server knows whether every read will
 * work, and a connection that is cut can look like a normal end. A plain link would save the broken
 * file and call it done. The end record of a ZIP is its last bytes, so an archive that has it is
 * whole; a comment in it says that files are missing rows and why (`./readme`).
 */
import { apiErrorSentence } from '@kitstak/contracts/api-error';
import { TOO_LARGE_COMMENT, type ExportEnding } from './readme';

/** The toast helper of the app. */
export interface ExportNotify {
  readonly success: (title: string, description?: string) => unknown;
  readonly warning: (title: string, description?: string) => unknown;
  readonly error: (title: string, description?: string) => unknown;
}

const FAILED = 'Export failed';
const STOPPED = 'The download stopped before the end, so nothing was saved. Please try again.';

/** How an archive ends. `broken`: it has no end record, so unzip tools cannot open it. */
export type ArchiveEnd = ExportEnding | 'broken';

const END_RECORD = 22;

export async function archiveEnd(archive: Blob): Promise<ArchiveEnd> {
  // The comment the server writes is far shorter than this.
  const tail = new Uint8Array(await archive.slice(-1024).arrayBuffer());
  const view = new DataView(tail.buffer);
  for (let at = tail.length - END_RECORD; at >= 0; at -= 1) {
    if (view.getUint32(at, true) !== 0x06054b50) continue;
    const comment = view.getUint16(at + 20, true);
    if (at + END_RECORD + comment !== tail.length) continue;
    if (comment === 0) return 'complete';
    const text = new TextDecoder().decode(tail.subarray(at + END_RECORD));
    return text === TOO_LARGE_COMMENT ? 'too_large' : 'incomplete';
  }
  return 'broken';
}

function save(archive: Blob, fileName: string): void {
  const url = URL.createObjectURL(archive);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Never throws: every outcome is told through `notify`. */
export async function saveExport(
  url: string,
  notify: ExportNotify,
  headers: Readonly<Record<string, string>> = {},
): Promise<void> {
  try {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      notify.error(FAILED, apiErrorSentence(response.status, body, 'The export failed. Please try again.'));
      return;
    }
    const archive = await response.blob();
    const end = await archiveEnd(archive);
    if (end === 'broken') {
      notify.error(FAILED, STOPPED);
      return;
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    save(archive, /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'export.zip');
    if (end === 'complete') notify.success('Export downloaded', 'A ZIP of CSV files');
    else if (end === 'too_large')
      notify.warning(
        'Your data is too large for one download',
        'Part of it was saved, and README.txt in the ZIP lists what is missing. Ask KitStak support for a full export.',
      );
    else
      notify.warning(
        'Export downloaded, but it is not complete',
        'README.txt in the ZIP says what is missing.',
      );
  } catch {
    notify.error(FAILED, STOPPED);
  }
}
