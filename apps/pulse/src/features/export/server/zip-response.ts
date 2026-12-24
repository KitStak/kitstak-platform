/** A zip file download, streamed. Never cached, always saved as a file. */
import 'server-only';
import { NextResponse } from 'next/server';

export function zipResponse(fileName: string, body: ReadableStream<Uint8Array>): NextResponse {
  const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'export.zip';
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${safe}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
