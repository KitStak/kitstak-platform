/**
 * F-55: a failed Shopify token request (bad Client ID / Secret, app not installed) answered with
 * Shopify's HTML error page must not reach the operator. The Connect / Edit store dialog shows one
 * plain sentence; the raw page goes to the server log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channelSettingsSchema } from '@/lib/domain-types';
import type * as schema from '@/server/db/schema';
import { ChannelApiError, fetchJson } from '@/server/integrations/channel-adapter';
import { SHOPIFY_CREDENTIALS_REFUSED, shopifyAdapter } from '@/server/integrations/shopify';
import { validateConnection } from '@/server/repositories/channels';
import { createWorld, type World } from '../foundation/domain/fixtures';

const HTML =
  '<!DOCTYPE html><html><head><title>Oauth error invalid_request</title></head><body><h1>Oauth error invalid_request: The client_id is invalid</h1></body></html>';

let w: World;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  w = await createWorld();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(HTML, {
          status: 400,
          statusText: 'Bad Request',
          headers: { 'content-type': 'text/html' },
        }),
    ),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  warn.mockRestore();
  await w.close();
});

function row(): typeof schema.channelConnections.$inferSelect {
  return {
    id: 'conn-1',
    provider: 'shopify',
    storeName: 'w2raum-8j',
    clientId: w.clientId,
    distribution: 'Custom App',
    authMethod: 'Client ID & Secret',
    apiVersion: 'Rest API',
    credentialsEnc: 'stored',
    isActive: true,
    settings: channelSettingsSchema.parse({}),
  } as unknown as typeof schema.channelConnections.$inferSelect;
}

describe('F-55: Shopify token request errors', () => {
  it('never puts an HTML error page in an error message', async () => {
    const error = await fetchJson('https://w2raum-8j.myshopify.com/admin/oauth/access_token').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ChannelApiError);
    expect((error as Error).message).not.toMatch(/<!DOCTYPE|<html/i);
    expect((error as ChannelApiError).status).toBe(400);
    expect(warn).toHaveBeenCalled();
  });

  it('turns a refused token request into one plain sentence', async () => {
    const error = await shopifyAdapter
      .validate({
        connection: row(),
        credentials: { clientId: 'bad', clientSecret: 'bad' },
        now: new Date(),
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChannelApiError);
    expect((error as ChannelApiError).message).toBe(SHOPIFY_CREDENTIALS_REFUSED);
    expect((error as ChannelApiError).status).toBe(401);
  });

  it('shows the plain sentence in the Connect store dialog and logs the raw reply', async () => {
    const error: unknown = await validateConnection(w.db, row(), {
      clientId: 'bad',
      clientSecret: 'bad',
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
    expect(text).toContain(
      'Shopify refused the app credentials. Check the Client ID and Secret and that the app is installed on the store.',
    );
    expect(text).not.toMatch(/DOCTYPE|<html|Couldn't validate the store: 400/);
    const logged = warn.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
    expect(logged).toContain('Oauth error invalid_request');
  });
});
