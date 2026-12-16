// PERMISSION_REGISTRY §4.9. Only exact changes on exercised inputs belong here.
// F-112 already covered token managers before this snapshot. D8's five keys
// were already in the built-in Supervisor snapshot, never in a custom copy.
export const ACCEPTED_DIFFS = [
  { decision: 'D2', input: 'member,admin', permission: 'portal.setup.manage', before: false, after: true },
  { decision: 'D2', input: 'warehouse,admin', permission: 'portal.setup.manage', before: false, after: true },
] as const;
