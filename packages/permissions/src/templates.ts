/** Role templates as data, and the assignment a template grants. Pure. */
import { assignmentOf } from './effective';
import { TEMPLATES } from './templates.data';
import type { App, RoleAssignment, RoleTemplate, Scopes } from './types';

export { TEMPLATES };

const BY_ID: ReadonlyMap<string, RoleTemplate> = new Map(TEMPLATES.map((t) => [t.id, t]));

export function getTemplate(id: string): RoleTemplate | undefined {
  return BY_ID.get(id);
}

export function templatesOf(app: App): readonly RoleTemplate[] {
  return TEMPLATES.filter((t) => t.app === app);
}

/** The assignment a person holds through a template, with its scopes (PR-6). Throws on an unknown template. */
export function assignTemplate(id: string, scopes?: Scopes): RoleAssignment {
  const template = BY_ID.get(id);
  if (!template) throw new Error('Unknown role template ' + id);
  return {
    app: template.app,
    role: template.id,
    permissions: template.permissions,
    ...(scopes ? { scopes } : {}),
  };
}
