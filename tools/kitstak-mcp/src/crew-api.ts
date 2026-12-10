/** Crew's agent endpoint, and the names and numbers people use for Crew records. */
import { AgentApi } from './agent-api.js';
import { codedOf } from './pulse-values.js';
import { Refusal } from './write-run.js';

export interface CrewArea {
  readonly id: string;
  readonly siteId: string;
  readonly code: string;
  readonly name: string;
  readonly position: number;
  readonly peopleCount: number;
}

export interface CrewSite {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly timezone: string;
  readonly isDefault: boolean;
  readonly weekStart: number;
  readonly version: number;
  readonly peopleCount: number;
  readonly areas: readonly CrewArea[];
}

export interface CrewLaborClass {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  readonly isDefault: boolean;
  readonly fromPulse: boolean;
  readonly peopleCount: number;
}

export interface CrewAgency {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly kinds: readonly string[];
  readonly activePeople: number;
}

export interface CrewTemplate {
  readonly id: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly areaName: string | null;
  readonly code: string;
  readonly name: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly unpaidBreakMinutes: number;
  readonly paidBreakMinutes: number;
  readonly weekdays: readonly number[];
  readonly defaultHeadcount: number;
}

export interface CrewPerson {
  readonly id: string;
  readonly number: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly preferredName: string | null;
  readonly kind: string;
  readonly status: string;
  readonly homeSiteId: string;
  readonly homeSiteName: string | null;
  readonly usualAreaName: string | null;
  readonly laborClassName: string | null;
  readonly leadName: string | null;
  readonly agencyName: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  /** Only on one person (`people.get`). */
  readonly version?: number;
  readonly agencyRef?: string | null;
  readonly language?: string;
}

export class CrewApi extends AgentApi {
  constructor(baseUrl: string, token: string, fetcher?: typeof fetch) {
    super('KitStak Crew', baseUrl, token, fetcher);
  }
}

/** Records looked up by one tool call: each list is read once, and only when something names it. */
export class CrewLookup {
  private readonly lists = new Map<string, Promise<unknown>>();

  constructor(private readonly api: CrewApi) {}

  private list<T>(action: string): Promise<readonly T[]> {
    let found = this.lists.get(action);
    if (!found) {
      found = this.api.read<readonly T[]>(action);
      this.lists.set(action, found);
    }
    return found as Promise<readonly T[]>;
  }

  sites = () => this.list<CrewSite>('sites.list');
  laborClasses = () => this.list<CrewLaborClass>('labor_classes.list');
  agencies = () => this.list<CrewAgency>('agencies.list');
  templates = () => this.list<CrewTemplate>('templates.list');

  async site(wanted: string): Promise<CrewSite> {
    return codedOf('site', await this.sites(), wanted);
  }
  async laborClass(wanted: string): Promise<CrewLaborClass> {
    return codedOf('labor class', await this.laborClasses(), wanted);
  }
  async agency(wanted: string): Promise<CrewAgency> {
    return codedOf(
      'agency',
      (await this.agencies()).map((agency) => ({ ...agency, code: null })),
      wanted,
    );
  }
  async area(siteId: string, wanted: string): Promise<CrewArea> {
    const site = (await this.sites()).find((entry) => entry.id === siteId);
    return codedOf(`area at ${site?.name ?? 'that site'}`, site?.areas ?? [], wanted);
  }
  async template(siteId: string, wanted: string): Promise<CrewTemplate> {
    return codedOf(
      'shift template at that site',
      (await this.templates()).filter((template) => template.siteId === siteId),
      wanted,
    );
  }

  /** The person with this number, as a list row. Never by name: two people can share one. */
  async person(number: string): Promise<CrewPerson> {
    const [match] = await this.api.read<readonly CrewPerson[]>('people.list', { number, status: 'all' });
    if (!match) throw new Refusal(`No person has the number "${number}" in Crew.`);
    return match;
  }
}
