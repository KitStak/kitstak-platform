'use client';
/**
 * Recent shipments (SPEC 8.3, fix F-65): the newest orders the warehouse shipped for the job's
 * warehouse client, with carrier and tracking. Read only: the units shipped each day and the label
 * cost the warehouse paid already reach the job through the warehouse sync; this panel shows the
 * orders behind them. Hidden when the job has no warehouse client.
 */
import { ExternalLink } from 'lucide-react';
import { Skeleton, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { formatMoney, formatNumber } from '@/lib/format';
import { useJobShipments } from '@/lib/hooks/use-data';
import { shortDate } from '@/lib/profit/calendar';
import type { JobDetailDTO, JobShipmentDTO } from '@/lib/types';
import { LoadError } from './job-ui';

function labelWords(row: JobShipmentDTO, money: boolean): string {
  if (!row.paidByWarehouse) return 'Someone else pays';
  if (!money) return 'We pay';
  return row.labelCents !== null ? formatMoney(row.labelCents) : 'No label';
}

export function JobShipments({
  job,
  seesMoney,
}: {
  readonly job: Pick<JobDetailDTO, 'number'>;
  readonly seesMoney: boolean;
}) {
  const query = useJobShipments(job.number);
  if (query.isPending) return <Skeleton className="h-32 w-full" />;
  if (query.isError) return <LoadError what="the recent shipments" onRetry={() => void query.refetch()} />;
  const data = query.data;
  if (!data.linked) return null;
  const money = seesMoney && !data.moneyHidden;
  return (
    <Panel title="Recent shipments" bodyClassName="flex flex-col gap-3 p-4 min-w-0" className="min-w-0">
      <p className="text-sm text-fg-secondary">
        What the warehouse shipped for {data.clientName ?? 'this client'}. Units shipped each day show on the
        work log, and the label cost the warehouse paid is a job cost. Read only: change orders in the
        warehouse app.
      </p>
      {!data.available ? (
        <p className="text-sm text-fg-muted" data-testid="shipments-unavailable">
          The warehouse cannot be read right now. Try again later.
        </p>
      ) : data.rows.length === 0 ? (
        <p className="text-sm text-fg-muted" data-testid="shipments-empty">
          Nothing has shipped for this client yet.
        </p>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <Table aria-label="Recent shipments" data-testid="job-shipments">
            <TableHead>
              <TableRow className="hover:bg-transparent">
                <TableHeaderCell>Order</TableHeaderCell>
                <TableHeaderCell>Shipped</TableHeaderCell>
                <TableHeaderCell>Carrier</TableHeaderCell>
                <TableHeaderCell>Tracking</TableHeaderCell>
                <TableHeaderCell numeric>Units</TableHeaderCell>
                <TableHeaderCell numeric>Label</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {data.rows.map((row) => (
                <TableRow key={row.orderId}>
                  <TableCell>
                    {row.url ? (
                      <a
                        href={row.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-fg-link hover:underline"
                      >
                        {row.orderCode}
                        <ExternalLink aria-hidden className="size-3" />
                        <span className="sr-only">(opens in a new tab)</span>
                      </a>
                    ) : (
                      row.orderCode
                    )}
                    {row.status !== 'Shipped' ? (
                      <span className="ml-1 text-xs text-fg-muted">{row.status}</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {row.shippedOn ? shortDate(row.shippedOn) : ''}
                  </TableCell>
                  <TableCell>{[row.carrier, row.service].filter(Boolean).join(', ')}</TableCell>
                  <TableCell className="tabular-nums">{row.trackingNumber ?? ''}</TableCell>
                  <TableCell numeric className="tabular-nums">
                    {formatNumber(row.units, { maxDigits: 0 })}
                  </TableCell>
                  <TableCell numeric className={row.paidByWarehouse ? 'tabular-nums' : 'text-fg-muted'}>
                    {labelWords(row, money)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Panel>
  );
}
