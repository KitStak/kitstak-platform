/** What a person has chosen in the New project wizard. `undefined` is "not touched", `null` is "cleared". */
export interface NewProjectChoices {
  readonly name: string | null;
  readonly key: string | null;
  readonly description: string;
  readonly spaceId: string | undefined;
  readonly ownerId: string | null;
  readonly startDate: string | null;
  readonly dueDate: string | null | undefined;
  readonly visibility: string;
  readonly color: string | null;
  readonly icon: string | null;
  readonly includeTasks: boolean;
  readonly members: readonly { readonly userId: string; readonly role: string }[];
  readonly crmRecord: { readonly id: string } | null | undefined;
  readonly customer: { readonly id: string } | null | undefined;
}

/**
 * The choices as one comparable text. The wizard asks before it leaves when this differs from the
 * text it opened with, so a prefilled value is not a change and a cleared one is. The picked template
 * is left out: looking through templates is one click to repeat, not work to lose.
 */
export function newProjectDraft(choices: NewProjectChoices): string {
  return JSON.stringify({
    ...choices,
    name: (choices.name ?? '').trim(),
    description: choices.description.trim(),
    // `&&` keeps null (cleared) apart from undefined (not touched), which JSON leaves out.
    crmRecord: choices.crmRecord && choices.crmRecord.id,
    customer: choices.customer && choices.customer.id,
  });
}
