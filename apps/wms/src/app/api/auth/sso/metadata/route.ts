/** `GET /api/auth/sso/metadata` — SAML 2.0 service-provider metadata (entity ID, ACS URL) for the identity provider. */
import { fileResponse } from '@kitstak/auth/route-responses';
import { defineRoute } from '@/server/api/define-route';
import { samlMetadataXml } from '@/server/repositories/apps-sso';

export const GET = defineRoute({
  permission: 'public',
  auth: 'public',
  handler: ({ request }) =>
    fileResponse({
      fileName: 'kitstak-sp-metadata.xml',
      contentType: 'application/samlmetadata+xml; charset=utf-8',
      body: samlMetadataXml(new URL(request.url).origin),
      inline: true,
    }),
});
