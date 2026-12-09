/**
 * Projects write tools: projects, tasks and their setup. Every change goes through the Projects agent
 * endpoint as the token's owner. Programs are in `tools-programs-write.ts`.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ProjectInfo, ProjectsApi, TaskInfo } from './projects-api.js';
import { idOf, optional, paragraphs, personOf } from './projects-values.js';
import { answer, CHANGE, dryRunArg, READ, Refusal, WRITE, type Runner } from './write-run.js';

/** Tasks one projects_create_tasks call may make. The API makes all of them or none. */
export const MAX_TASKS = 100;

export const dayArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const projectArg = z.string().trim().min(2).max(6).describe('Project key, e.g. "OPS".');
const taskArg = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9]*-\d+$/)
  .describe('Task key, e.g. "OPS-42".');
const personArg = z.string().min(1).describe('Email, or the full name.');
const nameArg = (max: number) => z.string().trim().min(1).max(max);
const SIDE_EFFECTS = 'Automations and notifications run as they do in Projects.';

const taskFields = {
  description: z.string().max(50_000).nullable().optional().describe('Plain text.'),
  status: z.string().optional().describe('Status name.'),
  section: z.string().nullable().optional().describe('Section name.'),
  milestone: z.string().nullable().optional().describe('Milestone name.'),
  assignee: personArg.nullable().optional(),
  priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']).optional(),
  start_date: dayArg.nullable().optional(),
  due_date: dayArg.nullable().optional(),
  estimate_minutes: z.number().int().min(0).max(100_000).nullable().optional(),
  fields: z.record(z.string(), z.unknown()).optional().describe('Custom field values by field name.'),
};
type TaskFields = z.infer<z.ZodObject<typeof taskFields>>;

export function registerProjectsWriteTools(server: McpServer, api: ProjectsApi, run: Runner): void {
  /** Looks people up once per call, and only when someone is named. */
  const peopleFor = async (named: readonly (string | null | undefined)[]) =>
    named.some(Boolean) ? api.people() : [];

  function taskInput(
    project: ProjectInfo,
    people: Awaited<ReturnType<ProjectsApi['people']>>,
    task: TaskFields,
  ) {
    return {
      description: optional(task.description, paragraphs),
      statusId: optional(task.status, (name) => idOf('status', project.statuses, name)),
      sectionId: optional(task.section, (name) => idOf('section', project.sections, name)),
      milestoneId: optional(task.milestone, (name) => idOf('milestone', project.milestones, name)),
      assigneeId: optional(task.assignee, (person) => personOf(people, person)),
      priority: task.priority,
      startDate: task.start_date,
      dueDate: task.due_date,
      estimateMinutes: task.estimate_minutes,
      customFields:
        task.fields &&
        Object.fromEntries(
          Object.entries(task.fields).map(([name, value]) => [
            idOf('custom field', project.customFields, name),
            value,
          ]),
        ),
    };
  }

  const shownTask = (task: TaskInfo, project: ProjectInfo, dryRun: boolean) => ({
    ...(!dryRun && { task: task.key }),
    title: task.title,
    status: project.statuses.find((status) => status.id === task.statusId)?.name ?? null,
  });

  server.registerTool(
    'projects_get_fields',
    {
      title: 'Get project setup',
      description:
        'The statuses, sections, labels, milestones and custom fields of a project, as the API token sees it. Read this before you write to a project.',
      inputSchema: { project: projectArg },
      annotations: READ,
    },
    ({ project }) =>
      answer(async () => {
        const info = await api.project(project);
        return {
          project: info.key,
          name: info.name,
          status: info.status,
          statuses: info.statuses.map((status) => ({
            name: status.name,
            category: status.category,
            default: status.isDefault,
          })),
          sections: info.sections.map((section) => section.name),
          labels: info.labels.map((label) => label.name),
          milestones: info.milestones.map((milestone) => milestone.name),
          custom_fields: info.customFields.map((field) => ({ name: field.name, type: field.type })),
        };
      }),
  );

  server.registerTool(
    'projects_create_project',
    {
      title: 'Create project',
      description: `Create a project everyone in the organization can open. Look for it with projects_list first. ${SIDE_EFFECTS}`,
      inputSchema: {
        name: nameArg(120),
        key: z
          .string()
          .regex(/^[A-Za-z][A-Za-z0-9]{1,5}$/)
          .optional()
          .describe('2 to 6 letters or numbers. Default: made from the name.'),
        space: z.string().optional().describe('Space name.'),
        owner: personArg.optional(),
        description: z.string().max(50_000).optional().describe('Plain text.'),
        status: z.enum(['planning', 'active', 'on_hold', 'completed']).optional(),
        start_date: dayArg.optional(),
        due_date: dayArg.optional(),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('projects_create_project', args, async (save, dryRun) => {
        const people = await peopleFor([args.owner]);
        const spaces = args.space ? await api.read<{ id: string; name: string }[]>('spaces.list') : [];
        const input = {
          name: args.name,
          key: args.key?.toUpperCase(),
          spaceId: optional(args.space, (name) => idOf('space', spaces, name)),
          ownerId: optional(args.owner, (person) => personOf(people, person)),
          description: optional(args.description, paragraphs),
          status: args.status,
          startDate: args.start_date,
          dueDate: args.due_date,
        };
        const made = await save((dry) => api.write<ProjectInfo>('projects.create', input, dry));
        return {
          project: made.key,
          name: made.name,
          statuses: made.statuses.map((status) => status.name),
          ...(!dryRun && { project_id: made.id }),
        };
      }),
  );

  server.registerTool(
    'projects_update_project',
    {
      title: 'Update project',
      description:
        'Change a project. Only what you give changes. A description can be added, not replaced. Who owns it and who can see it cannot be changed here.',
      inputSchema: {
        project: projectArg,
        name: nameArg(120).optional(),
        description: z.string().max(50_000).optional().describe('Plain text. Only when it has none.'),
        status: z.enum(['planning', 'active', 'on_hold', 'completed']).optional(),
        health: z.enum(['on_track', 'at_risk', 'off_track']).optional(),
        start_date: dayArg.nullable().optional(),
        due_date: dayArg.nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('projects_update_project', args, async (save) => {
        const project = await api.project(args.project);
        const patch = {
          name: args.name,
          description: optional(args.description, paragraphs),
          status: args.status,
          health: args.health,
          startDate: args.start_date,
          dueDate: args.due_date,
        };
        assertSome(patch);
        const saved = await save((dry) =>
          api.write<ProjectInfo>('projects.update', { projectId: project.id, patch }, dry),
        );
        return { project: saved.key, name: saved.name, status: saved.status };
      }),
  );

  server.registerTool(
    'projects_archive_project',
    {
      title: 'Archive project',
      description: 'Archive a project, or bring it back. Nothing is deleted.',
      inputSchema: {
        project: projectArg,
        action: z.enum(['archive', 'restore']).default('archive'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('projects_archive_project', args, async (save) => {
        const project = await api.project(args.project);
        await save((dry) =>
          api.write('projects.archive', { projectId: project.id, archived: args.action === 'archive' }, dry),
        );
        return { project: project.key, name: project.name, action: args.action };
      }),
  );

  server.registerTool(
    'projects_create_tasks',
    {
      title: 'Create tasks',
      description: `Create 1 to ${MAX_TASKS} tasks in a project, all or none, in the order given. Look for existing ones with projects_search_tasks first. ${SIDE_EFFECTS}`,
      inputSchema: {
        project: projectArg,
        tasks: z
          .array(
            z.object({
              title: nameArg(500),
              ...taskFields,
              labels: z.array(z.string()).max(50).optional().describe('Label names.'),
            }),
          )
          .min(1)
          .max(MAX_TASKS),
        parent: taskArg.optional().describe('Make them subtasks of this task.'),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('projects_create_tasks', args, async (save, dryRun) => {
        const project = await api.project(args.project);
        const people = await peopleFor(args.tasks.map((task) => task.assignee));
        const parentTaskId = args.parent ? (await api.task(args.parent)).id : undefined;
        const tasks = args.tasks.map((task) => ({
          title: task.title,
          parentTaskId,
          ...taskInput(project, people, task),
          labelIds: task.labels?.map((name) => idOf('label', project.labels, name)),
        }));
        const made = await save((dry) =>
          api.write<TaskInfo[]>('tasks.create_many', { projectId: project.id, tasks }, dry),
        );
        return {
          project: project.key,
          count: made.length,
          tasks: made.map((task) => shownTask(task, project, dryRun)),
        };
      }),
  );

  server.registerTool(
    'projects_update_task',
    {
      title: 'Update task',
      description: `Change a task: title, status, assignee, dates and more. Only what you give changes. A description can be added, not replaced: add a comment instead. ${SIDE_EFFECTS}`,
      inputSchema: { task: taskArg, title: nameArg(500).optional(), ...taskFields, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('projects_update_task', args, async (save) => {
        const task = await api.task(args.task);
        const project = await api.project(task.projectKey);
        const people = await peopleFor([args.assignee]);
        const patch = { title: args.title, ...taskInput(project, people, args) };
        assertSome(patch);
        const saved = await save((dry) =>
          api.write<TaskInfo>('tasks.update', { taskId: task.id, patch }, dry),
        );
        return { before: shownTask(task, project, false), after: shownTask(saved, project, false) };
      }),
  );

  server.registerTool(
    'projects_set_task_labels',
    {
      title: 'Set task labels',
      description: 'Replace the labels of a task with these.',
      inputSchema: { task: taskArg, labels: z.array(z.string()).max(50), dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('projects_set_task_labels', args, async (save) => {
        const task = await api.task(args.task);
        const project = await api.project(task.projectKey);
        const labelIds = args.labels.map((name) => idOf('label', project.labels, name));
        await save((dry) => api.write('tasks.set_labels', { taskId: task.id, labelIds }, dry));
        return { task: task.key, labels: args.labels };
      }),
  );

  server.registerTool(
    'projects_add_comment',
    {
      title: 'Add task comment',
      description:
        'Add a plain text comment to a task. People who follow the task are notified, as in Projects.',
      inputSchema: { task: taskArg, text: nameArg(20_000), dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('projects_add_comment', args, async (save) => {
        const task = await api.task(args.task);
        await save((dry) => api.write('tasks.comment', { taskId: task.id, body: args.text }, dry));
        return { task: task.key, title: task.title };
      }),
  );

  server.registerTool(
    'projects_log_time',
    {
      title: 'Log task time',
      description: 'Log time on a task, as the token owner.',
      inputSchema: {
        task: taskArg,
        minutes: z.number().int().min(1).max(1_440),
        date: dayArg.optional(),
        note: z.string().max(500).optional(),
        billable: z.boolean().optional(),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('projects_log_time', args, async (save) => {
        const task = await api.task(args.task);
        const input = {
          taskId: task.id,
          minutes: args.minutes,
          date: args.date,
          note: args.note,
          billable: args.billable,
        };
        await save((dry) => api.write('tasks.add_time', input, dry));
        return { task: task.key, minutes: args.minutes, date: args.date ?? null };
      }),
  );

  server.registerTool(
    'projects_add_dependency',
    {
      title: 'Add task dependency',
      description: 'Make one task wait for another.',
      inputSchema: {
        blocking: taskArg.describe('The task that comes first.'),
        blocked: taskArg.describe('The task that waits.'),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('projects_add_dependency', args, async (save) => {
        const [blocking, blocked] = [await api.task(args.blocking), await api.task(args.blocked)];
        await save((dry) =>
          api.write('tasks.add_dependency', { blockingTaskId: blocking.id, blockedTaskId: blocked.id }, dry),
        );
        return { blocking: blocking.key, blocked: blocked.key };
      }),
  );

  server.registerTool(
    'projects_add_setup',
    {
      title: 'Add to project setup',
      description: 'Add a status, section, label, milestone or custom field to a project.',
      inputSchema: {
        project: projectArg,
        kind: z.enum(['status', 'section', 'label', 'milestone', 'custom_field']),
        name: nameArg(80),
        category: z
          .enum(['todo', 'in_progress', 'done', 'cancelled'])
          .optional()
          .describe('Status only, and required for one.'),
        due_date: dayArg.optional().describe('Milestone only.'),
        field_type: z
          .enum(['text', 'number', 'select', 'multiselect', 'date', 'person', 'checkbox', 'currency', 'url'])
          .optional()
          .describe('Custom field only, and required for one.'),
        options: z.array(nameArg(80)).max(100).optional().describe('Custom select field only: its choices.'),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('projects_add_setup', args, async (save) => {
        const project = await api.project(args.project);
        const { kind, name } = args;
        if ((kind === 'status') !== (args.category !== undefined))
          throw new Refusal('Give category for a status, and only for one.');
        if ((kind === 'custom_field') !== (args.field_type !== undefined))
          throw new Refusal('Give field_type for a custom field, and only for one.');
        if (args.due_date && kind !== 'milestone') throw new Refusal('Only a milestone has a due date.');
        if (args.options && kind !== 'custom_field') throw new Refusal('Only a custom field has options.');
        const taken = {
          status: project.statuses,
          section: project.sections,
          label: project.labels,
          milestone: project.milestones,
          custom_field: project.customFields,
        }[kind];
        if (taken.some((entry) => entry.name.trim().toLowerCase() === name.toLowerCase())) {
          throw new Refusal(`${project.key} already has a ${kind.replace('_', ' ')} called "${name}".`);
        }
        const projectId = project.id;
        const [action, input] = {
          status: ['statuses.create', { projectId, name, category: args.category }],
          section: ['sections.create', { projectId, name }],
          label: ['labels.create', { projectId, name }],
          milestone: ['milestones.create', { projectId, name, dueDate: args.due_date }],
          custom_field: [
            'fields.create',
            {
              projectId,
              name,
              type: args.field_type,
              config: args.options && {
                options: args.options.map((label, index) => ({ id: `o${index + 1}`, label })),
              },
            },
          ],
        }[kind] as [string, unknown];
        await save((dry) => api.write(action, input, dry));
        return { project: project.key, kind, name };
      }),
  );

  server.registerTool(
    'projects_link_record',
    {
      title: 'Link a record',
      description: 'Link a project or a task to a CRM or WMS record by id.',
      inputSchema: {
        project: projectArg.optional(),
        task: taskArg.optional(),
        type: z
          .enum([
            'crm_item',
            'crm_account',
            'core_customer',
            'wms_order',
            'wms_work_order',
            'wms_receipt',
            'wms_count',
          ])
          .describe('crm_item is a deal, lead or contact.'),
        id: z.string().min(1).max(100),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('projects_link_record', args, async (save) => {
        if ((args.project === undefined) === (args.task === undefined))
          throw new Refusal('Give a project or a task, one of them.');
        const owner = args.task
          ? { taskId: (await api.task(args.task)).id }
          : { projectId: (await api.project(args.project!)).id };
        const link = await save((dry) =>
          api.write<{ title: string | null }>(
            'links.add',
            { ...owner, targetType: args.type, targetId: args.id },
            dry,
          ),
        );
        return { linked: args.task ?? args.project, type: args.type, title: link.title };
      }),
  );
}

export function assertSome(patch: Readonly<Record<string, unknown>>): void {
  if (Object.values(patch).every((value) => value === undefined))
    throw new Refusal('Give at least one thing to change.');
}
