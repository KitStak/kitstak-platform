/** Words for import states and row actions (pure, server and client). */
export const BATCH_STATUS: Readonly<
  Record<
    string,
    { readonly label: string; readonly tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }
  >
> = {
  uploading: { label: 'Sending', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'warning' },
  mapped: { label: 'Mapped', tone: 'neutral' },
  checked: { label: 'Checked, not in yet', tone: 'info' },
  committed: { label: 'Brought in', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  undone: { label: 'Undone', tone: 'neutral' },
};

export const ROW_ACTION: Readonly<
  Record<
    string,
    { readonly label: string; readonly tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }
  >
> = {
  create: { label: 'New', tone: 'success' },
  update: { label: 'Changes', tone: 'info' },
  unchanged: { label: 'No change', tone: 'neutral' },
  lookalike: { label: 'Looks the same', tone: 'warning' },
  error: { label: 'Error', tone: 'danger' },
};

/** The kind of file an import brought in. */
export const STREAM_LABELS: Readonly<Record<string, string>> = {
  people: 'People',
  certifications: 'Certifications',
  skills: 'Skills',
  time_off_balances: 'Time off balances',
  plan_inputs: 'Plan inputs',
};

/** What the counts on an import page call a new row, per kind of file. */
export const NEW_WORDS: Readonly<
  Record<
    string,
    {
      readonly made: string;
      readonly one: string;
      readonly many: string;
      readonly done: string;
      readonly undo: string;
    }
  >
> = {
  people: {
    made: 'New people',
    one: 'person',
    many: 'people',
    done: 'People brought in',
    undo: 'People this file added are removed. People it changed go back to how they were.',
  },
  certifications: {
    made: 'New cards',
    one: 'card',
    many: 'cards',
    done: 'Cards brought in',
    undo: 'Cards this file added are removed. Cards it changed go back to how they were.',
  },
  plan_inputs: {
    made: 'New work',
    one: 'plan row',
    many: 'plan rows',
    done: 'Plan rows brought in',
    undo: 'Work this file added comes off the plan. Work it changed goes back to how it was.',
  },
  skills: {
    made: 'New skills',
    one: 'skill level',
    many: 'skill levels',
    done: 'Skill levels brought in',
    undo: 'Levels this file set go back to how they were. Skills it added to the list leave again when nobody else has them.',
  },
};
