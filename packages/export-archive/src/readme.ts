/**
 * What "Export everything" says when it is not complete, the same in every app: the lines of
 * README.txt for a file that could not be read, and the comment in the last bytes of the ZIP. The
 * rest of each README is the app's own. No Node code here: the browser side reads the comments too.
 */

/**
 * How an export ended. `too_large`: it reached the time or size limit of one download. `incomplete`:
 * a file could not be read.
 */
export type ExportEnding = 'complete' | 'too_large' | 'incomplete';

/** What the end record of an archive that is not complete says. Some unzip tools show it. */
export const INCOMPLETE_COMMENT =
  'This export is not complete. README.txt says which files are missing rows.';
export const TOO_LARGE_COMMENT =
  'This export is too large for one download. README.txt says which files are missing rows.';

/**
 * The ending of an export from the state of its files. The limit wins over an error: making the
 * export again can help with an error, but never with the limit.
 */
export function exportEnding(files: readonly { readonly state?: string }[]): ExportEnding {
  if (files.some((file) => file.state === 'cut' || file.state === 'skipped')) return 'too_large';
  return files.every((file) => (file.state ?? 'complete') === 'complete') ? 'complete' : 'incomplete';
}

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
