/**
 * The subscription configurations of docs/architecture/CONFIGURATION_MATRIX.md (T-19), generated
 * from `MODULES` (CR-9): the 64 app sets C-00 to C-63 as bit masks over `MODULES` in its order
 * (CRM 1, WMS 2, Projects 4, Pulse 8, Crew 16, Ledger 32), the 22 pairwise rows of section 2.5, and
 * the 6 view only and 6 locked rows of section 2.4. Pure data and pure functions, no database.
 *
 * App states (section 1): F full, V view only, L locked with its data kept, A absent (never had the
 * app). The code knows three access levels; L and A are both `locked` to the gate.
 */
import { MODULES, type Module, type ModuleAccess } from '@kitstak/entitlements';

export type AppState = 'F' | 'V' | 'L' | 'A';

/** The app a matrix file tests: one of the six, or the Portal. */
export type MatrixApp = Module | 'portal';

export const APP_STATES: readonly AppState[] = ['F', 'V', 'L', 'A'];

/** One state per app, in `MODULES` order. */
export type StateVector = Readonly<Record<Module, AppState>>;

/** Where a configuration comes from (section 2.4). */
export type ConfigurationKind = 'app_set' | 'pairwise' | 'view_only' | 'locked';

export interface Configuration {
  /** `C-00` to `C-63`, `P-01` to `P-22`, `V-crm` or `L-crm`. */
  readonly id: string;
  readonly kind: ConfigurationKind;
  readonly states: StateVector;
  /** Short words for test names and reports: `CRM F, WMS V, ...` or `Portal only`. */
  readonly label: string;
}

/** The bit of an app in a configuration mask: CRM 1, WMS 2, Projects 4, Pulse 8, Crew 16, Ledger 32. */
export function moduleBit(module: Module): number {
  return 1 << MODULES.indexOf(module);
}

/** `C-00` to `C-63` for a mask. */
export function appSetId(mask: number): string {
  if (!Number.isInteger(mask) || mask < 0 || mask >= 1 << MODULES.length)
    throw new Error(`Not an app set mask: ${mask}`);
  return `C-${String(mask).padStart(2, '0')}`;
}

/** The apps in a mask, in `MODULES` order. */
export function appsInMask(mask: number): readonly Module[] {
  return MODULES.filter((module) => (mask & moduleBit(module)) !== 0);
}

/** The mask of a set of apps. */
export function maskOf(apps: readonly Module[]): number {
  return apps.reduce((mask, module) => mask | moduleBit(module), 0);
}

/** Every app at `state`. */
export function uniformVector(state: AppState): StateVector {
  return Object.fromEntries(MODULES.map((module) => [module, state])) as Record<Module, AppState>;
}

/** The vector of an app set: the apps in the mask at F, every other app at A. */
export function appSetVector(mask: number): StateVector {
  return Object.fromEntries(
    MODULES.map((module) => [module, (mask & moduleBit(module)) !== 0 ? 'F' : 'A']),
  ) as Record<Module, AppState>;
}

const APP_NAMES: Readonly<Record<Module, string>> = {
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  pulse: 'Pulse',
  crew: 'Crew',
  ledger: 'Ledger',
};

/** The words for an app, as the matrix writes them. */
export function appName(module: Module): string {
  return APP_NAMES[module];
}

function labelFor(states: StateVector): string {
  return MODULES.map((module) => `${APP_NAMES[module]} ${states[module]}`).join(', ');
}

/** The 64 app sets at full access, C-00 (Portal only) to C-63 (all six). */
export const APP_SETS: readonly Configuration[] = Array.from({ length: 1 << MODULES.length }, (_, mask) => {
  const apps = appsInMask(mask);
  return {
    id: appSetId(mask),
    kind: 'app_set' as const,
    states: appSetVector(mask),
    label: apps.length === 0 ? 'Portal only' : apps.map((module) => APP_NAMES[module]).join(', '),
  };
});

/**
 * The pairwise rows of section 2.5, columns in `MODULES` order. Any array that covers all 240 pairs
 * would do; `missingPairs` checks this one in a unit test rather than trusting the table.
 */
const PAIRWISE_TABLE: readonly string[] = [
  'FFFFFL',
  'FVVLAF',
  'FLLAVA',
  'FAAVLA',
  'VFVVVV',
  'VVFALV',
  'VLALFV',
  'VALFAL',
  'LFLLLL',
  'LVAFVV',
  'LLFVAL',
  'LAVAFA',
  'AFAAAL',
  'AVLVFF',
  'ALVFLV',
  'AAFLVF',
  'AFFFAA',
  'LLAALF',
  'FALAAV',
  'VVLLLA',
  'LVVVVL',
  'VFAFAF',
];

function parseRow(row: string): StateVector {
  if (row.length !== MODULES.length) throw new Error(`Pairwise row has ${row.length} states: ${row}`);
  return Object.fromEntries(
    MODULES.map((module, index) => {
      const state = row[index] as AppState;
      if (!APP_STATES.includes(state)) throw new Error(`Unknown state '${state}' in ${row}`);
      return [module, state];
    }),
  ) as Record<Module, AppState>;
}

export const PAIRWISE_ROWS: readonly Configuration[] = PAIRWISE_TABLE.map((row, index) => {
  const states = parseRow(row);
  return {
    id: `P-${String(index + 1).padStart(2, '0')}`,
    kind: 'pairwise' as const,
    states,
    label: labelFor(states),
  };
});

/** One app at `state` and the other five at F: the removal rows (V) and the revoke rows (L). */
function oneAppAt(state: 'V' | 'L'): readonly Configuration[] {
  return MODULES.map((module) => {
    const states = { ...uniformVector('F'), [module]: state };
    return {
      id: `${state}-${module}`,
      kind: state === 'V' ? ('view_only' as const) : ('locked' as const),
      states,
      label: labelFor(states),
    };
  });
}

/** One app view only, the other five at full (LIFE-03, MOD-06; T-18 LC-8). */
export const VIEW_ONLY_ROWS: readonly Configuration[] = oneAppAt('V');
/** One app locked with its data kept, the other five at full (a staff revoke or never bought). */
export const LOCKED_ROWS: readonly Configuration[] = oneAppAt('L');

/**
 * The API layer's release set (section 2.4): all 64 app sets, the 22 pairwise rows and the 12 view
 * only and locked rows, 98 configurations. The server layer is cheap enough that CI runs all of it
 * (see `docs/architecture/CONFIGURATION_MATRIX.md` section 5, Implemented).
 */
export const RELEASE_SET: readonly Configuration[] = [
  ...APP_SETS,
  ...PAIRWISE_ROWS,
  ...VIEW_ONLY_ROWS,
  ...LOCKED_ROWS,
];

/** The CI set of the design: the 64 app sets at full. */
export const CI_SET: readonly Configuration[] = APP_SETS;

/** The configuration with this id, or a thrown error. */
export function configurationById(id: string): Configuration {
  const found = RELEASE_SET.find((configuration) => configuration.id === id);
  if (!found) throw new Error(`No configuration ${id}`);
  return found;
}

/** The access level the code gives an app in each state (L and A are both locked to the gate). */
export function accessFor(state: AppState): ModuleAccess {
  if (state === 'F') return 'full';
  if (state === 'V') return 'read_only';
  return 'locked';
}

/** One (app, state, app, state) pair a covering array must reach. */
export interface StatePair {
  readonly a: Module;
  readonly aState: AppState;
  readonly b: Module;
  readonly bState: AppState;
}

/** Every pair of app states over every pair of apps: 15 app pairs x 16 state pairs = 240. */
export function allStatePairs(): readonly StatePair[] {
  const pairs: StatePair[] = [];
  MODULES.forEach((a, i) => {
    MODULES.slice(i + 1).forEach((b) => {
      for (const aState of APP_STATES) for (const bState of APP_STATES) pairs.push({ a, aState, b, bState });
    });
  });
  return pairs;
}

/** The pairs that no row reaches. Empty for a pairwise covering array. */
export function missingPairs(rows: readonly StateVector[]): readonly StatePair[] {
  return allStatePairs().filter((pair) =>
    rows.every((row) => row[pair.a] !== pair.aState || row[pair.b] !== pair.bState),
  );
}

/** Every vector over the three levels the code knows, 3^6 = 729, for the unit layer. */
export function accessVectors(): readonly Readonly<Record<Module, ModuleAccess>>[] {
  const levels: readonly ModuleAccess[] = ['full', 'read_only', 'locked'];
  const vectors: Record<Module, ModuleAccess>[] = [];
  const total = levels.length ** MODULES.length;
  for (let n = 0; n < total; n += 1) {
    let rest = n;
    const vector = {} as Record<Module, ModuleAccess>;
    for (const module of MODULES) {
      vector[module] = levels[rest % levels.length]!;
      rest = Math.floor(rest / levels.length);
    }
    vectors.push(vector);
  }
  return vectors;
}

/** The apps that open (F or V) in a vector. */
export function openApps(states: StateVector): readonly Module[] {
  return MODULES.filter((module) => states[module] === 'F' || states[module] === 'V');
}
