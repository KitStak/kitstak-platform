import type { Read } from './ci-paired';

const workspace = (path: string) =>
  ({ app: 'projects', path: '/api/v1/' + path, permission: 'core.org.read' }) as const;
const project = (path: string) =>
  ({ app: 'projects', path: '/api/v1/projects/:id/' + path, permission: 'project:read' }) as const;

// No program sweep, cycle rollover or snoozed triage wake-ups. Files lists metadata only.
export const extraProjectReads = {
  'projects.calendar': workspace('calendar'),
  'projects.fields': workspace('custom-fields'),
  'projects.templates': workspace('templates'),
  'projects.recipes': workspace('integrations/recipes'),
  'projects.drafts': workspace('programs/drafts'),
  'projects.program-templates': workspace('programs/templates'),
  'projects.key-suggestion': workspace('programs/keys/suggest?name=Fixture'),
  'projects.full-search': workspace('search/full?q=demo&type=tasks&limit=5'),
  'projects.project-fields': workspace('custom-fields?projectId=:id'),
  'projects.activity': project('activity'),
  'projects.project-automations': project('automations'),
  'projects.dependencies': project('dependencies'),
  'projects.files': project('files'),
  'projects.project-forms': project('forms'),
  'projects.project-goals': project('goals'),
  'projects.links': project('links'),
  'projects.task-links': project('task-links'),
  'projects.tasks': project('tasks'),
  'projects.updates': project('updates'),
  'projects.views': project('views'),
} as const;

// The selected Northwind project is organization-visible. Lucas has no explicit membership.
export function extraProjectChecks(role: string): Read[] {
  return (Object.keys(extraProjectReads) as (keyof typeof extraProjectReads)[]).map((route): Read =>
    extraProjectReads[route].path.includes(':id')
      ? [route, role === 'guest' ? 404 : 200, 'projectId']
      : [route, 200],
  );
}

type Row = Record<string, unknown>;
const object = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function rows(value: unknown, check: (item: Row) => boolean = () => true) {
  return Array.isArray(value) && value.every((item) => object(item) && text(item.id) && check(item));
}

export function validExtraProjectRead(route: string, data: unknown, fixtureId?: string): boolean {
  if (!Object.hasOwn(extraProjectReads, route)) return false;
  const scoped = extraProjectReads[route as keyof typeof extraProjectReads].path.includes(':id');
  if (scoped && !fixtureId) return false;
  const belongs = (item: Row) => item.projectId === fixtureId;
  switch (route) {
    case 'projects.calendar':
      return (
        object(data) &&
        text(data.timezone) &&
        Array.isArray(data.workingDays) &&
        data.workingDays.length > 0 &&
        data.workingDays.every(count) &&
        Array.isArray(data.holidays) &&
        count(data.version)
      );
    case 'projects.key-suggestion':
      return (
        object(data) &&
        text(data.suggested) &&
        Array.isArray(data.taken) &&
        data.taken.every(text) &&
        !data.taken.includes(data.suggested)
      );
    case 'projects.full-search':
      return (
        object(data) &&
        data.query === 'demo' &&
        object(data.counts) &&
        count(data.counts.tasks) &&
        Array.isArray(data.tasks) &&
        data.tasks.length <= 5 &&
        rows(data.tasks)
      );
    case 'projects.fields':
      return rows(data, (item) => item.projectId === null);
    case 'projects.templates':
      return Array.isArray(data) && data.length > 0 && rows(data, (item) => text(item.name));
    case 'projects.program-templates':
    case 'projects.recipes':
      return rows(data, (item) => text(item.name));
    case 'projects.drafts':
      return rows(data, (item) => count(item.step));
    case 'projects.activity':
      return object(data) && rows(data.items, belongs) && (data.nextCursor === null || text(data.nextCursor));
    case 'projects.project-automations':
    case 'projects.project-fields':
      return rows(data, (item) => item.projectId === null || belongs(item));
    case 'projects.project-goals':
      return rows(
        data,
        (item) =>
          (Array.isArray(item.projectIds) && item.projectIds.includes(fixtureId)) ||
          (Array.isArray(item.keyResults) && item.keyResults.some((kr) => object(kr) && belongs(kr))),
      );
    case 'projects.dependencies':
      return rows(data, (item) => text(item.blockingTaskId) && text(item.blockedTaskId));
    case 'projects.task-links':
      return rows(data, (item) => text(item.taskId) && (item.projectId === null || belongs(item)));
    case 'projects.tasks':
      return Array.isArray(data) && data.length > 0 && rows(data, belongs);
    case 'projects.files':
    case 'projects.project-forms':
    case 'projects.links':
    case 'projects.updates':
    case 'projects.views':
      return rows(data, belongs);
    default:
      return false;
  }
}
