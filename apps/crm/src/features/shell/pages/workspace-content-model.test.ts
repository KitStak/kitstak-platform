import { describe, expect, it } from 'vitest';
import { SHORT_LIST, contentColumns, contentTools, type ContentRow } from './workspace-content-model';

function row(type: ContentRow['type'], id: string, folderName: string | null = null): ContentRow {
  return { type, id, name: id, folderName, updatedAt: null } as ContentRow;
}

describe('workspace content tools', () => {
  it('draws no tools over a short list', () => {
    const rows = [row('board', 'a'), row('folder', 'b')];
    expect(contentTools(rows, false).visible).toBe(false);
  });

  it('keeps the tools while a filter is on, and on a long list', () => {
    const long = Array.from({ length: SHORT_LIST + 1 }, (_, index) => row('board', String(index)));
    expect(contentTools([row('board', 'a')], true).visible).toBe(true);
    expect(contentTools(long, false).visible).toBe(true);
  });

  it('offers only the types that are in the list', () => {
    expect(contentTools([row('folder', 'a'), row('board', 'b')], false).types).toEqual(['board', 'folder']);
  });

  it('draws the folder column only when something is in a folder', () => {
    expect(contentColumns([row('board', 'a')]).hasFolderColumn).toBe(false);
    expect(contentColumns([row('board', 'a', 'Sales')]).hasFolderColumn).toBe(true);
  });
});
