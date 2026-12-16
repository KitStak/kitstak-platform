/** PR-10. Only these platform token entry points exist. A listed permission
 * is an upper bound on a particular action, never a grant to its caller. */
import { CREW_TOKEN_ACTIONS } from './apps/crew-token';
import { LEDGER_TOKEN_ACTIONS } from './apps/ledger-token';
import { PROJECTS_TOKEN_ACTIONS } from './apps/projects-token';
import { PULSE_TOKEN_ACTIONS } from './apps/pulse-token';
import { NAMES } from './apps/crm';
import type { Risk } from './types';

export const CRM_TOKEN_SCOPES = {
  'crm:read': ['org:read', 'workspace:read', 'board:read', 'item:read', 'update:read', 'member:read'],
  'crm:write': ['board:create', 'board:write', 'item:write', 'update:write'],
} as const;

type Level = 'read' | 'write';
type Action = { readonly level: Level; readonly permissions: readonly string[] };
const agents: Readonly<Record<string, Readonly<Record<string, Action>>>> = {
  crew: CREW_TOKEN_ACTIONS,
  ledger: LEDGER_TOKEN_ACTIONS,
  projects: PROJECTS_TOKEN_ACTIONS,
  pulse: PULSE_TOKEN_ACTIONS,
};

/** The endpoint still checks the token's scope, current owner, plan and domain rules. */
export function registeredAction(app: string, name: string, level: Level): boolean {
  const actions = Object.hasOwn(agents, app) ? agents[app] : undefined;
  return !!actions && Object.hasOwn(actions, name) && actions[name]?.level === level;
}

export type TokenRequest = {
  readonly app: string;
  readonly level: Level;
  readonly action?: string;
};

const crmIds = {
  read: CRM_TOKEN_SCOPES['crm:read'].map((key) => NAMES[key]!),
  write: CRM_TOKEN_SCOPES['crm:write'].map((key) => NAMES[key]!),
};

/** Call with the route's own level and resolved action, never client-supplied permissions. */
export function tokenPermissions(request: TokenRequest): readonly string[] {
  const { app, level, action } = request;
  if (level !== 'read' && level !== 'write') return [];
  if (app === 'crm' && action === undefined) return [...crmIds[level]];
  if (!action || !registeredAction(app, action, level)) return [];
  return [...agents[app]![action]!.permissions];
}

export interface TokenPolicy {
  readonly token: 'never' | 'read' | 'write' | 'actions';
  /** App-qualified names because multiple apps use the same action names. */
  readonly tokenActions: readonly string[];
}

const references = new Map<string, { names: string[]; read: boolean }>();
for (const [app, actions] of Object.entries(agents)) {
  for (const [name, action] of Object.entries(actions)) {
    for (const id of action.permissions) {
      const ref = references.get(id) ?? { names: [], read: false };
      ref.names.push(app + '.' + name);
      ref.read ||= action.level === 'read';
      references.set(id, ref);
    }
  }
}

export function tokenPolicy(id: string, risk: Risk): TokenPolicy {
  const ref = references.get(id);
  const tokenActions = ref?.names ?? [];
  if (risk === 'H') return { token: ref ? 'actions' : 'never', tokenActions };
  if (ref?.read || crmIds.read.includes(id)) return { token: 'read', tokenActions };
  if (ref || crmIds.write.includes(id)) return { token: 'write', tokenActions };
  return { token: 'never', tokenActions };
}
