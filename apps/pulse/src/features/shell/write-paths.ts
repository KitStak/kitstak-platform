/**
 * Pulse screens that are a form from the first pixel: the new job wizard, the day grid and the
 * bulk grid where work is logged, the new import, and the first run steps ("Save the rate").
 */
export const PULSE_WRITE_PATHS: readonly (string | RegExp)[] = [
  /^\/jobs\/new$/,
  /^\/log$/,
  /^\/log\/bulk$/,
  /^\/import\/new$/,
  /^\/welcome$/,
];
