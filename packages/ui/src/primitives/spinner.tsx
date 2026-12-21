import { SpinnerGraphic, type SpinnerProps } from '../spinner';
import { cn } from './cn';

export type { SpinnerProps, SpinnerSize } from '../spinner';

export function Spinner({ className, ...props }: SpinnerProps) {
  return <SpinnerGraphic {...props} className={cn('inline-flex shrink-0', className)} />;
}
