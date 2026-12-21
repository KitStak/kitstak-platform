import { SpinnerGraphic, type SpinnerProps } from '@kitstak/ui/spinner';
import { cn } from './cn';

export type { SpinnerProps, SpinnerSize } from '@kitstak/ui/spinner';

export function Spinner({ className, ...props }: SpinnerProps) {
  return <SpinnerGraphic {...props} className={cn('inline-flex shrink-0', className)} />;
}
