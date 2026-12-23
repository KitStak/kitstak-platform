/**
 * @kitstak/permissions: KitStak's central authorization (T-08, brief section 18.3). One registry of permissions
 * (`app.resource.action`), role templates per app, and the pure resolver every app's server checks go through.
 * Design and decisions: `docs/architecture/PERMISSION_REGISTRY.md`. Role assignments are loaded by each app per
 * request; this package never reads the database.
 */
export * from './types';
export * from './registry';
export * from './templates';
export * from './effective';
export * from './authorize';
export * from './grant';
export * from './sensitive';
