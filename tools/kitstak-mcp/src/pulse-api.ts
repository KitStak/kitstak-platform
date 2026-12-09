/** The Pulse agent endpoint: one POST per allowlisted action (docs/integration/AGENT_WRITE_API.md section 11). */
import { AgentApi } from './agent-api.js';

/** A record people call by a code or a name. */
export interface Coded {
  readonly id: string;
  readonly code: string | null;
  readonly name: string;
  readonly version?: number;
}

export interface ItemInfo {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly uom: string;
  readonly unitCost: string | null;
  readonly clientId: string | null;
  readonly version: number;
}

export interface PlanInfo {
  readonly units: string;
  readonly revenueCents: number | null;
  readonly laborHours: string;
  readonly laborCents: number | null;
  readonly setupHours: string;
  readonly setupCents: number | null;
  readonly materialCents: number | null;
  readonly otherCents: number | null;
  readonly version: number;
  readonly note: string | null;
  readonly lines: readonly unknown[];
}

export interface JobInfo {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly clientName: string;
  readonly jobTypeName: string;
  readonly siteName: string;
  readonly status: string;
  readonly pricingModel: string;
  readonly unitLabel: string;
  readonly plannedUnits: string;
  readonly unitPrice: string | null;
  readonly fixedPriceCents: number | null;
  readonly billRateCents: number | null;
  readonly startDate: string | null;
  readonly dueDate: string | null;
  readonly completedDate: string | null;
  readonly poNumber: string | null;
  readonly description: string | null;
  readonly pinnedNote: string | null;
  readonly archivedAt: string | null;
  readonly version: number;
  readonly quote?: PlanInfo | null;
  readonly budget?: PlanInfo | null;
  readonly program?: unknown;
  readonly prices?: readonly {
    readonly effectiveFrom: string;
    readonly unitPrice: string | null;
    readonly billRateCents: number | null;
    readonly materialCostPerUnit: string | null;
  }[];
  readonly stats?: Readonly<Record<string, unknown>>;
}

export interface RateInfo {
  readonly id: string;
  readonly laborClassId: string;
  readonly siteId: string | null;
  readonly effectiveFrom: string;
  readonly wageCents: number | null;
  readonly payrollTaxBp: number | null;
  readonly benefitsBp: number | null;
  readonly otherBurdenBp: number | null;
  readonly overheadPerHourCents: number | null;
  readonly overtimeMultiplier: string;
  readonly loadedRateCents: number | null;
  readonly billRateCents: number | null;
  readonly version: number;
}

export interface ImportInfo {
  readonly id: string;
  readonly stream: string;
  readonly fileName: string | null;
  readonly status: string;
  readonly headers: readonly string[];
  readonly mapping: readonly (string | null)[];
  readonly totalRows: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly willCreate: readonly unknown[];
  readonly missingLaborClasses: readonly string[];
  readonly problems: readonly string[];
  readonly undoUntil: string | null;
  readonly undoLeft: number;
}

export class PulseApi extends AgentApi {
  constructor(baseUrl: string, token: string, fetcher?: typeof fetch) {
    super('KitStak Pulse', baseUrl, token, fetcher);
  }

  job(number: string): Promise<JobInfo> {
    return this.read('jobs.get', { job: number });
  }
}
