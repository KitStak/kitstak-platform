/**
 * Which mail provider is in use, and the Resend sender (docs/billing/CONTRACTS.md section 13.2).
 * The transport lives in `@kitstak/mail` so other platform mail (WMS resets, invites) shares it.
 * See `resolveEmailProvider` there for the provider table.
 */
import { sendWithResend as send, type FetchLike, type MailAudience, type SendResult } from '@kitstak/mail';
import type { EmailTemplateId } from '../email-types';
import type { RenderedEmail } from './layout';

export {
  idempotencyKeyFor,
  resolveEmailProvider,
  type EmailProvider,
  type FetchLike,
  type SendResult,
} from '@kitstak/mail';

/**
 * Sign-in, reset, invite and welcome mail is the person's own account mail and always goes. The
 * rest (trial, plan and payment mail) is customer mail, held until EMAIL_CUSTOMER_SENDS is on.
 */
const ACCOUNT_TEMPLATES: ReadonlySet<EmailTemplateId> = new Set([
  'verify_email',
  'reset_password',
  'invitation',
  'welcome',
]);

export function audienceForTemplate(template: EmailTemplateId): MailAudience {
  return ACCOUNT_TEMPLATES.has(template) ? 'account' : 'customer';
}

export async function sendWithResend(
  input: { to: string; email: RenderedEmail; dedupeKey: string; audience?: MailAudience },
  options?: { env?: NodeJS.ProcessEnv; fetch?: FetchLike },
): Promise<SendResult> {
  return send(
    {
      to: input.to,
      subject: input.email.subject,
      html: input.email.html,
      text: input.email.text,
      dedupeKey: input.dedupeKey,
      ...(input.audience ? { audience: input.audience } : {}),
    },
    options,
  );
}
