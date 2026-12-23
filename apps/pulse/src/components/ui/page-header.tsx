import { PageHeader as SharedPageHeader, type PageHeaderProps } from '@kitstak/ui/primitives/page-header';
import type { BreadcrumbItem } from './breadcrumbs';

export type { PageHeaderProps };

/** The trail to the parent list: a last step that says the title again is left out (UI-NOISE.md rule 1). */
export function trailTo(
  title: string,
  breadcrumbs: readonly BreadcrumbItem[] | undefined,
): readonly BreadcrumbItem[] {
  if (!breadcrumbs) return [];
  const last = breadcrumbs[breadcrumbs.length - 1];
  return last?.label === title ? breadcrumbs.slice(0, -1) : breadcrumbs;
}

/** The shared page header, with Pulse's shorter trail. */
export function PageHeader(props: PageHeaderProps) {
  return <SharedPageHeader {...props} breadcrumbs={trailTo(props.title, props.breadcrumbs)} />;
}
