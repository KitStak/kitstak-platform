/** Id helpers with no data behind them, safe in client bundles. */
import type { App } from './types';

export const PERMISSION_ID = /^[a-z]+\.[a-z0-9_]+\.[a-z0-9_]+$/;

export function appOf(id: string): App {
  return id.slice(0, id.indexOf('.')) as App;
}

/** Portal permissions belong to the organization, like Core ones. */
export function homeApp(app: App): App {
  return app === 'portal' ? 'core' : app;
}
