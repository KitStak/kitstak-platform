/**
 * One progress bar for every app (UX-02, decided by the owner on 2026-12-23): the bar is shared and
 * each app keeps its own color through `.ks-progress` in its globals.css.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProgressBar } from './primitives/feedback';

const APPS = path.join(import.meta.dirname, '../../../apps');
const read = (app: string, file: string) => readFileSync(path.join(APPS, app, 'src', file), 'utf8');

describe('ProgressBar', () => {
  it('names the bar and keeps its value between 0 and 100', () => {
    const over = renderToStaticMarkup(<ProgressBar value={140} label="Import" showValue />);
    expect(over).toContain('role="progressbar"');
    expect(over).toContain('aria-label="Import"');
    expect(over).toContain('aria-valuenow="100"');
    expect(over).toContain('width:100%');
    expect(renderToStaticMarkup(<ProgressBar value={-5} label="Import" />)).toContain('aria-valuenow="0"');
  });

  it('has no value while the end is not known', () => {
    const html = renderToStaticMarkup(<ProgressBar label="Import" showValue />);
    expect(html).not.toContain('aria-valuenow');
    expect(html).not.toContain('%</span>');
  });

  it('draws the app color by default, and the status color for a status', () => {
    const plain = renderToStaticMarkup(<ProgressBar value={40} label="Import" />);
    expect(plain).toContain('ks-progress');
    expect(plain).toContain('bg-[var(--progress-fill,var(--logo-ink))]');
    expect(renderToStaticMarkup(<ProgressBar value={40} label="Import" tone="danger" />)).toContain(
      'bg-danger',
    );
  });
});

describe('the color each app keeps', () => {
  const color = (app: string) =>
    /\.ks-progress \{\s*--progress-fill: ([^;]+);/.exec(read(app, 'styles/globals.css'))?.[1];

  it('is indigo in the CRM, violet in Projects and neutral ink in Pulse, Crew and Ledger', () => {
    expect(color('crm')).toBe('var(--dash-data)');
    expect(color('projects')).toBe('var(--dash-data, var(--chart-4))');
    for (const app of ['pulse', 'crew', 'ledger']) expect(color(app), app).toBeUndefined();
  });

  it('comes from the one shared file in all five apps', () => {
    for (const app of ['crm', 'projects', 'pulse', 'crew', 'ledger']) {
      const source = read(app, 'components/ui/feedback.tsx');
      expect(source, app).toContain("from '@kitstak/ui/primitives/feedback'");
      expect(source, app).not.toContain('function ');
    }
  });
});
