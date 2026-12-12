import { describe, expect, it } from 'vitest';
import { shareByMinutes, splitCrewDay } from './crew-job-hours';

describe('shareByMinutes (largest remainder)', () => {
  it('adds up to the total exactly and gives the leftover hundredths to the largest fractions', () => {
    const parts = [
      { key: 'a', minutes: 300 },
      { key: 'b', minutes: 200 },
      { key: null, minutes: 100 },
    ];
    expect(shareByMinutes(800, parts)).toEqual([400, 267, 133]);
    expect(shareByMinutes(25, parts)).toEqual([13, 8, 4]);
    expect(shareByMinutes(1, parts)).toEqual([1, 0, 0]);
  });

  it('breaks ties by more minutes, then job id, with "not on a job" last', () => {
    expect(
      shareByMinutes(1, [
        { key: 'b', minutes: 100 },
        { key: 'a', minutes: 100 },
        { key: null, minutes: 100 },
      ]),
    ).toEqual([0, 1, 0]);
    expect(
      shareByMinutes(2, [
        { key: 'a', minutes: 100 },
        { key: null, minutes: 100 },
        { key: 'b', minutes: 100 },
      ]),
    ).toEqual([1, 0, 1]);
  });

  it('gives nothing when there is nothing to share', () => {
    expect(shareByMinutes(0, [{ key: 'a', minutes: 60 }])).toEqual([0]);
    expect(shareByMinutes(500, [{ key: 'a', minutes: 0 }])).toEqual([0]);
  });
});

describe('splitCrewDay', () => {
  it('shares each bucket by minutes; the rest of the day stays off every job', () => {
    const shares = splitCrewDay({
      regular100: 800,
      overtime100: 150,
      doubleTime100: 25,
      segmentMinutes: 600,
      jobMinutes: [
        { jobId: 'b', minutes: 200 },
        { jobId: 'a', minutes: 300 },
      ],
    });
    expect(shares).toEqual([
      { jobId: 'a', hours100: 488, overtime100: 88 },
      { jobId: 'b', hours100: 325, overtime100: 58 },
    ]);
    // 162 hundredths are not on a job: the job parts never take them.
    expect(shares.reduce((sum, share) => sum + share.hours100, 0)).toBe(975 - 162);
  });

  it('a whole day on jobs adds up to the approved hours exactly', () => {
    for (const [a, b, c] of [
      [1, 1, 1],
      [7, 11, 13],
      [59, 1, 420],
    ] as const) {
      const shares = splitCrewDay({
        regular100: 833,
        overtime100: 17,
        doubleTime100: 1,
        segmentMinutes: a + b + c,
        jobMinutes: [
          { jobId: 'a', minutes: a },
          { jobId: 'b', minutes: b },
          { jobId: 'c', minutes: c },
        ],
      });
      expect(shares.reduce((sum, share) => sum + share.hours100, 0)).toBe(851);
      expect(shares.reduce((sum, share) => sum + share.overtime100, 0)).toBe(18);
    }
  });

  it('no job minutes means no job lines', () => {
    expect(
      splitCrewDay({
        regular100: 800,
        overtime100: 0,
        doubleTime100: 0,
        segmentMinutes: 480,
        jobMinutes: [],
      }),
    ).toEqual([]);
  });

  it('job minutes above the day total never push a job above the approved hours', () => {
    expect(
      splitCrewDay({
        regular100: 400,
        overtime100: 0,
        doubleTime100: 0,
        segmentMinutes: 100,
        jobMinutes: [{ jobId: 'a', minutes: 240 }],
      }),
    ).toEqual([{ jobId: 'a', hours100: 400, overtime100: 0 }]);
  });
});
