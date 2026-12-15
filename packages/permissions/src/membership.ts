/** A disabled marker anywhere invalidates the complete Better Auth role list. */
export function hasDeactivatedRole(raw: string): boolean {
  return /(?:^|,)\s*deactivated:/i.test(raw);
}
