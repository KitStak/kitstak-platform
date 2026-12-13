/** Every app's role templates. Each app's own list is in `./apps/<app>`. */
import { TEMPLATES as CORE } from './apps/core';
import { TEMPLATES as CRM } from './apps/crm';
import { TEMPLATES as CREW } from './apps/crew';
import { TEMPLATES as LEDGER } from './apps/ledger';
import { TEMPLATES as PROJECTS } from './apps/projects';
import { TEMPLATES as PULSE } from './apps/pulse';
import { TEMPLATES as WMS } from './apps/wms';
import type { RoleTemplate } from './types';

export const TEMPLATES: readonly RoleTemplate[] = [
  ...LEDGER,
  ...CREW,
  ...PULSE,
  ...PROJECTS,
  ...WMS,
  ...CORE,
  ...CRM,
];
