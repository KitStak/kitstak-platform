/** True once any rule has run: a recent run is listed, or a rule still here counts older ones. */
export function hasRunHistory(rules: readonly { readonly runCount: number }[], recentRuns: number): boolean {
  return recentRuns > 0 || rules.some((rule) => rule.runCount > 0);
}
