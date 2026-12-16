export function projectExtraMock(url: URL, email: string, projectId: string): Response | undefined {
  const path = url.pathname + url.search;
  const ok = (data: unknown) => Response.json({ data });
  const item = { id: 'row', projectId };
  switch (path) {
    case '/api/v1/calendar':
      return ok({ timezone: 'UTC', workingDays: [1], holidays: [], version: 0 });
    case '/api/v1/custom-fields':
      return ok([{ id: 'field', projectId: null }]);
    case '/api/v1/templates':
    case '/api/v1/programs/templates':
    case '/api/v1/integrations/recipes':
      return ok([{ id: 'row', name: 'Fixture' }]);
    case '/api/v1/programs/drafts':
      return ok([{ id: 'draft', step: 1 }]);
    case '/api/v1/programs/keys/suggest?name=Fixture':
      return ok({ suggested: 'FIX', taken: [] });
    case '/api/v1/search/full?q=demo&type=tasks&limit=5':
      return ok({ query: 'demo', tasks: [], counts: { tasks: 0 } });
  }
  const prefix = '/api/v1/projects/' + projectId + '/';
  const scoped =
    path === '/api/v1/custom-fields?projectId=' + projectId
      ? 'fields'
      : path.startsWith(prefix)
        ? path.slice(prefix.length)
        : null;
  if (!scoped) return undefined;
  const response = (data: unknown) =>
    email === 'lucas@northwind-robotics.example'
      ? Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 })
      : ok(data);
  switch (scoped) {
    case 'activity':
      return response({ items: [item], nextCursor: null });
    case 'dependencies':
      return response([{ id: 'edge', blockingTaskId: 'a', blockedTaskId: 'b' }]);
    case 'goals':
      return response([{ id: 'goal', projectIds: [projectId] }]);
    case 'task-links':
      return response([{ id: 'link', taskId: 'task', projectId: null }]);
    case 'fields':
    case 'automations':
    case 'files':
    case 'forms':
    case 'links':
    case 'tasks':
    case 'updates':
    case 'views':
      return response([item]);
    default:
      return undefined;
  }
}
