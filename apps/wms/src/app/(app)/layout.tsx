import { AuthedShell } from '@/components/layout/authed-shell';

/**
 * The shell gates on the session (cookies) and redirects to /login, so the layout is
 * allowed to block; pages beneath can still opt into `instant = true` individually.
 */
export const instant = false;

export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <AuthedShell>{children}</AuthedShell>;
}
