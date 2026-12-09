import { describe, expect, it } from 'vitest';
import { shownBatchStatus, STALE_SEND_MINUTES } from './import-status';

const now = new Date('2026-12-03T15:00:00Z');
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

describe('shownBatchStatus', () => {
  it('keeps a file that is still sending as Sending', () => {
    expect(shownBatchStatus('uploading', minutesAgo(STALE_SEND_MINUTES - 1), now)).toBe('uploading');
  });
  it('calls a file left half sent stopped once no rows came for the stale time', () => {
    expect(shownBatchStatus('uploading', minutesAgo(STALE_SEND_MINUTES), now)).toBe('stopped');
    expect(shownBatchStatus('uploading', minutesAgo(60 * 24), now)).toBe('stopped');
  });
  it('leaves every other state as it is, however old', () => {
    for (const status of ['checked', 'committed', 'undone', 'failed'])
      expect(shownBatchStatus(status, minutesAgo(60 * 24), now)).toBe(status);
  });
});
