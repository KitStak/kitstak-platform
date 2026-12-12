/**
 * The choices of a Connected apps link picker (Crew site to Pulse site or WMS warehouse, person to
 * WMS user). "Not linked" comes first. While the app is view only (CR-4, F-127) its links show but
 * no new one can be picked: every choice but "Not linked" is disabled, so a person can still clear
 * a link, which only changes Crew's own row. Pure module.
 */
export const NOT_LINKED = '__none';

export interface LinkChoice {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export function linkChoices(
  options: readonly { readonly value: string; readonly label: string }[],
  readOnly: boolean,
): LinkChoice[] {
  const none: LinkChoice = { value: NOT_LINKED, label: 'Not linked' };
  return [none, ...options.map((option) => (readOnly ? { ...option, disabled: true } : option))];
}
