import { useCallback, useState } from 'react';

/**
 * The stored config, with the builder's own edit shown at once. The query cache tells the page about
 * an edit a moment after the event, and until then React puts a text box's old text back, which moves
 * the cursor to the end. The edit is shown only until the cache has it.
 */
export function useInstantConfig(stored: unknown): readonly [unknown, (edited: unknown) => void] {
  const [edit, setEdit] = useState<{ readonly over: unknown; readonly config: unknown } | null>(null);
  const show = useCallback((config: unknown) => setEdit({ over: stored, config }), [stored]);
  return [edit && edit.over === stored ? edit.config : stored, show];
}
