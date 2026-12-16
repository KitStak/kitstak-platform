import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { paired } from './paired';

async function main() {
  const { values } = parseArgs({ options: { manifest: { type: 'string' }, output: { type: 'string' } } });
  if (!values.manifest || !values.output) throw new Error('Missing paths');
  const report = await paired(JSON.parse(await readFile(values.manifest, 'utf8')), process.env);
  await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`T-08 paired HTTP: ${report.pairs} pairs, ${report.failed} failed`);
  if (report.failed) process.exitCode = 1;
}
// Never echo request details, URLs, response bodies, or parser errors with manifest contents.
main().catch(() => {
  console.error(
    'Paired run refused or incomplete. Check the manifest, isolated servers, sessions and unused output path.',
  );
  process.exitCode = 2;
});
