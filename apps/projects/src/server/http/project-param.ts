import type { ProjectRefInput } from '../domain/access';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Resolve the same [key] segment for authorization and project detail reads. */
export function projectRef(value: string): ProjectRefInput {
  return UUID.test(value) ? { id: value } : { key: value };
}
