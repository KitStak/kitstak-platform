/** How many updates the history lists before "Show all". */
export const UPDATES_SHOWN = 3;

/**
 * The project's status note when the listed updates do not already say it (a note set outside an update).
 * With no updates at all the history itself shows the note, so there is nothing to add.
 */
export function noteToShow(
  note: string | null,
  updates: readonly { readonly note: string | null }[] | undefined,
): string | null {
  if (!note || !updates || updates.length === 0) return null;
  return updates.slice(0, UPDATES_SHOWN).some((update) => update.note?.startsWith(note)) ? null : note;
}
