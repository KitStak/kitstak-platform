'use client';
/**
 * `/skills` (docs/crew/SPEC.md 6.1): the matrix (people down, certifications and skills across, each cell a
 * status or a level, changed from the cell), Ending soon (the next 60 days, with "Tell me again in a week"),
 * Certification types (admins), the Skills list, and What jobs need (requirements on areas and shift
 * templates, which the schedule checks).
 */
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  AlarmClockOff,
  BadgeCheck,
  CalendarClock,
  ClipboardList,
  Grid3x3,
  Layers,
  ListChecks,
  Pencil,
  Plus,
  RefreshCw,
  ShieldPlus,
  Trash2,
  X,
} from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import {
  Badge,
  Button,
  ConfirmDialog,
  IconButton,
  SearchInput,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
} from '@/components/ui';
import {
  archiveCertTypeAction,
  archiveSkillAction,
  removeRequirementAction,
  setSkillLevelAction,
  snoozeEndingAction,
} from '@/server/actions/skills';
import type {
  CertCellDto,
  CertTypeDto,
  EndingDto,
  MatrixRow,
  SkillDto,
  SkillsPageDto,
  TargetDto,
} from '@/server/domain/skills-reads';
import { SKILL_KIND_LABELS, SKILL_KINDS } from '@/lib/certs';
import { routes } from '@/lib/routes';
import { useRun } from '@/features/people/bits';
import {
  CardDialog,
  CertDialog,
  CertTypeDialog,
  RequirementDialog,
  SkillDialog,
  type CertEdit,
  type CertTypeEdit,
  type SkillEdit,
} from './skill-dialogs';
import { CardLink, CertChip, LevelMenu, LevelPips } from './skill-bits';

const TABS = ['matrix', 'ending', 'types', 'skills', 'needs'] as const;
type Tab = (typeof TABS)[number];

type CertAsk = {
  readonly row: MatrixRow | { readonly personId: string; readonly name: string };
  readonly typeId: string;
  readonly editing: CertEdit | null;
};

const toEdit = (cell: CertCellDto): CertEdit => ({
  id: cell.id,
  typeId: cell.typeId,
  earnedOn: cell.earnedOn,
  expiresOn: cell.expiresOn,
  note: cell.note,
  hasCard: cell.hasCard,
  version: cell.version,
});

/* Matrix ----------------------------------------------------------------------------------------- */

function Matrix({ data, onCert }: { readonly data: SkillsPageDto; readonly onCert: (ask: CertAsk) => void }) {
  const { run } = useRun();
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<'all' | 'gaps'>('all');
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return data.rows.filter(
      (row) =>
        (!needle || row.name.toLowerCase().includes(needle) || row.number.toLowerCase().includes(needle)) &&
        (only === 'all' || Object.values(row.certs).some((cell) => cell.status !== 'good')),
    );
  }, [data.rows, q, only]);
  if (data.types.length === 0 && data.skills.length === 0) {
    return (
      <Panel>
        <Teach
          icon={Grid3x3}
          title="Start with what people must hold or know"
          why="Add a certification, like Forklift, and the skills people train on, like a kit or a line. Then every person gets a row here, and the schedule warns when someone is put on work they are not cleared for."
          points={[
            'A card for each person, with the day it ends',
            'A level for each skill, from In training to Can train others',
            'A notice to the supervisor before a card ends',
            'Import a whole crew from a spreadsheet',
          ]}
          actions={
            <>
              {data.can.types ? <ButtonToTab tab="types" label="Add a certification" /> : null}
              {data.can.manage ? <ButtonToTab tab="skills" label="Add a skill" secondary /> : null}
            </>
          }
          testId="skills-empty"
        />
      </Panel>
    );
  }
  return (
    <Panel
      title="Who can do what"
      action={
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <div className="sm:w-56">
            <SearchInput
              value={q}
              onValueChange={setQ}
              placeholder="Find a person"
              aria-label="Find a person"
            />
          </div>
          <div className="sm:w-44">
            <Select
              aria-label="Which people"
              value={only}
              onValueChange={(value) => setOnly(value as 'all' | 'gaps')}
              options={[
                { value: 'all', label: 'Everyone' },
                { value: 'gaps', label: 'Cards to look at' },
              ]}
            />
          </div>
        </div>
      }
      bodyClassName="p-0"
    >
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-fg-muted">
          {data.rows.length === 0 ? 'Nobody you can see works here yet.' : 'Nobody matches.'}
        </p>
      ) : (
        <div className="max-h-[70vh] overflow-auto" data-testid="skills-matrix">
          <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm">
            <thead className="sticky top-0 z-10 bg-panel">
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 z-20 border-b border-border-subtle bg-panel px-3 py-2 text-left text-xs font-medium text-fg-secondary"
                >
                  Person
                </th>
                {data.types.map((type) => (
                  <th
                    key={type.id}
                    scope="col"
                    className="border-b border-border-subtle px-2 py-2 text-left text-xs font-semibold text-fg"
                  >
                    <span className="inline-flex items-center gap-1">
                      <BadgeCheck aria-hidden className="size-3.5 text-icon" />
                      {type.name}
                    </span>
                  </th>
                ))}
                {data.skills.map((skill) => (
                  <th
                    key={skill.id}
                    scope="col"
                    className="border-b border-border-subtle px-2 py-2 text-left text-xs font-medium text-fg-secondary"
                  >
                    <span className="block text-[10px] uppercase tracking-wide text-fg-muted">
                      {skill.kindLabel}
                    </span>
                    {skill.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.personId} className="group" data-testid="matrix-row">
                  <th
                    scope="row"
                    className="sticky left-0 z-[5] border-b border-border-subtle bg-panel px-3 py-1.5 text-left font-normal group-hover:bg-muted"
                  >
                    <Link
                      href={`${routes.person(row.personId)}?tab=skills`}
                      className="block truncate font-medium text-fg hover:underline"
                    >
                      {row.name}
                    </Link>
                    <span className="block truncate text-xs text-fg-muted">
                      {row.number}
                      {row.areaName ? ` · ${row.areaName}` : ''}
                    </span>
                  </th>
                  {data.types.map((type) => {
                    const cell = row.certs[type.id];
                    const label = `${row.name}, ${type.name}`;
                    return (
                      <td
                        key={type.id}
                        className="border-b border-border-subtle px-2 py-1.5 align-middle group-hover:bg-muted/60"
                      >
                        {data.can.manage ? (
                          <button
                            type="button"
                            aria-label={cell ? `Change ${label}` : `Add ${label}`}
                            onClick={() =>
                              onCert({ row, typeId: type.id, editing: cell ? toEdit(cell) : null })
                            }
                            className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            data-testid="cert-cell"
                          >
                            {cell ? (
                              <CertChip status={cell.status} expiresOn={cell.expiresOn} short />
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                                <Plus aria-hidden className="size-3" />
                                Add
                              </span>
                            )}
                            {cell && type.cardRequired && !cell.hasCard ? (
                              <Badge tone="warning" title="No card copy yet">
                                No copy
                              </Badge>
                            ) : null}
                          </button>
                        ) : cell ? (
                          <CertChip status={cell.status} expiresOn={cell.expiresOn} short />
                        ) : (
                          <span className="text-xs text-fg-muted">None</span>
                        )}
                      </td>
                    );
                  })}
                  {data.skills.map((skill) => {
                    const level = row.skills[skill.id];
                    return (
                      <td
                        key={skill.id}
                        className="border-b border-border-subtle px-1 py-1 align-middle group-hover:bg-muted/60"
                      >
                        {data.can.manage ? (
                          <LevelMenu
                            level={level ?? null}
                            label={`${row.name}, ${skill.name}`}
                            onPick={(next) =>
                              void run(
                                `level-${row.personId}-${skill.id}`,
                                () =>
                                  setSkillLevelAction({
                                    personId: row.personId,
                                    skillId: skill.id,
                                    level: next,
                                  }),
                                { success: next === null ? 'Skill taken off' : 'Level saved' },
                              )
                            }
                            testId="skill-cell"
                          />
                        ) : level === undefined ? (
                          <span className="text-xs text-fg-muted">Not trained</span>
                        ) : (
                          <LevelPips level={level} />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-subtle px-4 py-2 text-xs text-fg-secondary">
        <span>Cards show the last good day.</span>
        <span className="inline-flex items-center gap-1">
          <LevelPips level={0} withLabel={false} /> In training
        </span>
        <span className="inline-flex items-center gap-1">
          <LevelPips level={1} withLabel={false} /> Can do it
        </span>
        <span className="inline-flex items-center gap-1">
          <LevelPips level={2} withLabel={false} /> Skilled
        </span>
        <span className="inline-flex items-center gap-1">
          <LevelPips level={3} withLabel={false} /> Can train others
        </span>
        {data.can.manage ? <span>Click a cell to change it.</span> : null}
      </p>
    </Panel>
  );
}

function ButtonToTab({
  tab,
  label,
  secondary,
}: {
  readonly tab: Tab;
  readonly label: string;
  readonly secondary?: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  return (
    <Button
      variant={secondary ? 'secondary' : 'primary'}
      leadingIcon={<Plus aria-hidden />}
      onClick={() => {
        const next = new URLSearchParams(params.toString());
        next.set('tab', tab);
        next.set('add', '1');
        router.push(`/skills?${next.toString()}`);
      }}
    >
      {label}
    </Button>
  );
}

/* Ending soon ------------------------------------------------------------------------------------ */

function Ending({
  data,
  onRenew,
  onCard,
}: {
  readonly data: SkillsPageDto;
  readonly onRenew: (entry: EndingDto) => void;
  readonly onCard: (entry: EndingDto) => void;
}) {
  const { run, pending } = useRun();
  if (data.ending.length === 0) {
    return (
      <Panel>
        <Teach
          size="sm"
          icon={CalendarClock}
          title="No card ends in the next 60 days"
          why={
            data.snoozed > 0
              ? `${data.snoozed === 1 ? 'One card you asked about later is' : `${data.snoozed} cards you asked about later are`} hidden for now. They come back in a week.`
              : 'Cards that end soon, or already ended, show here first, so there is time to book the training. Supervisors also get a notice once when a card is about to end and once when it ends.'
          }
          testId="ending-empty"
        />
      </Panel>
    );
  }
  return (
    <Panel
      title={`Ending in the next 60 days (${data.ending.length})`}
      action={
        data.snoozed > 0 ? (
          <span className="text-xs text-fg-muted">{data.snoozed} hidden for a week</span>
        ) : null
      }
      bodyClassName="p-0"
    >
      <ul className="divide-y divide-border-subtle" data-testid="ending-list">
        {data.ending.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center"
            data-testid="ending-row"
          >
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2">
                <Link
                  href={`${routes.person(entry.personId)}?tab=skills`}
                  className="font-medium text-fg hover:underline"
                >
                  {entry.name}
                </Link>
                <span className="text-xs text-fg-secondary">
                  {entry.number} · {entry.siteName}
                </span>
              </p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium text-fg">{entry.typeName}</span>
                <CertChip status={entry.status} expiresOn={entry.expiresOn} />
                <span className="text-xs text-fg-secondary">
                  {entry.daysLeft < 0
                    ? `${-entry.daysLeft} ${entry.daysLeft === -1 ? 'day' : 'days'} ago`
                    : entry.daysLeft === 0
                      ? 'Last day is today'
                      : `${entry.daysLeft} ${entry.daysLeft === 1 ? 'day' : 'days'} left`}
                </span>
                {entry.cardUrl ? <CardLink url={entry.cardUrl} /> : null}
              </p>
            </div>
            {data.can.manage ? (
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  size="sm"
                  leadingIcon={<RefreshCw aria-hidden />}
                  onClick={() => onRenew(entry)}
                  data-testid="renew-card"
                >
                  Add the new card
                </Button>
                {!entry.hasCard ? (
                  <Button size="sm" variant="secondary" onClick={() => onCard(entry)}>
                    Add a copy
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<AlarmClockOff aria-hidden />}
                  loading={pending === entry.id}
                  onClick={() =>
                    void run(entry.id, () => snoozeEndingAction({ certIds: [entry.id] }), {
                      success: 'We will show it again in a week',
                    })
                  }
                  data-testid="snooze-card"
                >
                  Tell me again in a week
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* Certification types ---------------------------------------------------------------------------- */

function Types({
  data,
  onAdd,
  onEdit,
  onArchive,
}: {
  readonly data: SkillsPageDto;
  readonly onAdd: () => void;
  readonly onEdit: (type: CertTypeDto) => void;
  readonly onArchive: (type: CertTypeDto) => void;
}) {
  if (data.types.length === 0) {
    return (
      <Panel>
        <Teach
          size="sm"
          icon={ShieldPlus}
          title="No certifications yet"
          why={
            data.can.types
              ? 'Add the cards your floor needs, like Forklift for 36 months or Hazmat for 24. Crew then works out when each card ends.'
              : 'An admin adds the cards your floor needs, like Forklift or Hazmat.'
          }
          actions={
            data.can.types ? (
              <Button leadingIcon={<Plus aria-hidden />} onClick={onAdd} data-testid="add-certtype">
                Add a certification
              </Button>
            ) : null
          }
          testId="types-empty"
        />
      </Panel>
    );
  }
  return (
    <Panel
      title="Certification types"
      action={
        data.can.types ? (
          <Button size="sm" leadingIcon={<Plus aria-hidden />} onClick={onAdd} data-testid="add-certtype">
            Add a certification
          </Button>
        ) : null
      }
      bodyClassName="p-0"
    >
      <div className="overflow-x-auto">
        <Table data-testid="types-table">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Certification</TableHeaderCell>
              <TableHeaderCell>Good for</TableHeaderCell>
              <TableHeaderCell>Warns</TableHeaderCell>
              <TableHeaderCell numeric>Good</TableHeaderCell>
              <TableHeaderCell numeric>Ending soon</TableHeaderCell>
              <TableHeaderCell numeric>Expired</TableHeaderCell>
              {data.can.types ? (
                <TableHeaderCell className="w-20">
                  <span className="sr-only">Change</span>
                </TableHeaderCell>
              ) : null}
            </TableRow>
          </TableHead>
          <TableBody>
            {data.types.map((type) => (
              <TableRow key={type.id}>
                <TableCell>
                  <span className="font-medium text-fg">{type.name}</span>
                  <span className="ml-2 font-mono text-xs text-fg-muted">{type.code}</span>
                  {type.cardRequired ? (
                    <Badge tone="neutral" className="ml-2">
                      Card copy needed
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>{type.validMonths ? `${type.validMonths} months` : 'Never ends'}</TableCell>
                <TableCell>{type.warnDays} days before</TableCell>
                <TableCell numeric>{type.holders - type.ending}</TableCell>
                <TableCell numeric className={type.ending > 0 ? 'font-medium text-warning-text' : ''}>
                  {type.ending}
                </TableCell>
                <TableCell numeric className={type.expired > 0 ? 'font-medium text-danger-text' : ''}>
                  {type.expired}
                </TableCell>
                {data.can.types ? (
                  <TableCell>
                    <span className="flex gap-1">
                      <IconButton
                        size="sm"
                        label={`Change ${type.name}`}
                        icon={<Pencil aria-hidden />}
                        onClick={() => onEdit(type)}
                      />
                      <IconButton
                        size="sm"
                        label={`Remove ${type.name}`}
                        icon={<Trash2 aria-hidden />}
                        onClick={() => onArchive(type)}
                      />
                    </span>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Panel>
  );
}

/* Skills list ------------------------------------------------------------------------------------ */

function SkillsList({
  data,
  onAdd,
  onEdit,
  onArchive,
}: {
  readonly data: SkillsPageDto;
  readonly onAdd: () => void;
  readonly onEdit: (skill: SkillDto) => void;
  readonly onArchive: (skill: SkillDto) => void;
}) {
  if (data.skills.length === 0) {
    return (
      <Panel>
        <Teach
          size="sm"
          icon={Layers}
          title="No skills yet"
          why="Skills are what people are trained on: a kit, a line, a program or anything else. Each person then has a level, so a lead can see at a glance who can run Line 2 or train someone on Kit A100."
          actions={
            data.can.manage ? (
              <Button leadingIcon={<Plus aria-hidden />} onClick={onAdd} data-testid="add-skill">
                Add a skill
              </Button>
            ) : null
          }
          testId="skills-list-empty"
        />
      </Panel>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {data.can.manage ? (
        <div className="flex justify-end">
          <Button leadingIcon={<Plus aria-hidden />} onClick={onAdd} data-testid="add-skill">
            Add a skill
          </Button>
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {SKILL_KINDS.filter((kind) => data.skills.some((skill) => skill.kind === kind)).map((kind) => (
          <Panel key={kind} title={`${SKILL_KIND_LABELS[kind]}s`} bodyClassName="p-0">
            <ul className="divide-y divide-border-subtle">
              {data.skills
                .filter((skill) => skill.kind === kind)
                .map((skill) => (
                  <li key={skill.id} className="flex items-center gap-3 px-4 py-2.5" data-testid="skill-row">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{skill.name}</span>
                      <span className="block text-xs text-fg-secondary">
                        {skill.people === 1 ? '1 person' : `${skill.people} people`}
                        {skill.areaName ? ` · ${skill.areaName}` : ''}
                      </span>
                    </span>
                    {data.can.manage ? (
                      <span className="flex gap-1">
                        <IconButton
                          size="sm"
                          label={`Change ${skill.name}`}
                          icon={<Pencil aria-hidden />}
                          onClick={() => onEdit(skill)}
                        />
                        <IconButton
                          size="sm"
                          label={`Remove ${skill.name}`}
                          icon={<Trash2 aria-hidden />}
                          onClick={() => onArchive(skill)}
                        />
                      </span>
                    ) : null}
                  </li>
                ))}
            </ul>
          </Panel>
        ))}
      </div>
    </div>
  );
}

/* What jobs need --------------------------------------------------------------------------------- */

function Needs({
  data,
  onAdd,
}: {
  readonly data: SkillsPageDto;
  readonly onAdd: (target: TargetDto) => void;
}) {
  const { run, pending } = useRun();
  if (data.targets.length === 0) {
    return (
      <Panel>
        <Teach
          size="sm"
          icon={ClipboardList}
          title="No areas or shift templates yet"
          why="Add areas in Settings and shift templates on Schedule. Then say here what each one needs, like a Forklift card for Receiving."
          testId="needs-empty"
        />
      </Panel>
    );
  }
  const groups: { readonly title: string; readonly why: string; readonly rows: readonly TargetDto[] }[] = [
    {
      title: 'Areas',
      why: 'Every shift in the area needs it.',
      rows: data.targets.filter((target) => target.type === 'area'),
    },
    {
      title: 'Shift templates',
      why: 'Every shift made from the template needs it. A single shift can ask for more from its own menu on the schedule.',
      rows: data.targets.filter((target) => target.type === 'shift_template'),
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-secondary">
        When someone is put on a shift without what it needs, the schedule warns and asks why. It never
        blocks: sometimes a trainee works next to someone who is cleared.
      </p>
      {groups
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <Panel
            key={group.title}
            title={group.title}
            action={<span className="text-xs text-fg-muted">{group.why}</span>}
            bodyClassName="p-0"
          >
            <ul
              className="divide-y divide-border-subtle"
              data-testid={`needs-${group.title === 'Areas' ? 'areas' : 'templates'}`}
            >
              {group.rows.map((target) => (
                <li
                  key={target.id}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center"
                  data-testid="need-target"
                >
                  <span className="min-w-0 sm:w-56">
                    <span className="block truncate text-sm font-medium text-fg">{target.name}</span>
                    <span className="block text-xs text-fg-secondary">
                      {target.siteName}
                      {target.detail ? ` · ${target.detail}` : ''}
                    </span>
                  </span>
                  <span className="flex flex-1 flex-wrap items-center gap-1.5">
                    {target.needs.length === 0 ? (
                      <span className="text-xs text-fg-muted">Nothing needed</span>
                    ) : null}
                    {target.needs.map((need) => (
                      <span
                        key={need.id}
                        className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-sunken py-0.5 pl-2.5 pr-1 text-xs text-fg"
                        data-testid="need-chip"
                      >
                        {need.certTypeId ? (
                          <BadgeCheck aria-hidden className="size-3.5 text-icon" />
                        ) : (
                          <ListChecks aria-hidden className="size-3.5 text-icon" />
                        )}
                        {need.needs}
                        {data.can.manage ? (
                          <Tooltip content="Take this off">
                            <button
                              type="button"
                              aria-label={`Take ${need.needs} off ${target.name}`}
                              disabled={pending === need.id}
                              onClick={() =>
                                void run(need.id, () => removeRequirementAction({ requirementId: need.id }), {
                                  success: 'Taken off',
                                })
                              }
                              className="rounded-full p-0.5 text-icon hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              <X aria-hidden className="size-3" />
                            </button>
                          </Tooltip>
                        ) : null}
                      </span>
                    ))}
                  </span>
                  {data.can.manage ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      leadingIcon={<Plus aria-hidden />}
                      onClick={() => onAdd(target)}
                      data-testid="add-need"
                    >
                      Add
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </Panel>
        ))}
    </div>
  );
}

/* The page --------------------------------------------------------------------------------------- */

export function SkillsView({
  data,
  tab,
  adding,
}: {
  readonly data: SkillsPageDto;
  readonly tab: string | null;
  readonly adding: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { run, pending } = useRun();
  const current: Tab = (TABS as readonly string[]).includes(tab ?? '') ? (tab as Tab) : 'matrix';
  const [cert, setCert] = useState<CertAsk | null>(null);
  const [card, setCard] = useState<EndingDto | null>(null);
  const [typeEdit, setTypeEdit] = useState<CertTypeEdit | null | 'new'>(
    adding && current === 'types' && data.can.types ? 'new' : null,
  );
  const [skillEdit, setSkillEdit] = useState<SkillEdit | null | 'new'>(
    adding && current === 'skills' && data.can.manage ? 'new' : null,
  );
  const [archiving, setArchiving] = useState<
    { kind: 'type'; item: CertTypeDto } | { kind: 'skill'; item: SkillDto } | null
  >(null);
  const [need, setNeed] = useState<TargetDto | null>(null);
  const setTab = (value: string) => {
    const next = new URLSearchParams(params.toString());
    next.set('tab', value);
    next.delete('add');
    router.replace(`/skills?${next.toString()}`, { scroll: false });
  };
  const typeOptions = data.types.map((type) => ({
    id: type.id,
    name: type.name,
    validMonths: type.validMonths,
    cardRequired: type.cardRequired,
  }));
  const lookAt = data.ending.filter((entry) => entry.status !== 'good').length;
  return (
    <div className="flex flex-col gap-4" data-testid="skills-page">
      {data.sites.length > 1 ? (
        <div className="w-full sm:w-56">
          <Select
            aria-label="Site"
            value={data.siteId ?? 'all'}
            onValueChange={(value) => {
              const next = new URLSearchParams(params.toString());
              if (value === 'all') next.delete('site');
              else next.set('site', value);
              router.push(`/skills?${next.toString()}`);
            }}
            options={[
              { value: 'all', label: 'Every site' },
              ...data.sites.map((site) => ({ value: site.id, label: site.name })),
            ]}
          />
        </div>
      ) : null}
      <Tabs value={current} onValueChange={setTab}>
        <div className="-mx-1 overflow-x-auto px-1">
          <TabsList
            variant="underline"
            aria-label="Skills views"
            className="w-max min-w-full whitespace-nowrap"
          >
            <TabsTrigger value="matrix" icon={<Grid3x3 aria-hidden className="size-4" />}>
              Who can do what
            </TabsTrigger>
            <TabsTrigger
              value="ending"
              count={lookAt}
              icon={<CalendarClock aria-hidden className="size-4" />}
            >
              Ending soon
            </TabsTrigger>
            <TabsTrigger value="types" icon={<BadgeCheck aria-hidden className="size-4" />}>
              Certification types
            </TabsTrigger>
            <TabsTrigger value="skills" icon={<Layers aria-hidden className="size-4" />}>
              Skills list
            </TabsTrigger>
            <TabsTrigger value="needs" icon={<ClipboardList aria-hidden className="size-4" />}>
              What jobs need
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="matrix" className="pt-4">
          <Matrix data={data} onCert={setCert} />
        </TabsContent>
        <TabsContent value="ending" className="pt-4">
          <Ending
            data={data}
            onRenew={(entry) =>
              setCert({
                row: { personId: entry.personId, name: entry.name },
                typeId: entry.typeId,
                editing: null,
              })
            }
            onCard={setCard}
          />
        </TabsContent>
        <TabsContent value="types" className="pt-4">
          <Types
            data={data}
            onAdd={() => setTypeEdit('new')}
            onEdit={(type) => setTypeEdit(type)}
            onArchive={(item) => setArchiving({ kind: 'type', item })}
          />
        </TabsContent>
        <TabsContent value="skills" className="pt-4">
          <SkillsList
            data={data}
            onAdd={() => setSkillEdit('new')}
            onEdit={(skill) => setSkillEdit(skill)}
            onArchive={(item) => setArchiving({ kind: 'skill', item })}
          />
        </TabsContent>
        <TabsContent value="needs" className="pt-4">
          <Needs data={data} onAdd={setNeed} />
        </TabsContent>
      </Tabs>
      {cert ? (
        <CertDialog
          personId={cert.row.personId}
          personName={cert.row.name}
          types={typeOptions}
          today={data.today}
          typeId={cert.typeId}
          editing={cert.editing}
          onClose={() => setCert(null)}
        />
      ) : null}
      {card ? (
        <CardDialog
          certId={card.id}
          title={`${card.name}: ${card.typeName} card copy`}
          hasCard={card.hasCard}
          onClose={() => setCard(null)}
        />
      ) : null}
      {typeEdit ? (
        <CertTypeDialog editing={typeEdit === 'new' ? null : typeEdit} onClose={() => setTypeEdit(null)} />
      ) : null}
      {skillEdit ? (
        <SkillDialog
          editing={skillEdit === 'new' ? null : skillEdit}
          areas={data.areas}
          onClose={() => setSkillEdit(null)}
        />
      ) : null}
      {need ? (
        <RequirementDialog
          target={{ type: need.type, id: need.id, name: need.name }}
          types={data.types}
          skills={data.skills}
          onClose={() => setNeed(null)}
        />
      ) : null}
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => (open ? null : setArchiving(null))}
        destructive
        title={archiving ? `Remove ${archiving.item.name}?` : ''}
        description={
          archiving?.kind === 'type'
            ? 'It leaves the matrix and every place that needs it. Cards people hold stay in their activity.'
            : 'It leaves the matrix and every place that needs it. Levels people had stay in their activity.'
        }
        confirmLabel="Remove"
        loading={pending === 'archive'}
        onConfirm={async () => {
          if (!archiving) return;
          const done = await run(
            'archive',
            () =>
              archiving.kind === 'type'
                ? archiveCertTypeAction({ typeId: archiving.item.id })
                : archiveSkillAction({ skillId: archiving.item.id }),
            { success: 'Removed' },
          );
          if (done) setArchiving(null);
        }}
      />
      {!data.can.manage ? (
        <p className="text-xs text-fg-secondary">You can look. Supervisors change cards and levels.</p>
      ) : null}
    </div>
  );
}
