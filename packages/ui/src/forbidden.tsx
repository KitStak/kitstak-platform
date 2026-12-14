import * as React from 'react';

/** Both shells keep their own destinations and permission-specific guidance. */
export function ForbiddenScreen({
  title,
  children,
  actions,
  icon,
  testId,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
  readonly actions: React.ReactNode;
  readonly icon: React.ReactNode;
  readonly testId?: string;
}) {
  return (
    <section
      aria-label="Access denied"
      data-testid={testId}
      style={{
        display: 'grid',
        placeItems: 'center',
        flex: 1,
        minHeight: '100%',
        padding: '4rem 1rem',
        textAlign: 'center',
      }}
    >
      <div style={{ width: '100%', maxWidth: '30rem', overflowWrap: 'anywhere' }}>
        <div
          aria-hidden="true"
          style={{
            display: 'inline-grid',
            placeItems: 'center',
            width: '3.5rem',
            height: '3.5rem',
            borderRadius: '1rem',
            background: 'var(--warning-subtle)',
            color: 'var(--warning-text)',
          }}
        >
          {icon}
        </div>
        <p
          style={{ marginTop: '1rem', fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}
        >
          Error 403
        </p>
        <h1 style={{ fontSize: '1.25rem', fontWeight: 700, marginTop: '0.25rem' }}>{title}</h1>
        <div style={{ marginTop: '0.5rem', color: 'var(--text-secondary)' }}>{children}</div>
        <div
          style={{
            marginTop: '1.5rem',
            display: 'flex',
            gap: '0.5rem',
            justifyContent: 'center',
            flexWrap: 'wrap',
          }}
        >
          {actions}
        </div>
      </div>
    </section>
  );
}
