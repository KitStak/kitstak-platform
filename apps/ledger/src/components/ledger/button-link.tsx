'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { buttonVariants, type ButtonSize, type ButtonVariant } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';

/** A link that looks like a Button. Use it when the action is "go to a page" (works without JavaScript, opens in a new tab). */
export function ButtonLink({
  href,
  children,
  variant = 'primary',
  size = 'md',
  icon,
  className,
  testId,
  file = false,
}: {
  readonly href: string;
  readonly children: ReactNode;
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly icon?: ReactNode;
  readonly className?: string;
  readonly testId?: string;
  /**
   * The href is a file from an API route (a PDF), not a page: a plain link. A Next Link would prefetch
   * it, rendering the whole PDF on every page view (and keeping the request open while it renders).
   */
  readonly file?: boolean;
}) {
  const look = cn(buttonVariants({ variant, size }), 'no-underline', className);
  if (file) {
    return (
      <a href={href} data-testid={testId} className={look}>
        {icon}
        {children}
      </a>
    );
  }
  return (
    <Link href={href} data-testid={testId} className={look}>
      {icon}
      {children}
    </Link>
  );
}
