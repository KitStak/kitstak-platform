/**
 * Frozen Projects agent actions (PR-10). A list covers the operation's possible
 * permission checks. The domain chooses the applicable check for each input
 * (e.g. program builds use build:plan and project builds use task:update).
 * Program dates and financial settings still require their owner-only checks.
 * Field visibility remains a separate check on the token owner.
 */
export const PROJECTS_TOKEN_ACTIONS = {
  'people.list': { level: 'read', permissions: ['core.org.read'] },
  'programs.builds': { level: 'read', permissions: ['projects.projects.read'] },
  'programs.get': { level: 'read', permissions: ['projects.projects.read'] },
  'programs.list': { level: 'read', permissions: ['core.org.read'] },
  'programs.output_sheet': { level: 'read', permissions: ['projects.projects.read'] },
  'projects.get': { level: 'read', permissions: ['projects.projects.read'] },
  'projects.list': { level: 'read', permissions: ['core.org.read'] },
  'spaces.list': { level: 'read', permissions: ['core.org.read'] },
  'tasks.get': { level: 'read', permissions: ['projects.projects.read'] },
  'builds.cancel': { level: 'write', permissions: ['projects.builds.plan', 'projects.tasks.update'] },
  'builds.create': { level: 'write', permissions: ['projects.builds.plan', 'projects.tasks.update'] },
  'builds.create_many': { level: 'write', permissions: ['projects.builds.plan', 'projects.tasks.update'] },
  'builds.restore': { level: 'write', permissions: ['projects.builds.plan', 'projects.tasks.update'] },
  'builds.update': { level: 'write', permissions: ['projects.builds.plan', 'projects.tasks.update'] },
  'charges.add': { level: 'write', permissions: ['projects.pricing.propose'] },
  'charges.update': { level: 'write', permissions: ['projects.pricing.propose'] },
  'fields.create': {
    level: 'write',
    permissions: ['projects.structure.manage', 'projects.workspace.manage'],
  },
  'labels.create': { level: 'write', permissions: ['projects.structure.manage', 'projects.spaces.manage'] },
  'links.add': { level: 'write', permissions: ['projects.tasks.update', 'projects.projects.update'] },
  'milestones.create': { level: 'write', permissions: ['projects.structure.manage'] },
  'milestones.update': { level: 'write', permissions: ['projects.structure.manage'] },
  'output.log': { level: 'write', permissions: ['projects.output.log', 'projects.tasks.update'] },
  'price_card.create_draft': { level: 'write', permissions: ['projects.pricing.propose'] },
  'price_card.publish': { level: 'write', permissions: ['projects.pricing.manage'] },
  'price_card.update_draft': { level: 'write', permissions: ['projects.pricing.propose'] },
  'programs.create': { level: 'write', permissions: ['projects.projects.create'] },
  // Date changes check the owner permission. The token cannot change membership or visibility.
  'programs.update': {
    level: 'write',
    permissions: ['projects.projects.update'],
  },
  // Monthly targets and the hourly time basis use pricing:manage. The money visibility setting is refused.
  'programs.update_settings': {
    level: 'write',
    permissions: ['projects.projects.update', 'projects.pricing.manage'],
  },
  'projects.archive': { level: 'write', permissions: ['projects.projects.update'] },
  'projects.create': { level: 'write', permissions: ['projects.projects.create'] },
  'projects.update': { level: 'write', permissions: ['projects.projects.update'] },
  'records.link': { level: 'write', permissions: ['projects.tasks.update', 'projects.projects.update'] },
  'schedules.create': { level: 'write', permissions: ['projects.schedules.manage'] },
  'schedules.end': { level: 'write', permissions: ['projects.schedules.manage'] },
  'schedules.pause': { level: 'write', permissions: ['projects.schedules.manage'] },
  'schedules.resume': { level: 'write', permissions: ['projects.schedules.manage'] },
  'schedules.update': { level: 'write', permissions: ['projects.schedules.manage'] },
  'sections.create': { level: 'write', permissions: ['projects.structure.manage'] },
  'spaces.create': { level: 'write', permissions: ['projects.spaces.manage'] },
  'statuses.create': { level: 'write', permissions: ['projects.structure.manage'] },
  'statuses.update': { level: 'write', permissions: ['projects.structure.manage'] },
  'tasks.add_dependency': { level: 'write', permissions: ['projects.tasks.update'] },
  'tasks.add_time': { level: 'write', permissions: ['projects.time.log'] },
  'tasks.comment': { level: 'write', permissions: ['projects.comments.create'] },
  'tasks.create': { level: 'write', permissions: ['projects.tasks.create'] },
  'tasks.create_many': { level: 'write', permissions: ['projects.tasks.create'] },
  'tasks.move': { level: 'write', permissions: ['projects.tasks.update'] },
  'tasks.set_done': { level: 'write', permissions: ['projects.tasks.update'] },
  'tasks.set_labels': { level: 'write', permissions: ['projects.tasks.update'] },
  'tasks.update': { level: 'write', permissions: ['projects.tasks.update'] },
  'variants.create': {
    level: 'write',
    permissions: ['projects.projects.update', 'projects.pricing.propose'],
  },
  'variants.restore': { level: 'write', permissions: ['projects.projects.update'] },
  'variants.retire': { level: 'write', permissions: ['projects.projects.update'] },
  'variants.save_attributes': { level: 'write', permissions: ['projects.projects.update'] },
  'variants.set_rate': { level: 'write', permissions: ['projects.pricing.propose'] },
  'variants.update': { level: 'write', permissions: ['projects.projects.update'] },
} as const;
