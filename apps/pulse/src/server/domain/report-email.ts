/**
 * Scheduled report email (fix list F-21): when a scheduled build is ready, each person on the
 * schedule gets one email with the CSV attached and a link to the build in Pulse, alongside the
 * note in Pulse. Sent through the platform mail transport (`@kitstak/mail`, Resend) as team mail:
 * the recipients are members of the workspace. With no mail key or sender set (local work), the
 * email is skipped and the note in Pulse is all that happens. Never throws.
 */
import 'server-only';
import { renderContent } from '@kitstak/mail/layout';
import {
  MAX_ATTACHMENT_BYTES,
  resendReady,
  sendWithResend,
  type MailMessage,
  type SendResult,
} from '@kitstak/mail';

/** Attach the CSV only while it stays well inside what a mailbox accepts; bigger builds get the link. */
export const MAX_CSV_ATTACHMENT_BYTES = Math.min(MAX_ATTACHMENT_BYTES, 10 * 1024 * 1024);

export interface ReportRunEmailInput {
  readonly runId: string;
  readonly scheduleName: string;
  readonly reportName: string;
  readonly reportSlug: string;
  readonly period: string | null;
  readonly rowCount: number;
  readonly csv: string | null;
  /** Absolute link to the build in Pulse. */
  readonly url: string;
  /** YYYY-MM-DD, for the file name. */
  readonly day: string;
  readonly orgName?: string;
}

export interface ReportEmailRecipient {
  readonly id: string;
  readonly email: string | null;
}

export interface ReportEmailResult {
  readonly sent: number;
  readonly failed: number;
  /** Why nothing was sent, when nothing was tried. */
  readonly skipped: string | null;
}

/** The one message every recipient of a build gets (only `to` and the dedupe key differ). */
export function reportRunMessage(input: ReportRunEmailInput): Omit<MailMessage, 'to' | 'dedupeKey'> {
  const rows = input.rowCount.toLocaleString('en-US');
  const bytes = input.csv ? Buffer.byteLength(input.csv, 'utf8') : 0;
  const attach = input.csv !== null && bytes > 0 && bytes <= MAX_CSV_ATTACHMENT_BYTES;
  const rendered = renderContent({
    subject: `${input.scheduleName}: your report is ready`,
    preheader: `${input.reportName}, ${rows} ${input.rowCount === 1 ? 'row' : 'rows'}.`,
    heading: 'Your report is ready',
    blocks: [
      {
        kind: 'text',
        text: `Pulse built "${input.scheduleName}" on its schedule.${attach ? ' The CSV is attached.' : ''}`,
      },
      {
        kind: 'facts',
        rows: [
          { label: 'Report', value: input.reportName },
          ...(input.period ? [{ label: 'Covers', value: input.period }] : []),
          { label: 'Rows', value: rows },
        ],
      },
      ...(attach
        ? []
        : [
            {
              kind: 'note' as const,
              text: 'The file is too large to attach. Open the build in Pulse to download it.',
            },
          ]),
    ],
    button: { label: 'Open in Pulse', url: input.url },
    footer: `You get this because you are on this report schedule${input.orgName ? ` at ${input.orgName}` : ''}. Sign in to open the build. Builds are kept for 90 days.`,
  });
  return {
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    audience: 'team',
    ...(attach
      ? {
          attachments: [
            {
              filename: `${input.reportSlug}-${input.day}.csv`,
              contentType: 'text/csv',
              content: new TextEncoder().encode(input.csv!),
            },
          ],
        }
      : {}),
  };
}

/** Emails the build to every recipient with an address. One failure never stops the rest. */
export async function emailReportRun(
  input: ReportRunEmailInput,
  recipients: readonly ReportEmailRecipient[],
  options: { readonly ready?: boolean; readonly send?: (message: MailMessage) => Promise<SendResult> } = {},
): Promise<ReportEmailResult> {
  const targets = recipients.filter((person, index, all) => {
    const email = person.email?.trim().toLowerCase();
    return Boolean(email) && all.findIndex((other) => other.email?.trim().toLowerCase() === email) === index;
  });
  if (targets.length === 0)
    return { sent: 0, failed: 0, skipped: 'No one on the schedule has an email address.' };
  if (!(options.ready ?? resendReady()))
    return { sent: 0, failed: 0, skipped: 'Email is not set up (RESEND_API_KEY, EMAIL_FROM).' };
  const send = options.send ?? ((message: MailMessage) => sendWithResend(message));
  const message = reportRunMessage(input);
  let sent = 0;
  let failed = 0;
  for (const person of targets) {
    try {
      const result = await send({
        ...message,
        to: person.email!.trim(),
        dedupeKey: `pulse-report-run:${input.runId}:${person.id}`,
      });
      if (result.ok) sent += 1;
      else {
        failed += 1;
        console.warn('[pulse] report email not sent', { run: input.runId, error: result.error });
        if (result.kind === 'config') break;
      }
    } catch (error) {
      failed += 1;
      console.warn('[pulse] report email failed', { run: input.runId, error });
    }
  }
  return { sent, failed, skipped: null };
}
