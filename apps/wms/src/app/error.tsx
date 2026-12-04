'use client';

import { ErrorView } from '@/components/layout/error-view';

/**
 * Errors thrown by the (app) layout itself land here (a segment's own error.tsx never catches
 * its layout), e.g. a session check that could not reach the database. The person stays signed
 * in and can try again, instead of losing the whole document to global-error.
 */
export default function RootError({ error, retry }: { readonly error: unknown; readonly retry: () => void }) {
  return <ErrorView error={error} retry={retry} />;
}
