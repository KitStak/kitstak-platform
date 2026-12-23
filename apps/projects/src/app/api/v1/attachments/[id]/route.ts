/**
 * Attachment download/preview. Access is checked on every read. The documents service owns the
 * headers: pictures, PDF, video and sound are shown in place, everything else downloads.
 */
import { downloadHeaders } from '@kitstak/documents';
import { runRequest } from '@kitstak/db/request-pool';
import { NextResponse } from 'next/server';
import { readAttachment, toDomainContext } from '@/server/domain';
import { errorResponse } from '@/server/http/api';
import { DomainError } from '@/server/errors';
import { auditDenied, getApiContext } from '@/server/session';

/** The service's policy, plus what a picture or video opened in its own tab needs to draw itself. */
const VIEW_POLICY =
  "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";

export const GET = runRequest(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  let verified: Parameters<typeof auditDenied>[0] | null = null;
  try {
    const context = await getApiContext(request);
    verified = context;
    if (!context) throw new DomainError('UNAUTHENTICATED', 'Sign in to KitStak to open this file.');
    const { id } = await params;
    const file = await readAttachment(toDomainContext(context), id);
    if (file.redirectUrl) return NextResponse.redirect(file.redirectUrl, 302);
    const inline = new URL(request.url).searchParams.get('download') !== '1';
    return new NextResponse(new Uint8Array(file.bytes ?? []), {
      headers: { ...downloadHeaders(file, { inline }), 'Content-Security-Policy': VIEW_POLICY },
    });
  } catch (error) {
    const response = errorResponse(error);
    if (verified && response.status === 403) await auditDenied(verified);
    return response;
  }
});
