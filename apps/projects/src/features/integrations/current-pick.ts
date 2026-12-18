/** A selection identifies a row. Only a current, selectable search result can be linked. */
export function currentPick<T extends { readonly id: string; readonly type?: string }>(
  selection: T | null,
  results: readonly T[],
  disabled: (row: T) => boolean,
): T | undefined {
  return results.find((row) => row.id === selection?.id && row.type === selection.type && !disabled(row));
}
