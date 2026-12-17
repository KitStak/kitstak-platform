import { z } from 'zod';
import { envelope, id } from './workflow-fields';

const status = z.object({
  targetType: id,
  title: z.string().nullable(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  url: z.string().nullable(),
});
const data = z.object({
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
function signal<
  const E extends string,
  const A extends string,
  const S extends string,
  const C extends string,
  P extends z.ZodType,
>(entity: E, action: A, source: S, consumer: C, payload: P) {
  return {
    source,
    consumers: [consumer],
    schema: z.object({ ...envelope(entity, action, source), payload }),
  } as const;
}
export const signalContracts = {
  'crm_record.status_changed.v1': signal('crm_record', 'status_changed', 'crm', 'projects', status),
  'warehouse_record.status_changed.v1': signal(
    'warehouse_record',
    'status_changed',
    'wms',
    'projects',
    status,
  ),
  'deal.won_wake.v1': signal(
    'deal',
    'won_wake',
    'crm',
    'projects',
    z.object({ title: z.string().nullable() }),
  ),
  'task.created.v1': signal(
    'task',
    'created',
    'projects',
    'projects',
    z.object({
      source: z.enum(['crm', 'wms', 'portal', 'ledger']),
      targetType: id,
      targetId: id,
      title: z.string(),
      after: z.string().nullable(),
      url: z.string().nullable(),
    }),
  ),
  'work_order.changed.v1': signal('work_order', 'changed', 'wms', 'pulse', data),
  'deal.stage_changed.v1': signal('deal', 'stage_changed', 'crm', 'pulse', data),
  'project.time_logged.v1': signal('project', 'time_logged', 'projects', 'pulse', data),
  'program.changed.v1': signal('program', 'changed', 'projects', 'pulse', data),
  'ledger_document.changed.v1': signal('ledger_document', 'changed', 'ledger', 'pulse', data),
} as const;
export type SignalKind = keyof typeof signalContracts;
export type Signal = z.infer<(typeof signalContracts)[SignalKind]['schema']>;
