/**
 * WMS screens that are a form from the first pixel: every "new" screen (orders, returns, receipts,
 * products, workflows, billing forms, printouts) and the file import screens.
 */
export const WMS_WRITE_PATHS: readonly (string | RegExp)[] = [
  /\/new$/,
  /^\/imports\/[^/]+$/,
  /^\/receiving\/import$/,
];
