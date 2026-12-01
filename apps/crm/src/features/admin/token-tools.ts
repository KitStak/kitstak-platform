/** Which controls the API tokens card draws in its header. Pure; unit tested. */
export interface TokenTools {
  /** "My tokens / Everyone": the only way for an admin to list and revoke other people's tokens. */
  readonly showOwnerToggle: boolean;
  /** Left out while the empty state offers the same button. */
  readonly showNewToken: boolean;
}

export function tokenTools(input: {
  readonly allowOrgScope: boolean;
  readonly isAdmin: boolean;
  readonly isLoaded: boolean;
  /** Tokens in the current scope, active or not. */
  readonly count: number;
}): TokenTools {
  return {
    // Never depends on how many tokens the admin has: their own list may be empty.
    showOwnerToggle: input.allowOrgScope && input.isAdmin,
    showNewToken: !input.isLoaded || input.count > 0,
  };
}
