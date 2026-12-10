/** Sections at the top of `/collections` that Home's "Needs you" items jump to. */
export const ATTENTION_ANCHORS = {
  writeOffs: 'waiting-approval',
  promises: 'missed-promises',
  disputes: 'open-disputes',
} as const;

export const collectionsSection = (
  anchor: (typeof ATTENTION_ANCHORS)[keyof typeof ATTENTION_ANCHORS],
): string => `/collections#${anchor}`;
