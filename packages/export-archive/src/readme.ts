/**
 * What README.txt of "Export everything" says when a file could not be read, the same in every
 * app. The rest of each README is the app's own.
 */

/** The paragraph under "THIS EXPORT IS NOT COMPLETE." when at least one file failed. */
export const EXPORT_ERROR_LINES: readonly string[] = [
  'Something went wrong while some files were read. The files listed below with "because of an error"',
  'are missing rows. Make the export again. If it happens again, ask KitStak support for help.',
];

/** What a failed file is listed as. `rows` is what the ZIP holds of it. */
export function failedFileText(rows: number): string {
  return rows === 0
    ? 'NOT EXPORTED because of an error'
    : `NOT COMPLETE because of an error, holds ${rows} ${rows === 1 ? 'row' : 'rows'}`;
}
