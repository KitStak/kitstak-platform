/**
 * What the project header draws on each tab, so the same facts are not shown twice
 * (docs/design/UI-NOISE.md). Overview has its own People panel with every member and their role,
 * so the header's member avatars are left out there. Pure, for tests.
 */
export function headerShowsMembers(tab: string | null): boolean {
  return tab !== 'overview';
}
