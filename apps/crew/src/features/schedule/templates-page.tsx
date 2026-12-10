import 'server-only';
import { LayoutTemplate } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { listSitesWithAreas } from '@/server/domain/sites';
import { listTemplates } from '@/server/domain/templates';
import { siteInScope } from '@/server/domain/people';
import { pageFor } from '@/server/page';
import { TemplatesView } from './templates-view';
import { readTargetNeeds } from '@/server/domain/skills-reads';

/** `/schedule/templates` (docs/crew/SPEC.md 6.1): shift templates per site. */
export async function TemplatesPage() {
  const { ctx, can, locked, access } = await pageFor('/schedule/templates');
  if (locked) return null;
  if (!can('schedule:draft')) return <BlockedPage title="Shift templates" role={access.role} />;
  const [sites, templates] = await Promise.all([listSitesWithAreas(ctx), listTemplates(ctx)]);
  const mine = sites.filter((site) => siteInScope(access, site.id));
  const needs = await readTargetNeeds(
    ctx,
    templates.map((template) => template.id),
  );
  return (
    <Page
      title="Shift templates"
      icon={<LayoutTemplate aria-hidden className="size-6 text-icon" />}
      subtitle="Your usual shifts, like First 6:00 AM to 2:30 PM. The schedule is built from them."
    >
      <TemplatesView
        sites={mine.map((site) => ({
          id: site.id,
          name: site.name,
          code: site.code,
          areas: site.areas.map((area) => ({ value: area.id, label: area.name })),
        }))}
        templates={templates}
        canEdit={can('schedule:draft')}
        needs={needs}
        canEditNeeds={can('skills:manage')}
      />
    </Page>
  );
}
