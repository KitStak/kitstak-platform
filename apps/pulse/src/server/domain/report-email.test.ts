/**
 * Fix list F-21 (Pulse Reports > Scheduled): a scheduled build reaches an inbox. Each person on
 * the schedule gets one email with the CSV attached and a link to the build, as team mail.
 */
import { describe, expect, it, vi } from 'vitest';
import type { MailMessage, SendResult } from '@kitstak/mail';
import {
  emailReportRun,
  MAX_CSV_ATTACHMENT_BYTES,
  reportRunMessage,
  type ReportRunEmailInput,
} from './report-email';

const input: ReportRunEmailInput = {
  runId: 'run-1',
  scheduleName: 'Job profit, weekly',
  reportName: 'Profit by job',
  reportSlug: 'job-profit',
  period: 'Nov 30 to Dec 6, 2026',
  rowCount: 2,
  csv: 'Job,Profit\r\nJ-1,10\r\nJ-2,20\r\n',
  url: 'https://pulse.test/reports?tab=scheduled&run=run-1',
  day: '2026-12-07',
  orgName: 'Glow Co',
};

describe('F-21: Pulse scheduled report email', () => {
  it('attaches the CSV, links the build and goes as team mail', () => {
    const message = reportRunMessage(input);
    expect(message.audience).toBe('team');
    expect(message.subject).toBe('Job profit, weekly: your report is ready');
    expect(message.text).toContain('https://pulse.test/reports?tab=scheduled&run=run-1');
    expect(message.text).toContain('Nov 30 to Dec 6, 2026');
    expect(message.attachments).toHaveLength(1);
    const file = message.attachments![0]!;
    expect(file.filename).toBe('job-profit-2026-12-07.csv');
    expect(new TextDecoder().decode(file.content)).toBe(input.csv);
  });

  it('links instead of attaching a build that is too large', () => {
    const message = reportRunMessage({ ...input, csv: 'x'.repeat(MAX_CSV_ATTACHMENT_BYTES + 1) });
    expect(message.attachments).toBeUndefined();
    expect(message.text).toContain('too large to attach');
  });

  it('sends one email per address with a stable dedupe key, and keeps going after a failure', async () => {
    const sent: MailMessage[] = [];
    const send = vi.fn(async (message: MailMessage): Promise<SendResult> => {
      sent.push(message);
      return message.to === 'bad@x.io'
        ? { ok: false, kind: 'fatal', error: 'Rejected' }
        : { ok: true, messageId: 'm' };
    });
    const result = await emailReportRun(
      input,
      [
        { id: 'u1', email: 'owner@x.io' },
        { id: 'u2', email: 'bad@x.io' },
        { id: 'u3', email: 'OWNER@x.io' },
        { id: 'u4', email: null },
        { id: 'u5', email: 'viewer@x.io' },
      ],
      { ready: true, send },
    );
    expect(result).toEqual({ sent: 2, failed: 1, skipped: null });
    expect(sent.map((m) => m.to)).toEqual(['owner@x.io', 'bad@x.io', 'viewer@x.io']);
    expect(sent[0]!.dedupeKey).toBe('pulse-report-run:run-1:u1');
  });

  it('sends nothing when email is not set up', async () => {
    const send = vi.fn();
    const result = await emailReportRun(input, [{ id: 'u1', email: 'owner@x.io' }], { ready: false, send });
    expect(result.sent).toBe(0);
    expect(result.skipped).toMatch(/not set up/);
    expect(send).not.toHaveBeenCalled();
  });
});
