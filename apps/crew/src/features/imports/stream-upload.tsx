'use client';
/**
 * Upload for the Certifications and Skills streams (docs/crew/SPEC.md section 7): the same flow as the
 * People upload. The browser reads the file and maps its headers; the server checks every row. Templates
 * come from the same column list the server reads.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download, FileUp, ListChecks } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import {
  Badge,
  Button,
  Checkbox,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@/components/ui';
import { checkImportAction, createImportBatchAction } from '@/server/actions/imports';
import { CSV_LIMITS, parseCsv, type ParsedCsv } from '@/lib/csv/parse';
import { mapHeaders } from '@/lib/csv/headers';
import { toCsv } from '@/lib/csv/write';
import { STREAM_COLUMNS, type SkillStream, type StreamColumn } from '@/lib/csv/skill-files';
import { PLAN_INPUT_COLUMNS } from '@/lib/csv/plan-inputs';

type UploadStream = SkillStream | 'plan_inputs';
const COLUMNS: Readonly<Record<UploadStream, readonly StreamColumn[]>> = {
  ...STREAM_COLUMNS,
  plan_inputs: PLAN_INPUT_COLUMNS,
};
import { routes } from '@/lib/routes';
import { NONE } from '@/features/people/bits';

const CHUNK = 500;

const WORDS: Readonly<
  Record<UploadStream, { readonly title: string; readonly intro: string; readonly file: string }>
> = {
  certifications: {
    title: 'Certifications',
    intro:
      'One row per card. Rows match by employee number, certification code and earned date, so the same file can come in again with nothing doubled. Leave the end date empty and Crew works it out from the months the certification is good for.',
    file: 'certifications',
  },
  skills: {
    title: 'Skills',
    intro:
      'One row per person and skill, with a level from 0 (In training) to 3 (Can train others). Rows match by employee number, skill kind and skill name. A file changes levels; it never takes a skill off a person.',
    file: 'skills',
  },
  plan_inputs: {
    title: 'Plan inputs',
    intro:
      'One row per piece of work and day: kits to build, cartons to receive, lines to pick. Rows match by entry id, else by day, site and work name, so a changed file updates the plan instead of doubling it. Leave the pace empty to use the target pace on file.',
    file: 'plan_inputs',
  },
};

function download(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function sha256Hex(text: string): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

export function StreamUpload({ stream }: { readonly stream: UploadStream }) {
  const router = useRouter();
  const columns = COLUMNS[stream];
  const words = WORDS[stream];
  const [file, setFile] = useState<{ name: string; size: number; text: string; parsed: ParsedCsv } | null>(
    null,
  );
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [makeSkills, setMakeSkills] = useState(true);
  const [skipBad, setSkipBad] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const read = async (picked: File | undefined) => {
    if (!picked) return;
    if (picked.size > CSV_LIMITS.maxBytes) {
      toast.error('That file is too big', 'Files can be up to 10 MB.');
      return;
    }
    const text = await picked.text();
    const parsed = parseCsv(text);
    const blocking = parsed.problems.find((problem) => problem.level === 'error');
    if (blocking) {
      toast.error('Crew could not read that file', blocking.message);
      return;
    }
    setFile({ name: picked.name, size: picked.size, text, parsed });
    setMapping(mapHeaders(parsed.headers, columns).columns);
  };

  const used = new Set(mapping.filter(Boolean));
  const missing = columns.filter((column) => column.required && !used.has(column.key));

  const start = async () => {
    if (!file) return;
    setBusy('Making the import');
    try {
      const made = await createImportBatchAction({
        stream,
        fileName: file.name,
        fileSize: file.size,
        fileHash: await sha256Hex(file.text),
        delimiter: file.parsed.delimiter,
        headers: file.parsed.headers,
        columns: mapping,
        options: { makeSkills, mode: skipBad ? 'skip' : 'all' },
      });
      if (!made.ok) {
        toast.error('Could not start the import', made.error.message);
        return;
      }
      const rows = file.parsed.rows.map((cells, index) => ({
        rowNumber: file.parsed.rowNumbers[index] ?? index + 2,
        cells,
      }));
      for (let at = 0; at < rows.length; at += CHUNK) {
        setBusy(`Sending rows ${at + 1} to ${Math.min(at + CHUNK, rows.length)} of ${rows.length}`);
        const response = await fetch(`/api/v1/import/${made.data.id}/rows`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rows: rows.slice(at, at + CHUNK) }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
          toast.error('Could not send the rows', body?.error?.message ?? 'Try again.');
          return;
        }
      }
      setBusy('Checking every row');
      const checked = await checkImportAction({ batchId: made.data.id });
      if (!checked.ok) {
        toast.error('Could not check the file', checked.error.message);
        return;
      }
      router.push(routes.importBatch(made.data.id));
    } finally {
      setBusy(null);
    }
  };

  const columnOptions = [
    { value: NONE, label: 'Leave out' },
    ...columns.map((column) => ({
      value: column.key,
      label: `${column.label}${column.required ? ' (needed)' : ''}`,
    })),
  ];

  return (
    <Panel
      title={words.title}
      action={
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={<Download aria-hidden />}
            onClick={() =>
              download(
                `crew-${words.file}-template.csv`,
                toCsv(
                  columns.map((c) => c.key),
                  [columns.map((c) => c.examples[0]), columns.map((c) => c.examples[1])],
                ),
              )
            }
            data-testid={`${stream}-template`}
          >
            Template
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={<ListChecks aria-hidden />}
            onClick={() =>
              download(
                `crew-${words.file}-how-to-fill.csv`,
                toCsv(
                  ['column', 'needed', 'what to put in it', 'example'],
                  columns.map((c) => [
                    c.key,
                    c.required ? 'yes' : 'no',
                    c.help,
                    c.examples[0] || c.examples[1],
                  ]),
                ),
              )
            }
          >
            How to fill it in
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-testid={`import-${stream}`}>
        <p className="text-sm text-fg-secondary">{words.intro}</p>
        <label className="flex w-fit cursor-pointer items-center gap-2 rounded-md border border-dashed border-border-strong bg-sunken px-4 py-3 text-sm font-medium text-fg hover:bg-hover focus-within:ring-2 focus-within:ring-primary">
          <FileUp aria-hidden className="size-4" />
          {file ? `${file.name}: ${file.parsed.rows.length} rows` : 'Choose a CSV file'}
          <input
            type="file"
            accept=".csv,text/csv,.txt,text/plain"
            className="sr-only"
            onChange={(event) => void read(event.target.files?.[0])}
            data-testid={`import-file-${stream}`}
          />
        </label>
        {file ? (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Header in your file</TableHeaderCell>
                    <TableHeaderCell>First value</TableHeaderCell>
                    <TableHeaderCell>Goes into</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {file.parsed.headers.map((header, index) => (
                    <TableRow key={`${header}-${index}`}>
                      <TableCell className="font-medium">{header}</TableCell>
                      <TableCell className="text-fg-secondary">
                        {file.parsed.rows[0]?.[index] ?? ''}
                      </TableCell>
                      <TableCell className="w-64">
                        <Select
                          aria-label={`Column for ${header}`}
                          value={mapping[index] ?? NONE}
                          onValueChange={(value) =>
                            setMapping((current) =>
                              current.map((entry, at) =>
                                at === index
                                  ? value === NONE
                                    ? null
                                    : value
                                  : entry === value
                                    ? null
                                    : entry,
                              ),
                            )
                          }
                          options={columnOptions}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {missing.length > 0 ? (
              <Badge tone="danger">
                Pick a header for: {missing.map((column) => column.label).join(', ')}
              </Badge>
            ) : null}
            <div className="flex flex-col gap-2">
              {stream === 'skills' ? (
                <Checkbox
                  label="Add new skills"
                  description="A skill name Crew does not know yet is added to the skills list."
                  checked={makeSkills}
                  onCheckedChange={(on) => setMakeSkills(on === true)}
                />
              ) : null}
              <Checkbox
                label="Skip bad rows"
                description="Bring in the good rows and leave the rows with errors out. Off means all or nothing."
                checked={skipBad}
                onCheckedChange={(on) => setSkipBad(on === true)}
              />
            </div>
            <div className="flex items-center gap-3">
              <Button
                disabled={missing.length > 0 || busy !== null}
                loading={busy !== null}
                onClick={() => void start()}
                data-testid={`import-check-${stream}`}
              >
                Check the file
              </Button>
              {busy ? <span className="text-sm text-fg-secondary">{busy}</span> : null}
            </div>
          </>
        ) : null}
      </div>
    </Panel>
  );
}
