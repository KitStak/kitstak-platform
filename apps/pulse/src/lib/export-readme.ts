/**
 * README.txt of "Download everything" (F-207): which files the ZIP holds, how many rows, and
 * whether the download is complete. The archive is streamed file by file and stops reading at a
 * time and a size limit, so this is its last entry.
 */
import { EXPORT_ERROR_LINES, failedFileText } from '@kitstak/export-archive/readme';

export interface ReadmeFile {
  readonly name: string;
  readonly rows: number;
  /**
   * `cut`: the file holds the most rows one file may hold. `skipped`: the time or size limit was
   * reached before this file was read. `failed`: it could not be read because of an error. The last
   * two are not in the ZIP: a file is read whole before it is written.
   */
  readonly state: 'complete' | 'cut' | 'skipped' | 'failed';
}

export function everythingReadme(input: {
  readonly workspace: string;
  readonly madeAt: Date;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly files: readonly ReadmeFile[];
}): string {
  const has = (state: ReadmeFile['state']) => input.files.some((file) => file.state === state);
  const complete = input.files.every((file) => file.state === 'complete');
  const line = (file: ReadmeFile): string => {
    if (file.state === 'skipped') return `${file.name}: NOT EXPORTED`;
    if (file.state === 'failed') return `${file.name}: ${failedFileText(0)}`;
    return `${file.name}: ${file.rows} rows${file.state === 'cut' ? ' (cut at 200,000 rows)' : ''}`;
  };
  return [
    'KitStak Pulse export',
    `Workspace: ${input.workspace}`,
    `Made: ${input.madeAt.toISOString()}`,
    input.from || input.to
      ? `Dates: ${input.from ?? 'the start'} to ${input.to ?? 'today'}`
      : 'Dates: everything',
    '',
    ...(complete ? [] : ['THIS EXPORT IS NOT COMPLETE.']),
    ...(has('failed') ? EXPORT_ERROR_LINES : []),
    ...(has('cut')
      ? [
          'One file holds at most 200,000 rows. Pick a shorter date range to get the rest of a file that was cut.',
        ]
      : []),
    ...(has('skipped')
      ? [
          'One download holds at most 3.5 GB and reads for at most 4 minutes. The files marked "NOT EXPORTED"',
          'are missing from this ZIP. Download them one by one on the Export page, or pick a shorter date range.',
        ]
      : []),
    complete ? 'This export is complete.' : 'Every other file is complete.',
    '',
    'Each file has the same columns as its import template, so you can fix a file and import it back.',
    'A kind of data with no rows has no file.',
    ...input.files.map(line),
    input.files.length === 0 ? 'There were no rows to export.' : '',
  ].join('\r\n');
}
