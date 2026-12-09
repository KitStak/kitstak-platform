/** My cards and skills on `/me` (docs/crew/SPEC.md 6.1): my certifications and when they end. */
import { BadgeCheck } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import type { PersonCertDto } from '@/server/domain/skills-reads';
import { endsText } from '@/lib/certs';
import { CardLink, CertChip } from '@/features/skills/skill-bits';

export function MyCerts({
  data,
}: {
  readonly data: {
    readonly today: string;
    readonly certs: readonly PersonCertDto[];
    readonly skills: readonly { readonly name: string; readonly level: string }[];
  };
}) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <BadgeCheck aria-hidden className="size-4 text-icon" />
          My cards and skills
        </span>
      }
    >
      <div className="flex flex-col gap-3" data-testid="my-certs">
        {data.certs.length === 0 ? (
          <p className="text-sm text-fg-secondary">
            You have no cards on file. When you earn one, like a forklift card, give a copy to your
            supervisor.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.certs.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg">{entry.typeName}</span>
                <CertChip status={entry.status} expiresOn={entry.expiresOn} />
                {entry.status !== 'good' ? (
                  <span className="text-xs text-fg-secondary">
                    {endsText(entry.expiresOn, data.today)}. Ask your supervisor about the training.
                  </span>
                ) : null}
                {entry.cardUrl ? <CardLink url={entry.cardUrl} /> : null}
              </li>
            ))}
          </ul>
        )}
        {data.skills.length > 0 ? (
          <p className="text-sm text-fg-secondary">
            Trained on: {data.skills.map((skill) => `${skill.name} (${skill.level})`).join(', ')}.
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
