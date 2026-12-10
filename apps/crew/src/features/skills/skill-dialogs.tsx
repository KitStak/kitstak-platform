'use client';
/**
 * The skills dialogs (docs/crew/SPEC.md 4.10, 6.1 `/skills`): add or change a card (with its photo or PDF,
 * taken with the phone camera), a certification type, a skill on the list, a skill for a person, and what a
 * place needs. Every one says in plain words what will happen before it is saved.
 */
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { BadgeCheck, Camera, ListPlus, ShieldPlus, Trash2 } from 'lucide-react';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  IsoDatePicker,
  Select,
  ToggleGroup,
  toast,
} from '@/components/ui';
import {
  addRequirementAction,
  removeCardAction,
  removeCertificationAction,
  saveCertificationAction,
  saveCertTypeAction,
  saveSkillAction,
  setSkillLevelAction,
} from '@/server/actions/skills';
import {
  endsText,
  expiresFrom,
  levelLabel,
  SKILL_KIND_LABELS,
  SKILL_KINDS,
  SKILL_LEVELS,
  type RequirementTarget,
  type SkillKind,
} from '@/lib/certs';
import { formatDate } from '@/lib/dates';
import { useRun } from '@/features/people/bits';

const CARD_ACCEPT = 'image/*,application/pdf';
const CARD_MAX = 5 * 1024 * 1024;

/** Sends a card copy to the server. Returns an error message, or null when it was saved. */
export async function sendCard(certId: string, file: File): Promise<string | null> {
  if (file.size > CARD_MAX)
    return 'A card copy can be up to 5 MB. Take the photo again, a little further away.';
  const form = new FormData();
  form.set('certId', certId);
  form.set('file', file);
  try {
    const response = await fetch('/api/v1/skills/cards', { method: 'POST', body: form });
    if (response.ok) return null;
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? 'The card copy did not save. Try again.';
  } catch {
    return 'The card copy did not send. Check your connection and try again.';
  }
}

/** A file picker that opens the camera on a phone. */
export function CardPicker({
  file,
  onFile,
  hasCard,
}: {
  readonly file: File | null;
  readonly onFile: (file: File | null) => void;
  readonly hasCard: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-border-strong bg-sunken px-3 py-2.5 text-sm font-medium text-fg hover:bg-hover focus-within:ring-2 focus-within:ring-primary">
      <Camera aria-hidden className="size-4 shrink-0 text-icon" />
      <span className="min-w-0 truncate">
        {file
          ? file.name
          : hasCard
            ? 'Take or pick a new card copy'
            : 'Take a photo of the card, or pick a file'}
      </span>
      <input
        type="file"
        accept={CARD_ACCEPT}
        capture="environment"
        className="sr-only"
        onChange={(event) => onFile(event.target.files?.[0] ?? null)}
        data-testid="card-file"
      />
    </label>
  );
}

/* A person's card -------------------------------------------------------------------------------- */

export interface CertTypeOption {
  readonly id: string;
  readonly name: string;
  readonly validMonths: number | null;
  readonly cardRequired: boolean;
}

export interface CertEdit {
  readonly id: string;
  readonly typeId: string;
  readonly earnedOn: string | null;
  readonly expiresOn: string | null;
  readonly note: string | null;
  readonly hasCard: boolean;
  readonly version: number;
}

export function CertDialog({
  personId,
  personName,
  types,
  today,
  typeId: startType,
  editing,
  onClose,
}: {
  readonly personId: string;
  readonly personName: string;
  readonly types: readonly CertTypeOption[];
  readonly today: string;
  readonly typeId?: string | null;
  /** Change this card. Leave out to add a new one (a renewal is a new card). */
  readonly editing?: CertEdit | null;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const { run, pending, fields } = useRun();
  const [typeId, setTypeId] = useState(editing?.typeId ?? startType ?? types[0]?.id ?? '');
  const [earnedOn, setEarnedOn] = useState<string | null>(editing ? editing.earnedOn : today);
  const type = types.find((entry) => entry.id === typeId);
  const [auto, setAuto] = useState(editing ? false : Boolean(type?.validMonths));
  const [expiresOn, setExpiresOn] = useState<string | null>(editing?.expiresOn ?? null);
  const [note, setNote] = useState(editing?.note ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [removing, setRemoving] = useState(false);
  const autoEnd = auto && type?.validMonths && earnedOn ? expiresFrom(earnedOn, type.validMonths) : null;
  const shownEnd = auto ? autoEnd : expiresOn;

  const save = async () => {
    const saved = await run(
      'save',
      () =>
        saveCertificationAction({
          id: editing?.id ?? null,
          personId,
          typeId,
          earnedOn,
          expiresOn: auto ? null : expiresOn,
          autoEnd: auto,
          note: note.trim() || null,
          version: editing?.version ?? null,
        }),
      { refresh: false },
    );
    if (!saved) return;
    if (file) {
      const problem = await sendCard(saved.id, file);
      if (problem) {
        toast.error('The card was saved, the copy was not', problem);
        router.refresh();
        return;
      }
    }
    toast.success(editing ? 'Card saved' : `${type?.name ?? 'Card'} added for ${personName}`);
    router.refresh();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md" data-testid="cert-dialog">
        <DialogHeader
          title={editing ? `${personName}: change the card` : `${personName}: add a card`}
          description="A card is good through its end date. Crew warns the supervisor before it ends, and the schedule warns when someone is put on a shift that needs a card they do not have."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Certification" required>
            {({ inputId }) => (
              <Select
                id={inputId}
                value={typeId}
                onValueChange={(value) => {
                  setTypeId(value);
                  if (!editing) setAuto(Boolean(types.find((entry) => entry.id === value)?.validMonths));
                }}
                options={types.map((entry) => ({ value: entry.id, label: entry.name }))}
                disabled={Boolean(editing)}
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Earned on" error={fields.earnedOn ?? null}>
              {({ inputId }) => (
                <IsoDatePicker id={inputId} value={earnedOn} onChange={setEarnedOn} clearable />
              )}
            </Field>
            <Field
              label="Good through"
              error={fields.expiresOn ?? null}
              hint={
                auto
                  ? autoEnd
                    ? `${type?.validMonths} months after it was earned.`
                    : 'Pick the earned date first.'
                  : 'The last day the card is good. Empty means it never ends.'
              }
            >
              {({ inputId }) =>
                auto ? (
                  <Input
                    id={inputId}
                    readOnly
                    value={autoEnd ? formatDate(autoEnd) : ''}
                    placeholder="Worked out for you"
                  />
                ) : (
                  <IsoDatePicker id={inputId} value={expiresOn} onChange={setExpiresOn} clearable />
                )
              }
            </Field>
          </div>
          {type?.validMonths ? (
            <Checkbox
              label={`Work out the end from ${type.validMonths} months`}
              checked={auto}
              onCheckedChange={(on) => setAuto(on === true)}
            />
          ) : null}
          <p className="rounded-md bg-sunken px-3 py-2 text-sm text-fg-secondary" data-testid="cert-preview">
            {endsText(shownEnd ?? null, today)}.
            {shownEnd && shownEnd < today
              ? ' This card is already over, so shifts that need it will warn.'
              : ''}
          </p>
          <Field
            label={type?.cardRequired ? 'Card copy (needed for this certification)' : 'Card copy (optional)'}
          >
            {() => <CardPicker file={file} onFile={setFile} hasCard={Boolean(editing?.hasCard)} />}
          </Field>
          <Field label="Note (optional)">
            {({ inputId }) => (
              <Input
                id={inputId}
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Like: trained by Ana, card number on file"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter className="justify-between">
          {editing ? (
            <Button variant="ghost" leadingIcon={<Trash2 aria-hidden />} onClick={() => setRemoving(true)}>
              Remove card
            </Button>
          ) : (
            <span />
          )}
          <span className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              loading={pending === 'save'}
              disabled={!typeId}
              onClick={() => void save()}
              leadingIcon={<BadgeCheck aria-hidden />}
              data-testid="cert-save"
            >
              {editing ? 'Save the card' : 'Add the card'}
            </Button>
          </span>
        </DialogFooter>
        {editing ? (
          <ConfirmDialog
            open={removing}
            onOpenChange={setRemoving}
            destructive
            title="Remove this card?"
            description={`${personName} will no longer count as holding this card. Shifts that need it will warn. The change is kept in their activity.`}
            confirmLabel="Remove card"
            loading={pending === 'remove'}
            onConfirm={async () => {
              if (
                await run('remove', () => removeCertificationAction({ certId: editing.id }), {
                  success: 'Card removed',
                })
              )
                onClose();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Just the card copy: add or replace it, or take it off. */
export function CardDialog({
  certId,
  title,
  hasCard,
  onClose,
}: {
  readonly certId: string;
  readonly title: string;
  readonly hasCard: boolean;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    const problem = await sendCard(certId, file);
    setBusy(false);
    if (problem) {
      toast.error('The card copy did not save', problem);
      return;
    }
    toast.success('Card copy saved');
    router.refresh();
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="card-dialog">
        <DialogHeader
          title={title}
          description="A photo or PDF of the card, up to 5 MB. Only supervisors of the site and the person can open it."
        />
        <DialogBody>
          <CardPicker file={file} onFile={setFile} hasCard={hasCard} />
        </DialogBody>
        <DialogFooter className="justify-between">
          {hasCard ? (
            <Button
              variant="ghost"
              loading={pending === 'remove'}
              onClick={async () =>
                (await run('remove', () => removeCardAction({ certId }), { success: 'Card copy removed' })) &&
                onClose()
              }
            >
              Remove the copy
            </Button>
          ) : (
            <span />
          )}
          <Button
            loading={busy}
            disabled={!file}
            onClick={() => void upload()}
            leadingIcon={<Camera aria-hidden />}
            data-testid="card-save"
          >
            Save the copy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* A certification type --------------------------------------------------------------------------- */

export interface CertTypeEdit {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly validMonths: number | null;
  readonly warnDays: number;
  readonly cardRequired: boolean;
  readonly version: number;
}

const codeFrom = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'C$1')
    .slice(0, 16);

export function CertTypeDialog({
  editing,
  onClose,
}: {
  readonly editing?: CertTypeEdit | null;
  readonly onClose: () => void;
}) {
  const { run, pending, fields } = useRun();
  const [name, setName] = useState(editing?.name ?? '');
  const [code, setCode] = useState(editing?.code ?? '');
  const [codeTouched, setCodeTouched] = useState(Boolean(editing));
  const [months, setMonths] = useState(editing?.validMonths ? String(editing.validMonths) : '36');
  const [never, setNever] = useState(editing ? editing.validMonths === null : false);
  const [warn, setWarn] = useState(String(editing?.warnDays ?? 30));
  const [card, setCard] = useState(editing?.cardRequired ?? false);
  const shownCode = codeTouched ? code : codeFrom(name);
  const save = async () => {
    const done = await run(
      'save',
      () =>
        saveCertTypeAction({
          id: editing?.id ?? null,
          code: shownCode,
          name,
          validMonths: never ? null : Number(months) || null,
          warnDays: Number(warn),
          cardRequired: card,
          version: editing?.version ?? null,
        }),
      { success: editing ? 'Certification saved' : 'Certification added' },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="certtype-dialog">
        <DialogHeader
          title={editing ? `Change ${editing.name}` : 'Add a certification'}
          description="A card people must hold for some work, like a forklift license. Shifts and areas can then ask for it."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Name" required error={fields.name ?? null}>
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                invalid={invalid}
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
                placeholder="Forklift"
                data-testid="certtype-name"
              />
            )}
          </Field>
          <Field
            label="Code"
            required
            error={fields.code ?? null}
            hint="Used in import files. Capital letters, digits and _."
          >
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                invalid={invalid}
                value={shownCode}
                maxLength={16}
                onChange={(event) => {
                  setCodeTouched(true);
                  setCode(event.target.value.toUpperCase());
                }}
                placeholder="FORKLIFT"
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Good for (months)" error={fields.validMonths ?? null}>
              {({ inputId, invalid }) => (
                <Input
                  id={inputId}
                  invalid={invalid}
                  inputMode="numeric"
                  value={never ? '' : months}
                  disabled={never}
                  onChange={(event) => setMonths(event.target.value.replace(/\D/g, ''))}
                  placeholder="36"
                />
              )}
            </Field>
            <Field label="Warn before (days)" error={fields.warnDays ?? null}>
              {({ inputId, invalid }) => (
                <Input
                  id={inputId}
                  invalid={invalid}
                  inputMode="numeric"
                  value={warn}
                  onChange={(event) => setWarn(event.target.value.replace(/\D/g, ''))}
                  placeholder="30"
                />
              )}
            </Field>
          </div>
          <Checkbox
            label="Never ends"
            description="Like a training that does not need to be done again."
            checked={never}
            onCheckedChange={(on) => setNever(on === true)}
          />
          <Checkbox
            label="A card copy is needed"
            description="The skills page flags cards with no photo or PDF."
            checked={card}
            onCheckedChange={(on) => setCard(on === true)}
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={name.trim() === ''}
            onClick={() => void save()}
            leadingIcon={<ShieldPlus aria-hidden />}
            data-testid="certtype-save"
          >
            {editing ? 'Save' : 'Add the certification'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* A skill on the list ---------------------------------------------------------------------------- */

export interface SkillEdit {
  readonly id: string;
  readonly kind: SkillKind;
  readonly name: string;
  readonly areaId: string | null;
  readonly version: number;
}

export function SkillDialog({
  editing,
  areas,
  onClose,
}: {
  readonly editing?: SkillEdit | null;
  readonly areas: readonly { readonly id: string; readonly name: string; readonly siteName: string }[];
  readonly onClose: () => void;
}) {
  const { run, pending, fields } = useRun();
  const [kind, setKind] = useState<SkillKind>(editing?.kind ?? 'kit');
  const [name, setName] = useState(editing?.name ?? '');
  const [areaId, setAreaId] = useState(editing?.areaId ?? 'none');
  const save = async () => {
    const done = await run(
      'save',
      () =>
        saveSkillAction({
          id: editing?.id ?? null,
          kind,
          name,
          areaId: areaId === 'none' ? null : areaId,
          version: editing?.version ?? null,
        }),
      { success: editing ? 'Skill saved' : 'Skill added' },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="skill-dialog">
        <DialogHeader
          title={editing ? `Change ${editing.name}` : 'Add a skill'}
          description="Something people get trained on: a kit, a line, a program or anything else. Each person then has a level from In training to Can train others."
        />
        <DialogBody className="flex flex-col gap-3">
          <ToggleGroup
            label="Kind"
            value={kind}
            onValueChange={(value) => setKind(value as SkillKind)}
            options={SKILL_KINDS.map((value) => ({ value, label: SKILL_KIND_LABELS[value] }))}
          />
          <Field label="Name" required error={fields.name ?? null}>
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                invalid={invalid}
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                placeholder={
                  kind === 'kit'
                    ? 'Kit A100'
                    : kind === 'line'
                      ? 'Kitting line 2'
                      : kind === 'program'
                        ? 'Holiday gift sets'
                        : 'Shrink wrap'
                }
                data-testid="skill-name"
              />
            )}
          </Field>
          {areas.length > 0 ? (
            <Field label="Area (optional)" hint="Where this skill is used, so the list reads by area.">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={areaId}
                  onValueChange={setAreaId}
                  options={[
                    { value: 'none', label: 'No area' },
                    ...areas.map((area) => ({ value: area.id, label: `${area.name}, ${area.siteName}` })),
                  ]}
                />
              )}
            </Field>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={name.trim() === ''}
            onClick={() => void save()}
            leadingIcon={<ListPlus aria-hidden />}
            data-testid="skill-save"
          >
            {editing ? 'Save' : 'Add the skill'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Give a person a skill they do not have yet, at a level. */
export function PersonSkillDialog({
  personId,
  personName,
  options,
  onClose,
}: {
  readonly personId: string;
  readonly personName: string;
  readonly options: readonly { readonly id: string; readonly name: string; readonly kindLabel: string }[];
  readonly onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [skillId, setSkillId] = useState(options[0]?.id ?? '');
  const [level, setLevel] = useState('1');
  const save = async () => {
    const done = await run('save', () => setSkillLevelAction({ personId, skillId, level: Number(level) }), {
      success: 'Skill added',
    });
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="person-skill-dialog">
        <DialogHeader
          title={`${personName}: add a skill`}
          description="What they are trained on, and how well."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Skill">
            {({ inputId }) => (
              <Select
                id={inputId}
                value={skillId}
                onValueChange={setSkillId}
                options={options.map((entry) => ({
                  value: entry.id,
                  label: `${entry.name} (${entry.kindLabel})`,
                }))}
              />
            )}
          </Field>
          <Field label="Level">
            {({ inputId }) => (
              <Select
                id={inputId}
                value={level}
                onValueChange={setLevel}
                options={SKILL_LEVELS.map((value) => ({
                  value: String(value),
                  label: `${value}. ${levelLabel(value)}`,
                }))}
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={!skillId}
            onClick={() => void save()}
            data-testid="person-skill-save"
          >
            Add the skill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* What a place needs ----------------------------------------------------------------------------- */

export function RequirementDialog({
  target,
  types,
  skills,
  onClose,
}: {
  readonly target: { readonly type: RequirementTarget; readonly id: string; readonly name: string };
  readonly types: readonly { readonly id: string; readonly name: string }[];
  readonly skills: readonly { readonly id: string; readonly name: string; readonly kindLabel: string }[];
  readonly onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [what, setWhat] = useState<'cert' | 'skill'>(types.length > 0 ? 'cert' : 'skill');
  const [typeId, setTypeId] = useState(types[0]?.id ?? '');
  const [skillId, setSkillId] = useState(skills[0]?.id ?? '');
  const [level, setLevel] = useState('1');
  const place =
    target.type === 'area'
      ? `the ${target.name} area`
      : target.type === 'shift_template'
        ? `${target.name} shifts`
        : 'this shift';
  const summary = useMemo(
    () =>
      what === 'cert'
        ? `Anyone put on ${place} needs a good ${types.find((type) => type.id === typeId)?.name ?? ''} card.`
        : `Anyone put on ${place} needs ${skills.find((skill) => skill.id === skillId)?.name ?? 'the skill'} at ${levelLabel(Number(level))} or better.`,
    [what, place, types, typeId, skills, skillId, level],
  );
  const save = async () => {
    const done = await run(
      'save',
      () =>
        addRequirementAction({
          targetType: target.type,
          targetId: target.id,
          certTypeId: what === 'cert' ? typeId : null,
          skillId: what === 'skill' ? skillId : null,
          minLevel: what === 'skill' ? Number(level) : null,
        }),
      { success: 'Saved. The schedule checks it from now on.' },
    );
    if (done) onClose();
  };
  const empty = what === 'cert' ? types.length === 0 : skills.length === 0;
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="requirement-dialog">
        <DialogHeader
          title={`What ${place} needs`}
          description="Crew warns when someone without it is put on the shift, and asks why before saving. It never blocks."
        />
        <DialogBody className="flex flex-col gap-3">
          <ToggleGroup
            label="Needs"
            value={what}
            onValueChange={(value) => setWhat(value as 'cert' | 'skill')}
            options={[
              { value: 'cert', label: 'A card' },
              { value: 'skill', label: 'A skill' },
            ]}
          />
          {what === 'cert' ? (
            <Field label="Certification">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={typeId}
                  onValueChange={setTypeId}
                  options={types.map((type) => ({ value: type.id, label: type.name }))}
                  disabled={types.length === 0}
                  placeholder="Add a certification first"
                />
              )}
            </Field>
          ) : (
            <>
              <Field label="Skill">
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={skillId}
                    onValueChange={setSkillId}
                    options={skills.map((skill) => ({
                      value: skill.id,
                      label: `${skill.name} (${skill.kindLabel})`,
                    }))}
                    disabled={skills.length === 0}
                    placeholder="Add a skill first"
                  />
                )}
              </Field>
              <Field label="At least">
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={level}
                    onValueChange={setLevel}
                    options={SKILL_LEVELS.map((value) => ({
                      value: String(value),
                      label: `${value}. ${levelLabel(value)}`,
                    }))}
                  />
                )}
              </Field>
            </>
          )}
          {!empty ? (
            <p className="rounded-md bg-sunken px-3 py-2 text-sm text-fg-secondary">{summary}</p>
          ) : (
            <p className="text-sm text-warning-text">
              {what === 'cert'
                ? 'There are no certifications yet. An admin adds them on Skills, Certification types.'
                : 'There are no skills yet. Add them on Skills, Skills list.'}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={empty}
            onClick={() => void save()}
            data-testid="requirement-save"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
