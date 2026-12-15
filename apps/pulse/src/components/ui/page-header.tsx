import { PageHeader as Shared, type PageHeaderProps } from '@kitstak/ui/primitives/page-header';
export { type PageHeaderProps, trailTo } from '@kitstak/ui/primitives/page-header';
export function PageHeader(props: PageHeaderProps) {
  return <Shared {...props} parentTrail />;
}
