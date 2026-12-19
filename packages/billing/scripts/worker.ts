/** Dedicated process entry point. Never import this module in a product app. */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import Stripe from 'stripe';
import { createPgDb, createPgPool } from '@kitstak/db/client-pg';
import { requestOrg, scopePool } from '@kitstak/db/request-pool';
import { createStripeGateway } from '../src/gateway/stripe';
import { createBillingRuntime } from '../src/server/runtime';
import { createWorker, maxBody } from '../src/worker/handler';
import { stripeWorkerFetch, workerConfig, workerSessions } from '../src/worker/session';

const alert = (code: string) => console.error(JSON.stringify({ code }));
async function main() {
  const verifyOnly = process.argv[2] === '--verify-cutover';
  if (process.argv.length !== (verifyOnly ? 3 : 2)) throw Error('Unknown worker command');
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
      stripe: (config) => {
        if (!config.stripeSecretKey) throw Error('Stripe key required');
        const client = new Stripe(config.stripeSecretKey, {
          timeout: 8_000,
          maxNetworkRetries: 0,
          httpClient: Stripe.createFetchHttpClient(stripeWorkerFetch),
        });
        return createStripeGateway(config, { client });
      },
    });
    if (rt.mode !== 'stripe_test' && rt.mode !== 'live') throw Error('Configured Stripe gateway required');
    const stopping = new AbortController();
    const handler = createWorker({ rt, env, useSession: workerSessions(dispatch, stopping.signal), alert });
    const check = await scoped.query(
      "select session_user=current_user and current_user='kitstak_portal' and not has_schema_privilege(current_user,'kitstak_billing_worker','usage') as ok",
    );
    if (check.rows[0]?.ok !== true) throw Error('Unexpected tenant authority');
    await workerSessions(dispatch)(false, (db) =>
      db.query("select kitstak_billing_worker.event_work('alerts','null')"),
    );
    if (verifyOnly) {
      const check = await workerSessions(dispatch)(false, (db) =>
        db.query(
          "select kitstak_billing_worker.event_work('ready','null') as state,kitstak_billing_worker.event_work('alerts','null') as alerts",
        ),
      );
      if (check.rows[0]?.state !== 'ready' || check.rows[0]?.alerts !== '0')
        throw Error('Healthy tick required');
      await close();
      console.log('Worker consumer confirmed with a recent successful tick and no quarantine alerts.');
      return;
    }
    let activeRequests = 0;
    let idle: (() => void) | undefined;
    const server = createServer(
      { maxHeaderSize: 8192, requestTimeout: 15000, headersTimeout: 10000 },
      async (req, res) => {
        activeRequests++;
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
          if (!res.headersSent && !res.destroyed) res.writeHead(503).end();
        } finally {
          activeRequests--;
          if (!activeRequests) idle?.();
        }
      },
    );
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      const cancel = setTimeout(() => {
        alert('billing.drain.cancelling');
        stopping.abort(Error('Worker shutdown'));
        server.closeAllConnections();
      }, 60_000);
      const watchdog = setTimeout(() => {
        alert('billing.drain.unconfirmed');
        process.exit(1);
      }, 75_000);
      server.close(() => {
        // A peer may have closed its socket while the handler still owns work.
        const drained = activeRequests
          ? new Promise<void>((resolve) => {
              idle = resolve;
            })
          : Promise.resolve();
        void drained
          .then(close)
          .then(() => {
            if (stopping.signal.aborted) {
              alert('billing.drain.unconfirmed');
              process.exitCode = 1;
            } else console.log('Billing worker drained');
          })
          .catch(() => {
            process.exitCode = 1;
          })
          .finally(() => {
            clearTimeout(cancel);
            clearTimeout(watchdog);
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
