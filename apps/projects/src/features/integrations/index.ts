/**
 * Integrations UI (owner: integrations team). Client components only; safe to import from
 * other client components through this index or by path:
 *
 *   RecordChip / RecordStatus / SiblingAppMark   linked CRM/WMS record chip with live status colour
 *   LinkRecordDialog                             pick a record of any connected kind and link it
 *   RecordLinkDialog                             program, build and project links (core.record_links)
 *   LinkPulseJobDialog                           bill a program or build to a Pulse job
 *   LinkedRecordChip                             a link graph record with its relation (Bills to, Related)
 *   LinkedRecordsList                            list/chips of a task's or project's links, auto-refreshes stale statuses
 *   ClientCard                                   a project's customer, its deal and cross app risks (Overview)
 *   CustomerPanelLink                            a customer's name that opens their entity panel
 *   statusTone / TONE_COLOR / targetApp          pure helpers (status meaning → colour, type → app)
 *
 * Server reads live in src/server/integrations; data hooks in src/lib/hooks/use-data.ts
 * (useIntegrationStatus, useIntegrationSearch, useLinkedWork).
 */
export {
  RecordChip,
  RecordStatus,
  SiblingAppMark,
  LinkedRecordChip,
  LinkedRecordMark,
  type RecordChipTarget,
  type LinkedRecordChipProps,
} from './record-chip';
export {
  LinkRecordDialog,
  RecordLinkDialog,
  type LinkOwner,
  type RecordLinkDialogProps,
  type RecordLinkKind,
} from './link-record-dialog';
export {
  LinkPulseJobDialog,
  usePulseJobSearch,
  type PulseJobPick,
  type PulseLinkTarget,
} from './link-pulse-job-dialog';
export { LinkedRecordsList } from './linked-records-list';
export { statusTone, TONE_COLOR, targetApp, type StatusTone } from './status-tone';
export { ClientCard, CustomerPanelLink } from './client-card';
export { useCustomer360, customer360Key } from './use-customer-360';
