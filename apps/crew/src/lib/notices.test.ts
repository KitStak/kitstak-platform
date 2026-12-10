import { describe, expect, it } from 'vitest';
import { asSentence, renderNotice, scheduleEmailParts, shortDay } from './notices';

const params = {
  siteName: 'MLT1',
  weekStart: '2026-11-29',
  publishCount: 1,
  shifts: [{ date: '2026-12-01', time: '6:00 AM to 2:30 PM', area: 'Kitting line 1', name: 'First' }],
};

describe('notices are rendered from kind and params (SPEC 3.3)', () => {
  it('shows a day in short words', () => {
    expect(shortDay('2026-12-01')).toBe('Tue Dec 1');
  });

  it('says a week is out, changed, or empty now', () => {
    expect(renderNotice('schedule_published', params)).toEqual({
      title: 'Your schedule for the week of Nov 29, 2026 is out',
      body: 'MLT1. You have 1 shift. First one: Tue Dec 1, 6:00 AM to 2:30 PM.',
    });
    expect(renderNotice('schedule_changed', { ...params, shifts: [] }).body).toBe(
      'MLT1. You have no shifts that week now.',
    );
  });

  it('says what was decided, with the note', () => {
    expect(
      renderNotice('request_approved', {
        kind: 'pickup',
        date: '2026-12-01',
        time: '6:00 AM to 2:30 PM',
        note: 'Thanks',
      }),
    ).toEqual({
      title: 'Your ask to pick up a shift was approved',
      body: 'Tue Dec 1, 6:00 AM to 2:30 PM. Note: Thanks.',
    });
    expect(
      renderNotice('request_declined', { kind: 'swap', date: '2026-12-01', time: 'x', note: null }).title,
    ).toBe('Your ask to swap a shift was declined');
  });

  it('never shows raw data for a kind it does not know', () => {
    expect(renderNotice('mystery', { secret: 'value' }).body).not.toContain('value');
  });

  it('lists each shift in the email', () => {
    const parts = scheduleEmailParts('schedule_published', params);
    expect(parts.rows).toEqual([{ label: 'Tue Dec 1', value: '6:00 AM to 2:30 PM, Kitting line 1' }]);
    expect(scheduleEmailParts('schedule_changed', { ...params, shifts: [] }).rows).toEqual([]);
  });

  it('tells supervisors about a card ending soon and an expired card', () => {
    expect(
      renderNotice('cert_ending', {
        name: 'Maria Lopez',
        typeName: 'Forklift',
        expiresOn: '2026-12-10',
        siteName: 'MLT1',
      }),
    ).toEqual({
      title: "Maria Lopez's Forklift card ends soon",
      body: 'It is good through Dec 10, 2026 at MLT1. Add the new card on their Skills tab once they renew it.',
    });
    expect(
      renderNotice('cert_expired', { name: 'Maria Lopez', typeName: 'Forklift', expiresOn: '2026-12-10' })
        .title,
    ).toBe("Maria Lopez's Forklift card has expired");
  });
});

describe('asSentence', () => {
  it('ends typed words with exactly one period', () => {
    expect(asSentence('a missed meal break to fix.')).toBe('a missed meal break to fix.');
    expect(asSentence('a missed meal break to fix')).toBe('a missed meal break to fix.');
    expect(asSentence('  wrong punch...  ')).toBe('wrong punch.');
    expect(asSentence('really?')).toBe('really?');
    expect(asSentence('   ')).toBe('');
  });

  it('never doubles the period in a reopen notice', () => {
    const body = renderNotice('week_reopened', {
      siteName: 'MLT1',
      weekStart: '2026-11-22',
      name: 'Pat',
      reason: 'a missed meal break to fix.',
    }).body;
    expect(body).toContain('reopened it: a missed meal break to fix. Approve it again');
    expect(body).not.toContain('..');
  });
});
