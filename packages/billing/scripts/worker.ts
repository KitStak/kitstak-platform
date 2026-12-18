/** Dedicated process entry point. Never import this module in a product app. */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createPgDb, createPgPool } from '@kitstak/db/client-pg';
import { requestOrg, scopePool } from '@kitstak/db/request-pool';
import { createStripeGateway } from '../src/gateway/stripe';
import { createBillingRuntime } from '../src/server/runtime';
import { createWorker, maxBody } from '../src/worker/handler';
import { workerConfig, workerSessions } from '../src/worker/session';

const alert = (code: string) => console.error(JSON.stringify({ code }));
async function main() {
  // The standalone process must use the same production policy for Stripe and mail.
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' };
  const config = workerConfig(env);
  const options = {
    trustedCa: readFileSync(config.ca, 'utf8'),
    max: 5,
    statementTimeoutMs: 10000,
    onIdleClientError: () => alert('billing.pool.error'),
  };
  if (!options.trustedCa.trim()) throw Error('CA required');
  const dispatch = createPgPool(config.dispatch, { ...options, applicationName: 'billing-dispatch' });
  const scoped = createPgPool(config.scoped, { ...options, applicationName: 'billing-tenant' });
  const close = () => Promise.all([dispatch.end(), scoped.end()]);
  try {
    const db = createPgDb(scopePool(scoped, config.scoped, () => requestOrg()));
    const rt = createBillingRuntime({
      db,
      env,
      portalUrl: config.portalUrl,
      stripe: createStripeGateway,
    });
    if (rt.mode !== 'stripe_test' && rt.mode !== 'live') throw Error('Configured Stripe gateway required');
    const handler = createWorker({ rt, env, useSession: workerSessions(dispatch), alert });
    const check = await scoped.query(
      "select session_user=current_user and current_user='kitstak_portal' and not has_schema_privilege(current_user,'kitstak_billing_worker','usage') as ok",
    );
    if (check.rows[0]?.ok !== true) throw Error('Unexpected tenant authority');
    await workerSessions(dispatch)(false, (db) =>
      db.query("select kitstak_billing_worker.event_work('alerts','null')"),
    );
    const server = createServer(
      { maxHeaderSize: 8192, requestTimeout: 15000, headersTimeout: 10000 },
      async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
          const path = req.url;
          if (path !== '/api/billing/jobs/tick' && path !== '/api/billing/webhooks/stripe') {
            res.writeHead(404).end();
            return;
          }
          if (req.method !== 'GET' && req.method !== 'POST') {
            res.writeHead(405).end();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const part of req) {
            size += part.length;
            if (size > maxBody) {
              res.writeHead(413).end();
              return;
            }
            chunks.push(part);
          }
          const response = await handler(
            new Request('https://worker.invalid' + path, {
              method: req.method,
              headers: {
                authorization: req.headers.authorization ?? '',
                'stripe-signature': String(req.headers['stripe-signature'] ?? ''),
              },
              ...(req.method === 'POST' ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
            }),
          );
          res.setHeader('Content-Type', 'application/json');
          res.writeHead(response.status).end(await response.text());
        } catch {
          alert('billing.request.error');
          res.writeHead(503).end();
        }
      },
    );
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      server.close(() => {
        void close()
          .then(() => console.log('Billing worker drained'))
          .catch(() => {
            process.exitCode = 1;
          });
      });
    };
    server.once('error', () => {
      alert('billing.listener.error');
      process.exitCode = 1;
      shutdown();
    });
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    server.listen(config.port, '127.0.0.1', () => console.log('Billing worker ready'));
  } catch {
    await close();
    throw Error('Worker startup failed');
  }
}
void main().catch(() => {
  alert('billing.startup.refused');
  process.exitCode = 1;
});
