/** The Projects agent endpoint: one POST per allowlisted action (docs/integration/AGENT_WRITE_API.md). */
import { AppApi, type TokenInfo } from './app-api.js';

export interface Named {
  readonly id: string;
  readonly name: string;
}

export interface Person extends Named {
  readonly email: string;
}

export interface ProjectInfo extends Named {
  readonly key: string;
  readonly status: string;
  readonly statuses: readonly (Named & { readonly category: string; readonly isDefault: boolean })[];
  readonly sections: readonly Named[];
  readonly labels: readonly Named[];
  readonly milestones: readonly Named[];
  readonly customFields: readonly (Named & { readonly type: string })[];
}

export interface TaskInfo {
  readonly id: string;
  readonly projectId: string;
  readonly projectKey: string;
  readonly key: string;
  readonly title: string;
  readonly statusId: string;
}

export interface VariantInfo extends Named {
  readonly key: string;
  readonly sku: string | null;
  readonly status: string;
  readonly version: number;
}

export interface ProgramOverview {
  readonly program: Named & { readonly key: string; readonly status: string };
  readonly attributes: readonly unknown[];
  readonly variants: readonly VariantInfo[];
  readonly priceCard: readonly unknown[];
  readonly oneTime: readonly unknown[];
  readonly schedules: readonly unknown[];
}

export class ProjectsApi extends AppApi {
  constructor(baseUrl: string, token: string, fetcher?: typeof fetch) {
    super('KitStak Projects', baseUrl, token, fetcher);
  }

  info(): Promise<TokenInfo> {
    return this.send({ method: 'GET', path: '/api/v1/agent', dryRun: null });
  }

  read<T>(action: string, input: unknown = {}): Promise<T> {
    return this.send({ method: 'POST', path: `/api/v1/agent/${action}`, body: input, dryRun: null });
  }

  write<T>(action: string, input: unknown, dryRun: boolean): Promise<T> {
    return this.send({ method: 'POST', path: `/api/v1/agent/${action}`, body: input, dryRun });
  }

  project(key: string): Promise<ProjectInfo> {
    return this.read('projects.get', { key });
  }

  task(key: string): Promise<TaskInfo> {
    return this.read('tasks.get', { key });
  }

  people(): Promise<Person[]> {
    return this.read('people.list');
  }

  program(key: string): Promise<ProgramOverview> {
    return this.read('programs.get', { key });
  }
}
