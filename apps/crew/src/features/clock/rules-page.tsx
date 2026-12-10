import 'server-only';
import { Scale } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { listLaborRules } from '@/server/domain/labor-rules';
import { pageFor } from '@/server/page';
import { RulesView } from './rules-view';

/** `/settings/rules` (docs/crew/SPEC.md 6.1): labor rules per site. Admins change them; supervisors read them. */
export async function RulesPage() {
  const { ctx, can, locked, access } = await pageFor('/settings/rules');
  if (locked) return null;
  if (!can('punch:edit')) return <BlockedPage title="Labor rules" role={access.role} />;
  const sites = await listLaborRules(ctx);
  return (
    <Page
      title="Labor rules"
      icon={<Scale aria-hidden className="size-6 text-icon" />}
      subtitle="Overtime, rounding, grace times and break checks, per site. Rounding never goes against the worker."
    >
      <RulesView sites={sites} canEdit={can('rules:manage')} />
    </Page>
  );
}
