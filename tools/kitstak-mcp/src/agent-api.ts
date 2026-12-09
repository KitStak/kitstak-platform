/** The agent endpoint of an app: one POST per allowlisted action (docs/integration/AGENT_WRITE_API.md sections 3, 11 and 12). */
import { AppApi, type TokenInfo } from './app-api.js';

/** A file check or save can take an app minutes. The apps themselves stop at 300 seconds. */
const IMPORT_TIMEOUT_MS = 290_000;

export class AgentApi extends AppApi {
  info(): Promise<TokenInfo> {
    return this.send({ method: 'GET', path: '/api/v1/agent', dryRun: null });
  }

  read<T>(action: string, input: unknown = {}): Promise<T> {
    return this.send({ method: 'POST', path: `/api/v1/agent/${action}`, body: input, dryRun: null });
  }

  write<T>(action: string, input: unknown, dryRun: boolean): Promise<T> {
    const slow = action.startsWith('imports.');
    return this.send({
      method: 'POST',
      path: `/api/v1/agent/${action}`,
      body: input,
      dryRun,
      ...(slow && { timeoutMs: IMPORT_TIMEOUT_MS }),
    });
  }
}
