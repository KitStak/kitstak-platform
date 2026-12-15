import { Breadcrumbs as Shared, type BreadcrumbsProps } from '@kitstak/ui/primitives/breadcrumbs';
export { type BreadcrumbItem, type BreadcrumbsProps } from '@kitstak/ui/primitives/breadcrumbs';
export function Breadcrumbs(props: BreadcrumbsProps) {
  return <Shared {...props} linkLast />;
}
