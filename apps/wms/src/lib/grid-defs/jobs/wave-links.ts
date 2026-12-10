/** Links from a wave to what it made (PURE, client and server). */

/** `/jobs?f.waveNumber=eq:<wave>`: the jobs a wave created. */
export const jobsOfWaveHref = (waveNo: string): string =>
  `/jobs?f.waveNumber=${encodeURIComponent(`eq:${waveNo}`)}`;

/** The wave's row in the Wave log. */
export const waveLogHref = (waveNo: string): string => `/jobs/wave-log?q=${encodeURIComponent(waveNo)}&qm=eq`;

/**
 * Where a finished wave's toast and notification point (F-97): the jobs it created when there
 * are any (an AI wave creates them seconds after Run returns), else its Wave log row.
 */
export function waveResultLink(wave: {
  readonly waveNo: string;
  readonly status: string;
  readonly jobsCreated: number;
}): { readonly label: 'View jobs' | 'View log'; readonly href: string } {
  return wave.status !== 'Failed' && wave.jobsCreated > 0
    ? { label: 'View jobs', href: jobsOfWaveHref(wave.waveNo) }
    : { label: 'View log', href: waveLogHref(wave.waveNo) };
}
