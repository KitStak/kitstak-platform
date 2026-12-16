// PERMISSION_REGISTRY §4.9. Only exact changes on exercised inputs belong here.
// F-112 already covered token managers before this snapshot. D8's five keys
// were already in the built-in Supervisor snapshot, never in a custom copy.
export const ACCEPTED_DIFFS = [
  { decision: 'D2', input: 'member,admin', permission: 'portal.setup.manage', before: false, after: true },
  { decision: 'D2', input: 'warehouse,admin', permission: 'portal.setup.manage', before: false, after: true },
  // Owner-approved response changes, PERMISSION_REGISTRY §4.9. These never relax the Core snapshot.
  { decision: 'T08-01', input: 'pulse.people.none', before: 200, after: 403 },
  {
    decision: 'T08-02',
    input: 'pulse.import-history.supervisor',
    before: 'all summaries',
    after: 'authorized summaries',
  },
  { decision: 'T08-03', input: 'wms.list-picker-customers.client', before: 200, after: 403 },
  {
    decision: 'T08-04',
    input: 'projects.permitted-records',
    before: 'workspace results',
    after: 'permitted records',
  },
] as const;
