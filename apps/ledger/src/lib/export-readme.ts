/**
 * README.txt of "Download everything" (SPEC 7.1, F-138): which files the ZIP holds and whether the
 * download is complete. The archive is streamed file by file and stops reading at a time and a
 * size limit, so the last entry says how the reading went.
 */
const CRLF = String.fromCharCode(13, 10);

export interface ReadmeFile {
  readonly name: string;
  /** `skipped`: the time or size limit was reached before this file was read. */
  readonly state: 'complete' | 'skipped';
}

export function everythingReadme(input: {
  readonly orgName: string;
  readonly madeAt: Date;
  readonly files: readonly ReadmeFile[];
}): string {
  const width = Math.max(...input.files.map((file) => file.name.length), 0);
  const unfinished = input.files.some((file) => file.state !== 'complete');
  const lines = [
    'KitStak Ledger: export of everything',
    `Workspace: ${input.orgName}`,
    `Made: ${input.madeAt.toISOString()} (UTC)`,
    '',
    ...(unfinished
      ? [
          'THIS EXPORT IS NOT COMPLETE.',
          'One download holds at most 3.5 GB and reads for at most 4 minutes. These books are larger',
          'than that, so the files listed below as "NOT EXPORTED" are missing from this ZIP.',
          'Every other file is complete. Download the missing files one by one on the Export data page,',
          'or ask KitStak support for a full export.',
        ]
      : ['This export is complete: every file holds all of its rows.']),
    '',
    'Files',
    ...input.files.map(
      (file) => `  ${file.name.padEnd(width)}  ${file.state === 'complete' ? 'complete' : 'NOT EXPORTED'}`,
    ),
    '',
    'How to read the files',
    '  Each file is CSV in UTF-8 with a byte order mark, so it opens in Excel.',
    '  The ZIP holds the lists and books your Ledger role shows. A file your role does not show is not listed.',
    '  A text that starts with =, +, - or @ has an apostrophe in front, so a spreadsheet does not run it.',
  ];
  return `${lines.join(CRLF)}${CRLF}`;
}
