import { crmRecordReads, validCrmRecordRead } from './crm-record-reads';
import { projectsRecordReads, validProjectsRecordRead } from './projects-record-reads';
import { pulseRecordReads, validPulseRecordRead } from './pulse-record-reads';
import { wmsRecordReads, validWmsRecordRead } from './wms-record-reads';
import { wmsListReads, validWmsListRead } from './wms-list-reads';

export const recordReads = {
  ...crmRecordReads,
  ...projectsRecordReads,
  ...pulseRecordReads,
  ...wmsRecordReads,
  ...wmsListReads,
} as const;

export function validRecordRead(route: string, data: unknown, role: string, id?: string) {
  if (Object.hasOwn(crmRecordReads, route)) return validCrmRecordRead(route, data, role, id);
  if (Object.hasOwn(projectsRecordReads, route)) return validProjectsRecordRead(route, data, role, id);
  if (Object.hasOwn(pulseRecordReads, route)) return validPulseRecordRead(route, data, role, id);
  if (Object.hasOwn(wmsRecordReads, route)) return validWmsRecordRead(route, data, role, id);
  if (Object.hasOwn(wmsListReads, route)) return validWmsListRead(route, data, role, id);
  return false;
}
