import type { MailMessage, SendResult } from '@kitstak/mail';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILE_PREFS, type ProfilePrefs } from './admin-contracts';

const fakeDb = vi.hoisted(() => ({ execute: vi.fn(), transaction: vi.fn() }));
vi.mock('@/server/db', () => ({ db: fakeDb }));
vi.mock('./admin-org', () => ({ readOrgMetadata: async () => ({ profiles: {} }) }));
vi.mock('@/server/env', () => ({ appUrl: () => 'https://crm.kitstak.app' }));
const crmAccess = vi.hoisted(() =>
  vi.fn<(orgId: string) => Promise<'full' | 'read_only' | 'locked'>>(async () => 'full'),
);
vi.mock('@/server/entitlements', () => ({ orgCrmAccess: crmAccess }));
const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@/server/logger', () => ({ logger: log }));

const { automationEmailOf, deliverNotificationEmails, emailsKind, lineFor, renderAutomationEmail, sortRows } =
  await import('./notification-emails');

const row = (over: Partial<Parameters<typeof lineFor>[0]> = {}): Parameters<typeof lineFor>[0] => ({
  id: crypto.randomUUID(),
  kind: 'assigned',
  board_id: '11111111-1111-4111-8111-111111111111',
  board_name: 'Sales',
  item_id: '22222222-2222-4222-8222-222222222222',
  item_name: 'Frida trend pod trays',
  update_id: null,
  actor_id: '33333333-3333-4333-8333-333333333333',
  actor_name: 'Mike Lunsford',
  payload: { columnTitle: 'Owner' },
  read: false,
  created_at: new Date('2026-11-27T15:00:00Z'),
  ...over,
});
const person = { email: 'bryan@team-01.com', member: true, active: true };
const prefs = (over: Partial<ProfilePrefs> = {}): ProfilePrefs => ({ ...DEFAULT_PROFILE_PREFS, ...over });

describe('emailsKind', () => {
  it('emails mentions, assignments and item updates by default', () => {
    const base = prefs();
    expect(emailsKind(base, 'mention')).toBe(true);
    expect(emailsKind(base, 'assigned')).toBe(true);
    expect(emailsKind(base, 'update_reply')).toBe(true);
    expect(emailsKind(base, 'update_on_subscribed')).toBe(true);
    expect(emailsKind(base, 'status_change')).toBe(false);
    expect(emailsKind(base, 'reaction')).toBe(false);
  });

  it('follows the Email switch in Profile, Notifications', () => {
    const custom = prefs({
      notifications: { assigned: { inApp: true, email: false }, status_change: { inApp: true, email: true } },
    });
    expect(emailsKind(custom, 'assigned')).toBe(false);
    expect(emailsKind(custom, 'status_change')).toBe(true);
  });
});

describe('sortRows', () => {
  it('sets aside read rows and switched off events', () => {
    const result = sortRows([row(), row({ read: true }), row({ kind: 'reaction' })], person, prefs());
    expect(result.send).toHaveLength(1);
    expect(result.settle).toHaveLength(2);
  });

  it('sets everything aside when email is off or the person never signed in', () => {
    expect(sortRows([row()], person, prefs({ emailDigest: 'off' })).send).toHaveLength(0);
    expect(sortRows([row()], { ...person, active: false }, prefs()).send).toHaveLength(0);
  });

  it('sends Send email automation rows on their own, even when read or the event email is off', () => {
    const email = row({
      kind: 'automation',
      payload: { message: 'Won', email: { subject: 'Won', body: 'Hi' } },
    });
    const read = row({
      kind: 'automation',
      read: true,
      payload: { email: { subject: 'A', body: 'B' } },
    });
    const plain = row({ kind: 'automation', payload: { message: 'Won' } });
    const result = sortRows([email, read, plain], person, prefs());
    expect(result.direct.map((entry) => entry.id)).toEqual([email.id, read.id]);
    expect(result.send).toHaveLength(0);
    expect(result.settle.map((entry) => entry.id)).toEqual([plain.id]);
  });

  it('never sends a Send email row to someone who turned email off or left', () => {
    const email = row({ kind: 'automation', payload: { email: { subject: 'Won', body: 'Hi' } } });
    expect(sortRows([email], person, prefs({ emailDigest: 'off' })).direct).toHaveLength(0);
    expect(sortRows([email], { ...person, member: false }, prefs()).direct).toHaveLength(0);
  });
});

describe('automation emails', () => {
  it('reads the email only from automation rows with a subject and body', () => {
    expect(
      automationEmailOf(row({ kind: 'automation', payload: { email: { subject: 'S', body: 'B' } } })),
    ).toEqual({
      subject: 'S',
      body: 'B',
    });
    expect(
      automationEmailOf(row({ kind: 'assigned', payload: { email: { subject: 'S', body: 'B' } } })),
    ).toBeNull();
    expect(automationEmailOf(row({ kind: 'automation', payload: { email: { subject: 'S' } } }))).toBeNull();
  });

  it('renders the subject, the message paragraphs and a link to the item', () => {
    const email = renderAutomationEmail({
      email: {
        subject: 'Frida trend pod trays was won',
        body: 'Send the contract.\n\nThen book the kickoff.',
      },
      orgName: 'Team 1',
      boardName: 'Sales',
      itemName: 'Frida trend pod trays',
      url: 'https://crm.kitstak.app/team-1/boards/b?item=i',
    });
    expect(email.subject).toBe('Frida trend pod trays was won');
    expect(email.text).toContain('Send the contract.');
    expect(email.text).toContain('Then book the kickoff.');
    expect(email.text).toContain('https://crm.kitstak.app/team-1/boards/b?item=i');
    expect(email.html).toContain('href="https://crm.kitstak.app/team-1/boards/b?item=i"');
    expect(email.html).toContain('Open Frida trend pod trays');
    expect(email.text).toContain(
      'An automation on the Sales board in Team 1 KitStak CRM sent you this email.',
    );
  });
});

describe('lineFor', () => {
  it('uses the inbox sentence and a deep link to the item', () => {
    const line = lineFor(row(), 'https://crm.kitstak.app', 'team-1');
    expect(line.title).toBe('Mike Lunsford assigned you to Frida trend pod trays as Owner');
    expect(line.url).toBe(
      'https://crm.kitstak.app/team-1/boards/11111111-1111-4111-8111-111111111111?item=22222222-2222-4222-8222-222222222222',
    );
  });

  it('carries the update preview for replies', () => {
    const line = lineFor(
      row({ kind: 'update_reply', payload: { preview: 'Trays land Monday' } }),
      'https://crm.kitstak.app',
      'team-1',
    );
    expect(line.detail).toBe('Trays land Monday');
  });
});

describe('deliverNotificationEmails', () => {
  beforeEach(() => {
    fakeDb.execute.mockReset();
    fakeDb.transaction.mockReset();
    crmAccess.mockReset();
    crmAccess.mockResolvedValue('full');
    for (const write of Object.values(log)) write.mockReset();
  });

  it('does nothing when mail is not set up', async () => {
    const result = await deliverNotificationEmails({ ready: false });
    expect(result.stopped).toMatch(/not set up/);
  });

  it('emails nothing for an org without the CRM, and marks its rows handled so they stop coming back', async () => {
    crmAccess.mockResolvedValueOnce('locked');
    fakeDb.execute
      .mockResolvedValueOnce({ rows: [{ org_id: 'org-locked', user_id: 'user-1' }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 3 });
    const send = vi.fn<(message: MailMessage) => Promise<SendResult>>();
    const result = await deliverNotificationEmails({ ready: true, send, sleep: async () => {} });
    expect(crmAccess).toHaveBeenCalledWith('org-locked');
    expect(send).not.toHaveBeenCalled();
    expect(fakeDb.transaction).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sent: 0, failed: 0, handled: 3 });
  });

  it('emails nothing while the CRM is view only, sets the rows aside and logs it (LC-2)', async () => {
    crmAccess.mockResolvedValueOnce('read_only');
    fakeDb.execute
      .mockResolvedValueOnce({ rows: [{ org_id: 'org-view', user_id: 'user-1' }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 });
    const send = vi.fn<(message: MailMessage) => Promise<SendResult>>();
    const result = await deliverNotificationEmails({ ready: true, send, sleep: async () => {} });
    expect(send).not.toHaveBeenCalled();
    expect(fakeDb.transaction).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sent: 0, failed: 0, handled: 2 });
    expect(log.info).toHaveBeenCalledWith('notifications.email_held', {
      orgId: 'org-view',
      access: 'read_only',
    });
  });

  it('skips an org whose access read fails, leaves its rows waiting, and goes on to the next org', async () => {
    crmAccess.mockImplementation(async (orgId: string) => {
      if (orgId === 'org-broken') throw new Error('billing read failed');
      return 'locked';
    });
    fakeDb.execute
      .mockResolvedValueOnce({
        rows: [
          { org_id: 'org-broken', user_id: 'user-1' },
          { org_id: 'org-broken', user_id: 'user-2' },
          { org_id: 'org-locked', user_id: 'user-3' },
        ],
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 });
    const send = vi.fn<(message: MailMessage) => Promise<SendResult>>();
    const result = await deliverNotificationEmails({ ready: true, send, sleep: async () => {} });
    expect(crmAccess).toHaveBeenCalledTimes(2);
    expect(fakeDb.execute).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sent: 0, failed: 0, handled: 2 });
    expect(log.error).toHaveBeenCalledWith(
      'notifications.email_access_read_failed',
      expect.objectContaining({ orgId: 'org-broken' }),
    );
  });

  it('sends a Send email automation at once with its own subject, even before the digest is due', async () => {
    const email = row({
      kind: 'automation',
      payload: { message: 'Contract time', email: { subject: 'Contract time', body: 'Send the contract.' } },
    });
    const updates: string[] = [];
    const tx = {
      execute: vi
        .fn()
        .mockResolvedValueOnce({ rows: [email] })
        .mockResolvedValueOnce({
          rows: [
            {
              ...person,
              name: 'Bryan',
              timezone: 'UTC',
              org_name: 'Team 1',
              org_slug: 'team-1',
              last_sent: new Date('2026-11-27T14:59:00Z'),
            },
          ],
        })
        // What the person already read in the inbox: nothing.
        .mockResolvedValueOnce({ rows: [] })
        .mockImplementation(async () => {
          updates.push('handled');
          return { rows: [] };
        }),
    };
    fakeDb.execute.mockResolvedValueOnce({
      rows: [{ org_id: crypto.randomUUID(), user_id: crypto.randomUUID() }],
    });
    fakeDb.transaction.mockImplementation(async (run: (executor: typeof tx) => unknown) => run(tx));
    const send = vi.fn<(message: MailMessage) => Promise<SendResult>>(async () => ({
      ok: true,
      messageId: 'msg-1',
    }));
    const result = await deliverNotificationEmails({
      ready: true,
      now: new Date('2026-11-27T15:00:00Z'),
      send,
      sleep: async () => {},
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'bryan@team-01.com',
        subject: 'Contract time',
        dedupeKey: `crm-automation-email:${email.id}`,
      }),
    );
    expect(updates).toEqual(['handled']);
    expect(result).toMatchObject({ sent: 1, handled: 1, failed: 0 });
  });
});
