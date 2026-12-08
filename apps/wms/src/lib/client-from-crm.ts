/**
 * "Start from a CRM account" on a new WMS client (fix list F-29): the account's name fills the
 * client's name and official name, so a client already in the CRM is not typed again. The code
 * stays for the person to choose. The account is linked to the new client once it is saved.
 */
export function clientFormFromCrmAccount<F extends { name?: unknown; officialName?: unknown }>(
  defaults: F,
  account: { readonly name: string },
): F {
  const name = account.name.trim();
  if (!name) return defaults;
  return { ...defaults, name, officialName: name };
}
