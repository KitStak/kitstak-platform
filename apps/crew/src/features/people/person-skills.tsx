'use client';
/** The person Skills tab (docs/crew/SPEC.md 6.1 `/people/[id]`): their cards with copies, and their skills and levels. */
import { useState } from 'react';
import { BadgeCheck, Camera, Layers, Pencil, Plus } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import { Badge, Button, IconButton } from '@/components/ui';
import { setSkillLevelAction } from '@/server/actions/skills';
import type { PersonCertDto, PersonSkillsDto } from '@/server/domain/skills-reads';
import { endsText } from '@/lib/certs';
import { formatDate } from '@/lib/dates';
import { CardLink, CertChip, LevelMenu, LevelPips } from '@/features/skills/skill-bits';
import { CardDialog, CertDialog, PersonSkillDialog } from '@/features/skills/skill-dialogs';
import { useRun } from './bits';

export function PersonSkills({ data }: { readonly data: PersonSkillsDto }) {
  const { run } = useRun();
  const [cert, setCert] = useState<{ typeId: string | null; editing: PersonCertDto | null } | null>(null);
  const [card, setCard] = useState<PersonCertDto | null>(null);
  const [adding, setAdding] = useState(false);
  const missingSkills = data.skillOptions.filter(
    (option) => !data.skills.some((skill) => skill.skillId === option.id),
  );
  return (
    <div className="flex flex-col gap-4" data-testid="person-skills">
      <Panel
        title={
          <span className="flex items-center gap-2">
            <BadgeCheck aria-hidden className="size-4 text-icon" />
            Cards
          </span>
        }
        action={
          data.canManage && data.types.length > 0 ? (
            <Button
              size="sm"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => setCert({ typeId: null, editing: null })}
              data-testid="add-card"
            >
              Add a card
            </Button>
          ) : null
        }
        bodyClassName="p-0"
      >
        {data.certs.length === 0 ? (
          <Teach
            size="sm"
            icon={BadgeCheck}
            title={`${data.name} has no cards on file`}
            why={
              data.types.length === 0
                ? 'An admin adds certification types first, like Forklift, on the Skills page.'
                : 'Add a card when they earn one. Crew works out when it ends and warns their supervisor before it does.'
            }
            testId="person-certs-empty"
          />
        ) : (
          <ul className="divide-y divide-border-subtle">
            {data.certs.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center"
                data-testid="person-cert"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">{entry.typeName}</span>
                    <CertChip status={entry.status} expiresOn={entry.expiresOn} />
                    {entry.cardRequired && !entry.hasCard ? (
                      <Badge tone="warning">No card copy yet</Badge>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-xs text-fg-secondary">
                    {entry.earnedOn ? `Earned ${formatDate(entry.earnedOn)}. ` : ''}
                    {endsText(entry.expiresOn, data.today)}.{entry.note ? ` ${entry.note}` : ''}
                  </p>
                  {entry.cardUrl ? (
                    <div className="mt-1">
                      <CardLink url={entry.cardUrl} />
                    </div>
                  ) : entry.hasCard ? (
                    <p className="mt-1 text-xs text-fg-muted">A card copy is on file.</p>
                  ) : null}
                </div>
                {data.canManage ? (
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      leadingIcon={<Camera aria-hidden />}
                      onClick={() => setCard(entry)}
                    >
                      {entry.hasCard ? 'New copy' : 'Add a copy'}
                    </Button>
                    <IconButton
                      size="sm"
                      label={`Change the ${entry.typeName} card`}
                      icon={<Pencil aria-hidden />}
                      onClick={() => setCert({ typeId: entry.typeId, editing: entry })}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel
        title={
          <span className="flex items-center gap-2">
            <Layers aria-hidden className="size-4 text-icon" />
            Skills
          </span>
        }
        action={
          data.canManage && missingSkills.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => setAdding(true)}
              data-testid="add-person-skill"
            >
              Add a skill
            </Button>
          ) : null
        }
        bodyClassName="p-0"
      >
        {data.skills.length === 0 ? (
          <Teach
            size="sm"
            icon={Layers}
            title="No skills yet"
            why={
              data.skillOptions.length === 0
                ? 'Add kits, lines and programs on the Skills page first.'
                : 'Add what they are trained on, with a level from In training to Can train others.'
            }
            testId="person-skills-empty"
          />
        ) : (
          <ul className="divide-y divide-border-subtle">
            {data.skills.map((skill) => (
              <li
                key={skill.skillId}
                className="flex items-center gap-3 px-4 py-2"
                data-testid="person-skill"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{skill.name}</span>
                  <span className="block text-xs text-fg-muted">{skill.kindLabel}</span>
                </span>
                <span className="w-40 shrink-0 sm:w-48">
                  {data.canManage ? (
                    <LevelMenu
                      level={skill.level}
                      label={`${data.name}, ${skill.name}`}
                      onPick={(level) =>
                        void run(
                          `level-${skill.skillId}`,
                          () =>
                            setSkillLevelAction({ personId: data.personId, skillId: skill.skillId, level }),
                          { success: level === null ? 'Skill taken off' : 'Level saved' },
                        )
                      }
                    />
                  ) : (
                    <LevelPips level={skill.level} />
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {cert ? (
        <CertDialog
          personId={data.personId}
          personName={data.name}
          types={data.types}
          today={data.today}
          typeId={cert.typeId}
          editing={cert.editing}
          onClose={() => setCert(null)}
        />
      ) : null}
      {card ? (
        <CardDialog
          certId={card.id}
          title={`${data.name}: ${card.typeName} card copy`}
          hasCard={card.hasCard}
          onClose={() => setCard(null)}
        />
      ) : null}
      {adding ? (
        <PersonSkillDialog
          personId={data.personId}
          personName={data.name}
          options={missingSkills}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </div>
  );
}
