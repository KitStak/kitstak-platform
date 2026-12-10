'use client';
/** Shift templates per site (docs/crew/SPEC.md 6.1 `/schedule/templates`): times, breaks, days, headcount. */
import { useState } from 'react';
import { Archive, Pencil, Plus, Star } from 'lucide-react';
import type { TargetNeedsDto } from '@/server/domain/skills-reads';
import { NeedsChips } from '@/features/skills/needs-chips';
import { Panel } from '@/components/layout/page';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  IconButton,
  Input,
  Select,
} from '@/components/ui';
import { archiveTemplateAction, createTemplateAction, updateTemplateAction } from '@/server/actions/schedule';
import type { TemplateRow } from '@/server/domain/templates';
import { hoursLabel } from '@/lib/schedule';
import { formatTimeOfDay } from '@/lib/time/zone';

import { NONE, OptionalSelect, useRun } from '@/features/people/bits';

export interface TemplateSite {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly areas: readonly { readonly value: string; readonly label: string }[];
}

const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const short = (time: string) => time.slice(0, 5);

function TemplateDialog({
  site,
  template,
  open,
  onOpenChange,
}: {
  readonly site: TemplateSite;
  readonly template: TemplateRow | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { run, pending, fields } = useRun();
  const [code, setCode] = useState(template?.code ?? '');
  const [name, setName] = useState(template?.name ?? '');
  const [startTime, setStartTime] = useState(template ? short(template.startTime) : '06:00');
  const [endTime, setEndTime] = useState(template ? short(template.endTime) : '14:30');
  const [unpaid, setUnpaid] = useState(String(template?.unpaidBreakMinutes ?? 30));
  const [headcount, setHeadcount] = useState(String(template?.defaultHeadcount ?? 1));
  const [weekdays, setWeekdays] = useState<number[]>(template ? [...template.weekdays] : [1, 2, 3, 4, 5]);
  const [areaId, setAreaId] = useState<string | null>(template?.areaId ?? null);
  const [isDefault, setIsDefault] = useState(template?.isDefault ?? false);
  const save = async () => {
    const input = {
      siteId: site.id,
      areaId,
      code,
      name,
      startTime,
      endTime,
      unpaidBreakMinutes: Number(unpaid),
      weekdays,
      defaultHeadcount: Number(headcount),
      isDefault,
    };
    const done = template
      ? await run('save', () => updateTemplateAction({ ...input, templateId: template.id }), {
          success: 'Template saved',
        })
      : await run('save', () => createTemplateAction(input), { success: 'Template added' });
    if (done) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader
          title={template ? `Edit ${template.name}` : `Add a template at ${site.name}`}
          description="An end at or before the start means the shift ends the next day."
        />
        <DialogBody className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code" required hint="Short, like FIRST." error={fields.code ?? null}>
              {({ inputId, invalid }) => (
                <Input
                  id={inputId}
                  invalid={invalid}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  data-testid="template-code"
                />
              )}
            </Field>
            <Field label="Name" required error={fields.name ?? null}>
              {({ inputId, invalid }) => (
                <Input
                  id={inputId}
                  invalid={invalid}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  data-testid="template-name"
                />
              )}
            </Field>
          </div>
          <div className="grid grid-cols-4 gap-3">
            <Field label="Start" error={fields.startTime ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  type="time"
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                />
              )}
            </Field>
            <Field label="End" error={fields.endTime ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  type="time"
                  value={endTime}
                  onChange={(event) => setEndTime(event.target.value)}
                />
              )}
            </Field>
            <Field label="Unpaid break" hint="Minutes" error={fields.unpaidBreakMinutes ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  inputMode="numeric"
                  value={unpaid}
                  onChange={(event) => setUnpaid(event.target.value)}
                />
              )}
            </Field>
            <Field label="People needed" error={fields.defaultHeadcount ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  inputMode="numeric"
                  value={headcount}
                  onChange={(event) => setHeadcount(event.target.value)}
                />
              )}
            </Field>
          </div>
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-sm font-medium text-fg">Days</legend>
            {SHORT.map((day, index) => (
              <Checkbox
                key={day}
                label={day}
                checked={weekdays.includes(index)}
                onCheckedChange={(on) =>
                  setWeekdays((current) =>
                    on === true ? [...current, index].sort() : current.filter((entry) => entry !== index),
                  )
                }
              />
            ))}
          </fieldset>
          {fields.weekdays ? <p className="text-xs text-danger-text">{fields.weekdays}</p> : null}
          <Field label="Area">
            {({ inputId }) => (
              <OptionalSelect
                id={inputId}
                value={areaId}
                onChange={setAreaId}
                options={site.areas}
                noneLabel="Any area"
              />
            )}
          </Field>
          <Checkbox
            label="Default template for this site"
            description="The labor plan uses its length as one person's day."
            checked={isDefault}
            onCheckedChange={(on) => setIsDefault(on === true)}
          />
          <p className="text-xs text-fg-muted">Requirements, like a forklift card, come with Skills.</p>
        </DialogBody>
        <DialogFooter>
          <Button loading={pending === 'save'} onClick={() => void save()} data-testid="template-save">
            {template ? 'Save' : 'Add template'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplateLine({
  site,
  template,
  canEdit,
  needs,
  canEditNeeds,
}: {
  readonly site: TemplateSite;
  readonly template: TemplateRow;
  readonly canEdit: boolean;
  readonly needs: TargetNeedsDto;
  readonly canEditNeeds: boolean;
}) {
  const { run, pending } = useRun();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-3 py-2" data-testid="template-row">
      <span className="w-20 font-mono text-xs text-fg-secondary">{template.code}</span>
      <span className="min-w-40 flex-1 text-sm text-fg">
        {template.name}
        {template.isDefault ? (
          <Badge tone="info" icon={<Star aria-hidden className="size-3" />} className="ml-2">
            Default
          </Badge>
        ) : null}
      </span>
      <span className="text-sm text-fg tabular-nums">
        {formatTimeOfDay(template.startTime)} to {formatTimeOfDay(template.endTime)}
      </span>
      <span className="text-xs text-fg-muted tabular-nums">
        {hoursLabel(template.paidMinutes)} paid hours, {template.unpaidBreakMinutes} min unpaid break
      </span>
      <span className="text-xs text-fg-secondary">
        {template.weekdays.map((day) => SHORT[day]).join(' ')}
      </span>
      <span className="text-xs text-fg-secondary tabular-nums">{template.defaultHeadcount} needed</span>
      {template.areaName ? <span className="text-xs text-fg-secondary">{template.areaName}</span> : null}
      <NeedsChips
        target={{ type: 'shift_template', id: template.id, name: template.name }}
        needs={needs.needs[template.id] ?? []}
        lists={needs}
        canEdit={canEditNeeds}
      />
      {canEdit ? (
        <span className="ml-auto flex gap-1">
          <IconButton
            label={`Edit ${template.name}`}
            icon={<Pencil aria-hidden />}
            size="sm"
            onClick={() => setEditing(true)}
          />
          <IconButton
            label={`Archive ${template.name}`}
            icon={<Archive aria-hidden />}
            size="sm"
            onClick={() => setArchiving(true)}
          />
        </span>
      ) : null}
      {editing ? (
        <TemplateDialog site={site} template={template} open={editing} onOpenChange={setEditing} />
      ) : null}
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        destructive
        title={`Archive ${template.name}?`}
        description="Shifts already made from it stay. It leaves the template list."
        confirmLabel="Archive"
        loading={pending === 'archive'}
        onConfirm={async () => {
          if (
            await run('archive', () => archiveTemplateAction({ templateId: template.id }), {
              success: 'Template archived',
            })
          )
            setArchiving(false);
        }}
      />
    </li>
  );
}

export function TemplatesView({
  sites,
  templates,
  canEdit,
  needs,
  canEditNeeds,
}: {
  readonly sites: readonly TemplateSite[];
  readonly templates: readonly TemplateRow[];
  readonly canEdit: boolean;
  readonly needs: TargetNeedsDto;
  readonly canEditNeeds: boolean;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [siteFilter, setSiteFilter] = useState<string>(NONE);
  const shown = siteFilter === NONE ? sites : sites.filter((site) => site.id === siteFilter);
  return (
    <div className="flex flex-col gap-4">
      {sites.length > 1 ? (
        <div className="w-56">
          <Select
            aria-label="Site"
            value={siteFilter}
            onValueChange={setSiteFilter}
            options={[
              { value: NONE, label: 'Every site' },
              ...sites.map((site) => ({ value: site.id, label: `${site.name} (${site.code})` })),
            ]}
          />
        </div>
      ) : null}
      {shown.map((site) => {
        const rows = templates.filter((template) => template.siteId === site.id);
        return (
          <Panel
            key={site.id}
            title={`${site.name} (${site.code})`}
            action={
              canEdit ? (
                <Button
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Plus aria-hidden />}
                  onClick={() => setAdding(site.id)}
                  data-testid="template-add"
                >
                  Add template
                </Button>
              ) : null
            }
          >
            {rows.length === 0 ? (
              <p className="text-sm text-fg-muted">
                No templates yet. Add your usual shifts, like First 6:00 AM to 2:30 PM.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {rows.map((template) => (
                  <TemplateLine
                    key={template.id}
                    site={site}
                    template={template}
                    canEdit={canEdit}
                    needs={needs}
                    canEditNeeds={canEditNeeds}
                  />
                ))}
              </ul>
            )}
            {adding === site.id ? (
              <TemplateDialog
                site={site}
                template={null}
                open
                onOpenChange={(open) => setAdding(open ? site.id : null)}
              />
            ) : null}
          </Panel>
        );
      })}
    </div>
  );
}
