/**
 * The shared workflow engine (CORE-15), on `core.workflow_definitions` and `core.workflow_runs`
 * (packages/db/drizzle/0069_workflow.sql).
 *
 * A rule ("definition") belongs to one app in one organization: when something of `kind` happens
 * to a record, and the record's facts meet the rule's conditions, the rule's actions run. This
 * package owns what must be the same everywhere: how a rule is stored, how conditions are read,
 * that a rule meets a record at most once when the app asks for that, that rules cannot set each
 * other off without end, and the log of what ran.
 *
 * What stays in the app: noticing that something happened, building the facts, the actions
 * themselves (handlers the app passes in), who may make or change a rule, what a rule may reach,
 * and every word on the screen.
 *
 * Tenancy: every statement here names the organization and the app. The caller passes its own
 * database handle (the bridge rule), so a guarded app runs these statements under its own role
 * and row level security. This package checks no permission: the caller does, before it calls.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  MATCH_MODES,
  evaluateConditions,
  parseConditions,
  type ConditionNode,
  type Facts,
  type MatchMode,
} from './conditions';

export * from './conditions';
export {
  parseDateSpec,
  resolveDateRange,
  serializeDateSpec,
  type DateRange,
  type DateSpec,
} from './date-spec';

/** The apps that own rules: the licensable apps (`MODULES` in `@kitstak/entitlements`). */
export const WORKFLOW_APPS = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type WorkflowApp = (typeof WORKFLOW_APPS)[number];

/** Any drizzle database or transaction handle. */
export interface WorkflowExecutor {
  execute(query: SQL): PromiseLike<unknown>;
}

/** A handle that can also open a transaction (a savepoint, when it is one already). */
export interface WorkflowDb extends WorkflowExecutor {
  // drizzle hands the callback its own transaction type, which differs per driver; the engine
  // passes it on as the handle it was given.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction<T>(fn: (tx: any) => Promise<T>): Promise<T>;
}

/** Whose rules a statement touches: one app in one organization. */
export interface WorkflowOwner {
  readonly orgId: string;
  readonly app: WorkflowApp;
}

/** A record of the app: the one a rule belongs to, or the one a rule met. */
export interface WorkflowRecord {
  readonly type: string;
  readonly id: string;
}

export interface WorkflowAction {
  readonly type: string;
  readonly params: Record<string, unknown>;
}

export interface WorkflowDefinition {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  /** The record the rule belongs to; null for a rule of the whole organization. */
  readonly scope: WorkflowRecord | null;
  readonly match: MatchMode;
  readonly conditions: readonly ConditionNode[];
  readonly actions: readonly WorkflowAction[];
  readonly config: Record<string, unknown>;
  readonly enabled: boolean;
  readonly sequence: number;
  readonly stopProcessing: boolean;
  readonly version: number;
  readonly since: Date;
  readonly lastCheckedAt: Date | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt: Date | null;
}

export interface WorkflowDefinitionInput {
  readonly kind: string;
  readonly name: string;
  readonly scope?: WorkflowRecord | null;
  readonly match?: MatchMode;
  readonly conditions?: unknown;
  readonly actions?: unknown;
  readonly config?: Record<string, unknown>;
  readonly enabled?: boolean;
  readonly sequence?: number;
  readonly stopProcessing?: boolean;
  readonly since?: Date;
  readonly createdBy?: string | null;
}

export type WorkflowDefinitionPatch = Partial<
  Pick<
    WorkflowDefinitionInput,
    'name' | 'match' | 'conditions' | 'actions' | 'config' | 'enabled' | 'sequence' | 'stopProcessing'
  >
>;

export const RUN_STATUSES = ['claimed', 'done', 'skipped', 'failed', 'no_match'] as const;
export type WorkflowRunStatus = (typeof RUN_STATUSES)[number];
export type WorkflowRunOutcome = Exclude<WorkflowRunStatus, 'claimed'>;

export interface WorkflowRun {
  readonly id: string;
  readonly definitionId: string;
  readonly subject: WorkflowRecord;
  readonly subjectTitle: string | null;
  readonly dedupeKey: string | null;
  readonly status: WorkflowRunStatus;
  readonly message: string;
  readonly result: Record<string, unknown>;
  readonly depth: number;
  readonly actorId: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
}

/** A caller passed something this engine never stores. A bug in the caller, or input the app did not check. */
export class WorkflowInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowInputError';
  }
}

export const MAX_ACTIONS = 25;
export const MAX_DEPTH = 16;
export const DEFAULT_MAX_DEPTH = 3;
export const DEFAULT_MAX_RUNS = 25;
const MAX_JSON_BYTES = 65_536;
const MAX_IDS = 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[a-z][a-z0-9_]{0,59}$/;

export const isWorkflowApp = (value: unknown): value is WorkflowApp =>
  typeof value === 'string' && (WORKFLOW_APPS as readonly string[]).includes(value);

function uuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value))
    throw new WorkflowInputError(`${name} must be a uuid`);
  return value.toLowerCase();
}

const uuidOrNull = (value: unknown, name: string): string | null =>
  value == null ? null : uuid(value, name);

function owner(scope: WorkflowOwner): WorkflowOwner {
  if (!isWorkflowApp(scope.app)) throw new WorkflowInputError('app is not a known app');
  return { orgId: uuid(scope.orgId, 'orgId'), app: scope.app };
}

function key(value: unknown, name: string): string {
  if (typeof value !== 'string' || !KEY_RE.test(value))
    throw new WorkflowInputError(`${name} must be lower case letters, digits and underscores`);
  return value;
}

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || hasControl(value))
    throw new WorkflowInputError(`${name} must be 1 to ${max} characters with no control characters`);
  return value;
}

function record(value: WorkflowRecord, name: string): WorkflowRecord {
  if (!value || typeof value !== 'object') throw new WorkflowInputError(`${name} must be a record`);
  return { type: key(value.type, `${name}.type`), id: text(value.id, `${name}.id`, 200) };
}

function plainObject(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new WorkflowInputError(`${name} must be an object`);
  return value as Record<string, unknown>;
}

const NUL = String.fromCharCode(0);
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text the database takes: no NUL character and no half of a surrogate pair. */
function storable(text: string): string {
  return text.split(NUL).join('').replace(LONE_SURROGATE, '\uFFFD');
}

/**
 * What a run writes to its log. The actions have already run by the time this is written, so it
 * never fails on what a handler handed back. Text loses what the database refuses (a NUL, half a
 * surrogate pair). A result that is too large, or that is not JSON (a bigint, a cycle), is left
 * out and the log says so.
 */
function loggable(actions: readonly ActionReport[], version: number): Record<string, unknown> {
  const kept = (value: Record<string, unknown>): Record<string, unknown> | null => {
    try {
      const out = JSON.stringify(value, (key, held: unknown) => {
        if (storable(key) !== key) throw new Error('a key the log cannot hold');
        return typeof held === 'string' ? storable(held) : held;
      });
      if (out === undefined || Buffer.byteLength(out) > MAX_JSON_BYTES) return null;
      return JSON.parse(out) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const bare = actions.map(({ result: _dropped, ...rest }) => rest);
  return (
    kept({ actions: actions.map((a) => ({ ...a })), version }) ??
    kept({ actions: bare, version, truncated: true }) ?? { version, truncated: true }
  );
}

function json(value: unknown, name: string): string {
  const out = JSON.stringify(value);
  if (out === undefined || Buffer.byteLength(out) > MAX_JSON_BYTES)
    throw new WorkflowInputError(`${name} is too large`);
  return out;
}

function conditionsOf(value: unknown): ConditionNode[] {
  const parsed = parseConditions(value ?? []);
  if (typeof parsed === 'string') throw new WorkflowInputError(parsed);
  return parsed;
}

function actionsOf(value: unknown): WorkflowAction[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new WorkflowInputError('actions must be a list');
  if (value.length > MAX_ACTIONS) throw new WorkflowInputError(`a rule holds at most ${MAX_ACTIONS} actions`);
  return value.map((raw, index) => {
    const action = plainObject(raw, `actions[${index}]`);
    return {
      type: key(action.type, `actions[${index}].type`),
      params: action.params == null ? {} : plainObject(action.params, `actions[${index}].params`),
    };
  });
}

function matchOf(value: unknown): MatchMode {
  if (value == null) return 'All';
  if (typeof value !== 'string' || !(MATCH_MODES as readonly string[]).includes(value))
    throw new WorkflowInputError('match must be All or Any');
  return value as MatchMode;
}

function int(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new WorkflowInputError(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

function rows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows))
    return result.rows as Record<string, unknown>[];
  throw new Error('Unsupported workflow query result');
}

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null => (value == null ? null : date(value));
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** A stored list this engine cannot read makes the rule match nothing and do nothing; it never throws on a read. */
function definition(row: Record<string, unknown>): WorkflowDefinition {
  const conditions = parseConditions(row.conditions);
  let actions: WorkflowAction[] = [];
  let readable = typeof conditions !== 'string';
  try {
    actions = actionsOf(row.actions);
  } catch {
    readable = false;
  }
  return {
    id: String(row.id),
    kind: String(row.kind),
    name: String(row.name),
    scope: row.scope_type == null ? null : { type: String(row.scope_type), id: String(row.scope_id) },
    match: row.match === 'Any' ? 'Any' : 'All',
    conditions: typeof conditions === 'string' ? [] : conditions,
    actions: readable ? actions : [],
    config: object(row.config),
    enabled: readable && row.enabled === true,
    sequence: Number(row.sequence),
    stopProcessing: row.stop_processing === true,
    version: Number(row.version),
    since: date(row.since),
    lastCheckedAt: dateOrNull(row.last_checked_at),
    createdBy: row.created_by == null ? null : String(row.created_by),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    deletedAt: dateOrNull(row.deleted_at),
  };
}

function run(row: Record<string, unknown>): WorkflowRun {
  return {
    id: String(row.id),
    definitionId: String(row.definition_id),
    subject: { type: String(row.subject_type), id: String(row.subject_id) },
    subjectTitle: row.subject_title == null ? null : String(row.subject_title),
    dedupeKey: row.dedupe_key == null ? null : String(row.dedupe_key),
    status: String(row.status) as WorkflowRunStatus,
    message: String(row.message ?? ''),
    result: object(row.result),
    depth: Number(row.depth),
    actorId: row.actor_id == null ? null : String(row.actor_id),
    createdAt: date(row.created_at),
    finishedAt: dateOrNull(row.finished_at),
  };
}

const DEFINITION_COLUMNS = sql`id, kind, name, scope_type, scope_id, match, conditions, actions, config, enabled,
  sequence, stop_processing, version, since, last_checked_at, created_by, created_at, updated_at, deleted_at`;
const RUN_COLUMNS = sql`id, definition_id, subject_type, subject_id, subject_title, dedupe_key, status, message,
  result, depth, actor_id, created_at, finished_at`;

const idList = (ids: readonly string[], name: string): string => {
  if (ids.length > MAX_IDS) throw new WorkflowInputError(`${name} holds at most ${MAX_IDS} ids`);
  return JSON.stringify(ids.map((id) => uuid(id, name)));
};

/* ------------------------------------------------------------------ rules */

/** Saves a new rule. `id` keeps an id the app already gave it (a move from the app's own table). */
export async function createDefinition(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  input: WorkflowDefinitionInput & { readonly id?: string },
): Promise<WorkflowDefinition> {
  const o = owner(scope);
  const belongs = input.scope == null ? null : record(input.scope, 'scope');
  const result = await db.execute(sql`
    insert into core.workflow_definitions
      (id, org_id, app, kind, name, scope_type, scope_id, match, conditions, actions, config, enabled, sequence,
       stop_processing, since, created_by)
    values (
      coalesce(${input.id == null ? null : uuid(input.id, 'id')}::uuid, gen_random_uuid()),
      ${o.orgId}::uuid, ${o.app}, ${key(input.kind, 'kind')}, ${text(input.name, 'name', 200)},
      ${belongs?.type ?? null}, ${belongs?.id ?? null}, ${matchOf(input.match)},
      ${json(conditionsOf(input.conditions), 'conditions')}::jsonb,
      ${json(actionsOf(input.actions), 'actions')}::jsonb,
      ${json(plainObject(input.config ?? {}, 'config'), 'config')}::jsonb,
      ${input.enabled ?? true}, ${int(input.sequence ?? 0, 'sequence', -1_000_000, 1_000_000)},
      ${input.stopProcessing ?? false},
      coalesce(${input.since == null ? null : input.since.toISOString()}::timestamptz, now()),
      ${uuidOrNull(input.createdBy, 'createdBy')}::uuid)
    returning ${DEFINITION_COLUMNS}`);
  return definition(rows(result)[0]!);
}

/** One live rule of this app, or null. `includeDeleted` also finds one put away. */
export async function getDefinition(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  id: string,
  options: { readonly includeDeleted?: boolean } = {},
): Promise<WorkflowDefinition | null> {
  const o = owner(scope);
  const result = await db.execute(sql`
    select ${DEFINITION_COLUMNS} from core.workflow_definitions
    where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${uuid(id, 'id')}::uuid
      and (${options.includeDeleted ?? false} or deleted_at is null)`);
  const row = rows(result)[0];
  return row ? definition(row) : null;
}

export interface DefinitionFilter {
  /** Only these trigger kinds. */
  readonly kinds?: readonly string[];
  /** Rules of this record. `withOrgWide` adds the rules of the whole organization. Left out: every rule. */
  readonly scope?: WorkflowRecord | null;
  readonly withOrgWide?: boolean;
  readonly enabledOnly?: boolean;
}

/** The live rules of this app, in the order they run: sequence, then age. */
export async function listDefinitions(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  filter: DefinitionFilter = {},
): Promise<WorkflowDefinition[]> {
  const o = owner(scope);
  const kinds = filter.kinds == null ? null : JSON.stringify(filter.kinds.map((k) => key(k, 'kind')));
  const of =
    filter.scope === undefined ? undefined : filter.scope === null ? null : record(filter.scope, 'scope');
  const scoped =
    of === undefined
      ? sql`true`
      : of === null
        ? sql`scope_type is null`
        : sql`((scope_type = ${of.type} and scope_id = ${of.id}) or (${filter.withOrgWide ?? false} and scope_type is null))`;
  const result = await db.execute(sql`
    select ${DEFINITION_COLUMNS} from core.workflow_definitions
    where org_id = ${o.orgId}::uuid and app = ${o.app} and deleted_at is null
      and (${kinds}::jsonb is null or kind in (select jsonb_array_elements_text(${kinds}::jsonb)))
      and ${scoped}
      and (${!(filter.enabledOnly ?? false)} or enabled)
    order by sequence, created_at, id`);
  return rows(result).map(definition);
}

/**
 * Changes a live rule and raises its version. Returns the rule, or null when there is none.
 * `expectedVersion` refuses the change (null) when someone else changed the rule first.
 */
export async function updateDefinition(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  id: string,
  patch: WorkflowDefinitionPatch,
  options: { readonly expectedVersion?: number } = {},
): Promise<WorkflowDefinition | null> {
  const o = owner(scope);
  const has = <K extends keyof WorkflowDefinitionPatch>(k: K) => patch[k] != null;
  const result = await db.execute(sql`
    update core.workflow_definitions set
      name = coalesce(${has('name') ? text(patch.name, 'name', 200) : null}, name),
      match = coalesce(${has('match') ? matchOf(patch.match) : null}, match),
      conditions = coalesce(${has('conditions') ? json(conditionsOf(patch.conditions), 'conditions') : null}::jsonb, conditions),
      actions = coalesce(${has('actions') ? json(actionsOf(patch.actions), 'actions') : null}::jsonb, actions),
      config = coalesce(${has('config') ? json(plainObject(patch.config, 'config'), 'config') : null}::jsonb, config),
      enabled = coalesce(${has('enabled') ? patch.enabled === true : null}::boolean, enabled),
      sequence = coalesce(${has('sequence') ? int(patch.sequence, 'sequence', -1_000_000, 1_000_000) : null}::integer, sequence),
      stop_processing = coalesce(${has('stopProcessing') ? patch.stopProcessing === true : null}::boolean, stop_processing),
      version = version + 1, updated_at = now()
    where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${uuid(id, 'id')}::uuid and deleted_at is null
      and (${options.expectedVersion ?? null}::integer is null or version = ${options.expectedVersion ?? null}::integer)
    returning ${DEFINITION_COLUMNS}`);
  const row = rows(result)[0];
  return row ? definition(row) : null;
}

/** Puts rules away (they stop running; their run log stays). Returns the ids put away. */
export async function removeDefinitions(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  ids: readonly string[],
): Promise<string[]> {
  const o = owner(scope);
  if (ids.length === 0) return [];
  const result = await db.execute(sql`
    update core.workflow_definitions set deleted_at = now(), updated_at = now()
    where org_id = ${o.orgId}::uuid and app = ${o.app} and deleted_at is null
      and id in (select value::uuid from jsonb_array_elements_text(${idList(ids, 'ids')}::jsonb))
    returning id`);
  return rows(result).map((row) => String(row.id));
}

/** Puts away every live rule of one record (the record was deleted). Returns how many. */
export async function removeScopeDefinitions(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  of: WorkflowRecord,
): Promise<number> {
  const o = owner(scope);
  const r = record(of, 'scope');
  const result = await db.execute(sql`
    update core.workflow_definitions set deleted_at = now(), updated_at = now()
    where org_id = ${o.orgId}::uuid and app = ${o.app} and deleted_at is null
      and scope_type = ${r.type} and scope_id = ${r.id}
    returning id`);
  return rows(result).length;
}

/** Notes that a polling app looked for records for these rules just now. */
export async function markChecked(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  ids: readonly string[],
): Promise<void> {
  const o = owner(scope);
  if (ids.length === 0) return;
  await db.execute(sql`
    update core.workflow_definitions set last_checked_at = now()
    where org_id = ${o.orgId}::uuid and app = ${o.app}
      and id in (select value::uuid from jsonb_array_elements_text(${idList(ids, 'ids')}::jsonb))`);
}

/* ---------------------------------------------------------------- run log */

export interface RunSubject extends WorkflowRecord {
  readonly title?: string | null;
}

export interface ClaimInput {
  readonly definitionId: string;
  readonly subject: RunSubject;
  /** The rule meets a record with this key at most once. */
  readonly dedupeKey: string;
  readonly depth?: number;
  readonly actorId?: string | null;
}

function cleanTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code >= 0x20 && code !== 0x7f && out.length + char.length <= 500) out += char;
  }
  return out === '' ? null : out;
}

const subjectOf = (subject: RunSubject): { type: string; id: string; title: string | null } => ({
  ...record(subject, 'subject'),
  title: cleanTitle(subject.title),
});

const live = (o: WorkflowOwner, definitionId: string): SQL => sql`
  select d.org_id, d.app, d.id from core.workflow_definitions d
  where d.org_id = ${o.orgId}::uuid and d.app = ${o.app} and d.id = ${uuid(definitionId, 'definitionId')}::uuid
    and d.deleted_at is null`;

/**
 * Takes a record for a rule: the one statement that decides which of two workers runs it. Returns
 * the run id, or null when the rule already met this record (or is not a rule of this app).
 *
 * Call it in the transaction that does the work, so a failure gives the record back, or finish
 * the run as `failed` to keep it from firing again.
 */
export async function claimRun(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  input: ClaimInput,
): Promise<string | null> {
  const o = owner(scope);
  const s = subjectOf(input.subject);
  const result = await db.execute(sql`
    insert into core.workflow_runs
      (org_id, app, definition_id, subject_type, subject_id, subject_title, dedupe_key, status, depth, actor_id)
    select d.org_id, d.app, d.id, ${s.type}, ${s.id}, ${s.title}, ${text(input.dedupeKey, 'dedupeKey', 300)},
      'claimed', ${int(input.depth ?? 0, 'depth', 0, MAX_DEPTH)}, ${uuidOrNull(input.actorId, 'actorId')}::uuid
    from (${live(o, input.definitionId)}) d
    on conflict (definition_id, dedupe_key) where dedupe_key is not null do nothing
    returning id`);
  const row = rows(result)[0];
  return row ? String(row.id) : null;
}

export interface RunOutcome {
  readonly status: WorkflowRunOutcome;
  readonly message?: string;
  readonly result?: Record<string, unknown>;
}

const outcome = (value: RunOutcome): { status: WorkflowRunOutcome; message: string; result: string } => {
  if (!(RUN_STATUSES as readonly string[]).includes(value.status) || (value.status as string) === 'claimed')
    throw new WorkflowInputError('a run ends as done, skipped, failed or no_match');
  return {
    status: value.status,
    message: (value.message ?? '').slice(0, 2000),
    result: json(plainObject(value.result ?? {}, 'result'), 'result'),
  };
};

/** Ends a claimed run. Returns false when there is no such claimed run of this app. */
export async function finishRun(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  runId: string,
  end: RunOutcome,
): Promise<boolean> {
  const o = owner(scope);
  const e = outcome(end);
  const result = await db.execute(sql`
    update core.workflow_runs set status = ${e.status}, message = ${e.message}, result = ${e.result}::jsonb,
      finished_at = now()
    where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${uuid(runId, 'runId')}::uuid and status = 'claimed'
    returning id`);
  return rows(result).length === 1;
}

/** Writes a finished run that needs no claim (a rule that may meet the same record again). */
export async function recordRun(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  input: Omit<ClaimInput, 'dedupeKey'> & RunOutcome,
): Promise<string | null> {
  const o = owner(scope);
  const s = subjectOf(input.subject);
  const e = outcome(input);
  const result = await db.execute(sql`
    insert into core.workflow_runs
      (org_id, app, definition_id, subject_type, subject_id, subject_title, status, message, result, depth,
       actor_id, finished_at)
    select d.org_id, d.app, d.id, ${s.type}, ${s.id}, ${s.title}, ${e.status}, ${e.message}, ${e.result}::jsonb,
      ${int(input.depth ?? 0, 'depth', 0, MAX_DEPTH)}, ${uuidOrNull(input.actorId, 'actorId')}::uuid, now()
    from (${live(o, input.definitionId)}) d
    returning id`);
  const row = rows(result)[0];
  return row ? String(row.id) : null;
}

/**
 * Forgets finished runs, so their rules may meet those records again (a person chose "run again").
 * A run still being worked on is left alone.
 * Returns how many were forgotten.
 */
export async function releaseRuns(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  runIds: readonly string[],
): Promise<number> {
  const o = owner(scope);
  if (runIds.length === 0) return 0;
  const result = await db.execute(sql`
    delete from core.workflow_runs
    where org_id = ${o.orgId}::uuid and app = ${o.app}
      and status <> 'claimed'
      and id in (select value::uuid from jsonb_array_elements_text(${idList(runIds, 'runIds')}::jsonb))
    returning id`);
  return rows(result).length;
}

export interface RunFilter {
  readonly definitionIds?: readonly string[];
  readonly statuses?: readonly WorkflowRunStatus[];
  readonly limit?: number;
}

/** The newest runs of this app's rules. */
export async function listRuns(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  filter: RunFilter = {},
): Promise<WorkflowRun[]> {
  const o = owner(scope);
  const ids = filter.definitionIds == null ? null : idList(filter.definitionIds, 'definitionIds');
  const statuses =
    filter.statuses == null ? null : JSON.stringify(filter.statuses.map((s) => key(s, 'status')));
  const result = await db.execute(sql`
    select ${RUN_COLUMNS} from core.workflow_runs
    where org_id = ${o.orgId}::uuid and app = ${o.app}
      and (${ids}::jsonb is null or definition_id in (select value::uuid from jsonb_array_elements_text(${ids}::jsonb)))
      and (${statuses}::jsonb is null or status in (select jsonb_array_elements_text(${statuses}::jsonb)))
    order by created_at desc, id desc
    limit ${int(filter.limit ?? 50, 'limit', 1, 500)}`);
  return rows(result).map(run);
}

/** How many runs each rule has in each of the given states. Rules with none are left out. */
export async function countRuns(
  db: WorkflowExecutor,
  scope: WorkflowOwner,
  definitionIds: readonly string[],
  statuses: readonly WorkflowRunStatus[],
): Promise<Map<string, number>> {
  const o = owner(scope);
  if (definitionIds.length === 0 || statuses.length === 0) return new Map();
  const result = await db.execute(sql`
    select definition_id, count(*)::int as total from core.workflow_runs
    where org_id = ${o.orgId}::uuid and app = ${o.app}
      and definition_id in (select value::uuid from jsonb_array_elements_text(${idList(definitionIds, 'definitionIds')}::jsonb))
      and status in (select jsonb_array_elements_text(${JSON.stringify(statuses.map((s) => key(s, 'status')))}::jsonb))
    group by definition_id`);
  return new Map(rows(result).map((row) => [String(row.definition_id), Number(row.total)]));
}

/* ----------------------------------------------------------------- engine */

export interface ActionContext {
  readonly owner: WorkflowOwner;
  readonly definition: WorkflowDefinition;
  readonly subject: RunSubject;
  readonly facts: Facts;
  readonly params: Record<string, unknown>;
  /** How deep this event is in a chain of rules setting each other off; 0 for a person's own change. */
  readonly depth: number;
  /** The rules that already ran in this chain, this one included. Pass it on with any event the action causes. */
  readonly chain: readonly string[];
  readonly actorId: string | null;
  /**
   * True in a dry run. The engine undoes what the action writes on the handle it is given; anything
   * else (mail, a webhook, another connection) the action must hold back itself.
   */
  readonly dryRun: boolean;
}

export interface ActionResult {
  /** False when the action had nothing to do (the record was already so). */
  readonly applied: boolean;
  readonly message?: string;
  readonly result?: Record<string, unknown>;
}

/** One action of an app. It runs inside a transaction of the engine and gets that transaction. */
export type ActionHandler<Db> = (tx: Db, ctx: ActionContext) => Promise<ActionResult>;

/**
 * What happens to a rule's other actions when one fails. The apps differ today, so each says:
 * `continue`: the failed action is undone, the others still run (WMS).
 * `stop`: the failed action is undone, the earlier ones stay, the later ones do not run (Projects).
 * `rollback`: every action of the rule is undone (CRM).
 */
export type FailurePolicy = 'continue' | 'stop' | 'rollback';

export interface WorkflowEvent {
  readonly kind: string;
  /** The record whose rules apply (a board, a project, a warehouse). Organization wide rules always apply. */
  readonly scope?: WorkflowRecord | null;
  readonly subject: RunSubject;
  readonly facts: Facts;
  readonly depth?: number;
  readonly chain?: readonly string[];
  readonly actorId?: string | null;
  /** Set it to let each rule meet this record once only. Left out: a rule may meet it again. */
  readonly dedupeKey?: string;
}

export interface RunOptions<Db> {
  readonly handlers: Readonly<Record<string, ActionHandler<Db>>>;
  readonly failure: FailurePolicy;
  /** Events deeper than this run nothing. Default 3. */
  readonly maxDepth?: number;
  /** At most this many rules run for one event. Default 25. */
  readonly maxRuns?: number;
  /** Also log the rules whose conditions the record did not meet. Default false. */
  readonly logNoMatch?: boolean;
  /** Run everything, then undo all of it, the log included: "what would this do". */
  readonly dryRun?: boolean;
  /** May this rule run for this event? The app's own check (its plan, what the rule may reach). */
  readonly allow?: (definition: WorkflowDefinition) => boolean | Promise<boolean>;
  readonly now?: Date;
}

export interface ActionReport {
  readonly type: string;
  readonly applied: boolean;
  readonly failed: boolean;
  readonly message: string;
  /** What the action handed back (the id of a record it made, say). Kept in the run log. */
  readonly result?: Record<string, unknown>;
}

export interface RuleReport {
  readonly definitionId: string;
  readonly name: string;
  readonly status: WorkflowRunOutcome;
  readonly message: string;
  readonly actions: readonly ActionReport[];
  readonly runId: string | null;
}

export interface WorkflowReport {
  readonly rules: readonly RuleReport[];
  /** The chain to pass on with any event these actions caused. */
  readonly chain: readonly string[];
  /** Why nothing more ran, when the engine itself stopped it. */
  readonly halted: 'depth' | 'run_cap' | null;
}

class Undo extends Error {
  constructor(readonly carried: unknown) {
    super('undo');
  }
}

/** Runs `fn` in a transaction of its own and always undoes it. */
async function undone<Db extends WorkflowDb, T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  try {
    await db.transaction(async (tx: Db) => {
      throw new Undo(await fn(tx));
    });
  } catch (error) {
    if (error instanceof Undo) return error.carried as T;
    throw error;
  }
  throw new Error('unreachable');
}

/** What the log says about a failed action. A database error carries the statement and its values, so it is never copied. */
function failureText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const database = (error instanceof Error && error.cause != null) || /^Failed query/i.test(message);
  if (database) return 'A database statement failed.';
  return storable(message.split('\n')[0]!).slice(0, 500) || 'The action failed.';
}

async function runActions<Db extends WorkflowDb>(
  db: Db,
  def: WorkflowDefinition,
  base: Omit<ActionContext, 'params'>,
  options: RunOptions<Db>,
): Promise<ActionReport[]> {
  const reports: ActionReport[] = [];
  const one = async (tx: Db, action: WorkflowAction): Promise<ActionReport> => {
    const handler = Object.hasOwn(options.handlers, action.type) ? options.handlers[action.type] : undefined;
    if (!handler) throw new Error(`No handler for action "${action.type}".`);
    const done = await handler(tx, { ...base, params: action.params });
    return {
      type: action.type,
      applied: done.applied,
      failed: false,
      message: storable(String(done.message ?? '')).slice(0, 500),
      ...(done.result && typeof done.result === 'object' && !Array.isArray(done.result)
        ? { result: done.result }
        : {}),
    };
  };
  if (options.failure === 'rollback') {
    try {
      await db.transaction(async (tx: Db) => {
        for (const action of def.actions) {
          try {
            reports.push(await one(tx, action));
          } catch (error) {
            reports.push({ type: action.type, applied: false, failed: true, message: failureText(error) });
            throw error;
          }
        }
      });
    } catch (error) {
      // Everything the rule did is undone; say so for the actions that had gone through. When no
      // action failed, the transaction itself did (a deferred constraint at the commit, say): the
      // rule failed all the same, and the last action carries the reason.
      const undoneReports = reports.map((r) => {
        if (r.failed) return r;
        const { result: _dropped, ...rest } = r;
        return { ...rest, applied: false };
      });
      if (undoneReports.length > 0 && !undoneReports.some((r) => r.failed)) {
        const last = undoneReports.length - 1;
        undoneReports[last] = { ...undoneReports[last]!, failed: true, message: failureText(error) };
      }
      return undoneReports;
    }
    return reports;
  }
  for (const action of def.actions) {
    try {
      reports.push(await db.transaction((tx: Db) => one(tx, action)));
    } catch (error) {
      reports.push({ type: action.type, applied: false, failed: true, message: failureText(error) });
      if (options.failure === 'stop') break;
    }
  }
  return reports;
}

async function dispatch<Db extends WorkflowDb>(
  db: Db,
  o: WorkflowOwner,
  event: WorkflowEvent,
  options: RunOptions<Db>,
): Promise<WorkflowReport> {
  const depth = int(event.depth ?? 0, 'depth', 0, MAX_DEPTH);
  const chain = (event.chain ?? []).map((id) => uuid(id, 'chain'));
  const maxDepth = int(options.maxDepth ?? DEFAULT_MAX_DEPTH, 'maxDepth', 0, MAX_DEPTH);
  const maxRuns = int(options.maxRuns ?? DEFAULT_MAX_RUNS, 'maxRuns', 1, 500);
  if (depth > maxDepth) return { rules: [], chain, halted: 'depth' };

  const subject = subjectOf(event.subject);
  const actorId = uuidOrNull(event.actorId, 'actorId');
  const now = options.now ?? new Date();
  const candidates = await listDefinitions(db, o, {
    kinds: [event.kind],
    ...(event.scope == null ? { scope: null } : { scope: event.scope, withOrgWide: true }),
    enabledOnly: true,
  });

  const rules: RuleReport[] = [];
  const ran = [...chain];
  let halted: WorkflowReport['halted'] = null;
  let count = 0;
  for (const def of candidates) {
    // The loop guard: a rule never runs twice in one chain, whatever the actions in between did.
    if (ran.includes(def.id)) continue;
    // A stored rule this engine cannot read reads as off.
    if (!def.enabled) continue;
    if (options.allow && !(await options.allow(def))) continue;
    if (!evaluateConditions(def.conditions, event.facts, def.match, now)) {
      if (options.logNoMatch)
        await recordRun(db, o, { definitionId: def.id, subject, depth, actorId, status: 'no_match' });
      continue;
    }
    if (count >= maxRuns) {
      halted = 'run_cap';
      break;
    }
    let runId: string | null = null;
    if (event.dedupeKey != null) {
      runId = await claimRun(db, o, {
        definitionId: def.id,
        subject,
        dedupeKey: event.dedupeKey,
        depth,
        actorId,
      });
      if (runId === null) continue;
    }
    count += 1;
    ran.push(def.id);
    const actions = await runActions(
      db,
      def,
      {
        owner: o,
        definition: def,
        subject,
        facts: event.facts,
        depth,
        chain: [...ran],
        actorId,
        dryRun: options.dryRun === true,
      },
      options,
    );
    const failed = actions.filter((a) => a.failed);
    const status: WorkflowRunOutcome =
      failed.length > 0 ? 'failed' : actions.some((a) => a.applied) ? 'done' : 'skipped';
    const message = failed[0]?.message ?? actions.find((a) => a.message)?.message ?? '';
    const end: RunOutcome = { status, message, result: loggable(actions, def.version) };
    if (runId !== null) await finishRun(db, o, runId, end);
    else runId = await recordRun(db, o, { definitionId: def.id, subject, depth, actorId, ...end });
    rules.push({ definitionId: def.id, name: def.name, status, message, actions, runId });
    if (def.stopProcessing) break;
  }
  return { rules, chain: ran, halted };
}

/**
 * Something of `event.kind` happened to a record: runs every enabled rule of this app for it, in
 * order, and logs what ran.
 *
 * It runs on the handle it is given. Pass the transaction of the change to run rules inside it
 * (each action then gets a savepoint, and a rule that blocks the record lands with the change);
 * pass the plain database handle after the commit to run them on their own. An app whose handle
 * is scoped per transaction (the guarded apps) passes a transaction scoped to the organization
 * either way; without one its own row level security shows the engine nothing.
 *
 * It checks no permission and no plan. `allow` is where the app says which rules may run now.
 */
export async function runWorkflows<Db extends WorkflowDb>(
  db: Db,
  scope: WorkflowOwner,
  event: WorkflowEvent,
  options: RunOptions<Db>,
): Promise<WorkflowReport> {
  const o = owner(scope);
  key(event.kind, 'kind');
  if (event.dedupeKey != null) text(event.dedupeKey, 'dedupeKey', 300);
  if (!['continue', 'stop', 'rollback'].includes(options.failure))
    throw new WorkflowInputError('failure must be continue, stop or rollback');
  if (options.dryRun) return undone(db, (tx) => dispatch(tx, o, event, options));
  return dispatch(db, o, event, options);
}
