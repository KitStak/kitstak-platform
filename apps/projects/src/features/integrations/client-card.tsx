'use client';
/**
 * The client card on the project Overview. It names the customer this project serves, the deal this project
 * delivers and the risks that only show up across apps ("Deal close date is Nov 30 but 3 open tasks are due
 * after it"). The customer's name opens the entity panel (`@kitstak/ui/entity-panel`): one tab per app that
 * knows the customer, with only the sections the server resolved for this person (plan, role and scope), so a
 * locked app adds nothing and a view only app is read only.
 *
 * Hidden when the project has no linked customer, account or deal. A connected app with nothing linked yet
 * offers the action that fixes it ("Link the CRM deal", "Connect WMS client").
 */
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpRight, Link2, RefreshCw } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { EntityPanelLink, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { Button, IconButton, Skeleton, cn } from '@/components/ui';
import { buttonVariants } from '@/components/ui/button';
import { apiGet, apiPath } from '@/lib/api-client';
import { formatRelative } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { qk } from '@/lib/query-keys';
import type { IntegrationTargetType } from '@/lib/constants';
import type { Customer360, Customer360Risk } from '@/server/integrations/customer360';
import type { CustomerPanel } from '@/server/integrations/entity-panel/customer';
import { LinkRecordDialog } from './link-record-dialog';
import { RecordStatus, SiblingAppMark } from './record-chip';
import { customer360Key, useCustomer360 } from './use-customer-360';

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** Where a panel action goes: the record in its own app, which checks the person again. */
export function panelActionHref(
  sections: readonly Pick<EntityPanelSection, 'id' | 'content'>[],
  sectionId: string,
  actionId: string,
): string | undefined {
  if (actionId !== 'edit') return undefined;
  return sections.find((section) => section.id === sectionId)?.content?.href;
}

function EmptyAction({
  app,
  text,
  action,
}: {
  readonly app: 'crm' | 'wms';
  readonly text: string;
  readonly action: ReactNode;
}) {
  return (
    <div
      className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border-default px-3 py-3"
      data-testid={`c360-empty-${app}`}
    >
      <p className="text-sm text-fg-secondary">{text}</p>
      {action}
    </div>
  );
}

function Deal({
  data,
  canEdit,
  onLink,
}: {
  readonly data: Customer360;
  readonly canEdit: boolean;
  readonly onLink: (type: IntegrationTargetType) => void;
}) {
  const deal = data.crm?.headline ?? null;
  if (!deal) {
    const who = data.account?.name ?? data.customer?.name ?? 'this client';
    return (
      <EmptyAction
        app="crm"
        text={
          data.crmReady
            ? `No CRM deal is linked to this project yet. Link the deal for ${who} to see its stage and value here.`
            : `Your CRM has no deals pipeline yet. Set one up from a template, then link the deal for ${who}.`
        }
        action={
          !data.crmReady && !data.readOnly.crm ? (
            <a
              href={data.urls.crmTemplates}
              {...external}
              className={buttonVariants({ size: 'sm', variant: 'secondary' })}
              data-testid="c360-setup-crm"
            >
              <SiblingAppMark app="crm" />
              Set up CRM
              <ArrowUpRight aria-hidden />
            </a>
          ) : canEdit ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onLink('crm_item')}
              data-testid="c360-link-deal"
            >
              <Link2 aria-hidden />
              Link the CRM deal
            </Button>
          ) : (
            <a
              href={data.urls.crm}
              {...external}
              className="text-sm font-medium text-primary-text hover:underline"
            >
              Open CRM
            </a>
          )
        }
      />
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-testid="c360-crm">
      <a
        href={deal.url}
        {...external}
        className="group/headline flex min-w-0 items-center gap-2 rounded-md px-2.5 py-1 hover:bg-hover"
        data-testid="c360-deal-name"
      >
        <SiblingAppMark app="crm" size={14} />
        <span className="min-w-0 truncate text-md font-semibold text-fg">{deal.name}</span>
        {deal.linked ? (
          <span className="shrink-0 rounded-sm bg-primary-subtle px-1.5 py-px text-2xs font-semibold text-primary-text">
            This project
          </span>
        ) : null}
        <ArrowUpRight
          aria-hidden
          className="size-3.5 shrink-0 text-icon opacity-0 transition-opacity group-hover/headline:opacity-100"
        />
      </a>
      {deal.stage ? <RecordStatus status={deal.stage} className="text-sm" /> : null}
      {deal.amount !== null ? (
        <span className="text-sm text-fg-secondary tabular-nums" data-testid="c360-deal-value">
          {formatMoney(deal.amount, deal.currency)}
        </span>
      ) : null}
    </div>
  );
}

function Warehouse({
  data,
  canEdit,
  onLink,
}: {
  readonly data: Customer360;
  readonly canEdit: boolean;
  readonly onLink: (type: IntegrationTargetType) => void;
}) {
  // A connected client's numbers are in the panel; the card only offers the missing step.
  if (data.wms) return null;
  const name = data.customer?.name;
  return (
    <EmptyAction
      app="wms"
      text={
        name
          ? `${name} is not set up as a client in WMS yet. Connect the client to see receipts, orders and shipments.`
          : 'No WMS client is connected to this project yet. Connect the client to see receipts, orders and shipments.'
      }
      action={
        name ? (
          <a
            href={`${data.urls.wms}/clients`}
            {...external}
            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            data-testid="c360-connect-wms"
          >
            <SiblingAppMark app="wms" size={14} />
            Connect WMS client
          </a>
        ) : canEdit ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onLink('core_customer')}
            data-testid="c360-connect-wms"
          >
            <Link2 aria-hidden />
            Connect WMS client
          </Button>
        ) : null
      }
    />
  );
}

function RiskList({ risks }: { readonly risks: readonly Customer360Risk[] }) {
  if (risks.length === 0) return null;
  return (
    <ul
      className="flex flex-col gap-1 border-b border-border-subtle bg-warning-subtle/40 px-4 py-2"
      aria-label="Risks from other apps"
      data-testid="c360-risks"
    >
      {risks.map((risk) => (
        <li key={risk.id} className="flex min-w-0 items-start gap-2 text-sm">
          <AlertTriangle
            aria-hidden
            className={cn(
              'mt-0.5 size-3.5 shrink-0',
              risk.tone === 'danger' ? 'text-danger-text' : 'text-warning-text',
            )}
          />
          <span className="min-w-0 flex-1 text-fg" data-testid="c360-risk">
            {risk.text}
          </span>
          {risk.href ? (
            <a
              href={risk.href}
              {...external}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-fg-secondary hover:bg-hover hover:text-fg"
            >
              <SiblingAppMark app={risk.app} size={11} />
              {risk.app === 'crm' ? 'Open in CRM' : 'Open in WMS'}
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The customer's name as the button that opens their panel. */
export function CustomerPanelLink({
  customer,
}: {
  readonly customer: { readonly id: string; readonly name: string; readonly code?: string };
}) {
  const [sections, setSections] = useState<readonly EntityPanelSection[]>([]);
  const load = useCallback(async () => {
    const panel = await apiGet<CustomerPanel>(apiPath(`customers/${encodeURIComponent(customer.id)}/panel`));
    setSections(panel.sections);
    return panel.sections;
  }, [customer.id]);
  const actionHref = useCallback(
    (sectionId: string, actionId: string) => panelActionHref(sections, sectionId, actionId),
    [sections],
  );
  return (
    <EntityPanelLink
      subject={{ kind: 'Customer', name: customer.name, code: customer.code }}
      load={load}
      actionHref={actionHref}
      className="truncate"
      data-testid="c360-open-panel"
    />
  );
}

export function ClientCard({
  projectKey,
  projectId,
  canEdit = false,
}: {
  readonly projectKey: string;
  /** Needed for the "Link the CRM deal" / "Connect WMS client" actions. */
  readonly projectId?: string;
  readonly canEdit?: boolean;
}) {
  const query = useCustomer360(projectKey);
  const queryClient = useQueryClient();
  const [linking, setLinking] = useState<IntegrationTargetType | null>(null);
  if (query.isPending) {
    return (
      <section
        aria-busy="true"
        aria-label="Loading client"
        className="rounded-xl border border-border-subtle bg-panel p-4 shadow-xs lg:col-span-2"
      >
        <Skeleton width={180} height={14} />
        <Skeleton className="mt-3" height={32} rounded="md" />
      </section>
    );
  }
  const data = query.data;
  // Hidden when the project serves no known customer (no customer, account or deal linked).
  if (!data || (!data.customer && !data.account && !data.crm)) return null;
  if (!data.available.crm && !data.available.wms) return null;
  const name = data.customer?.name ?? data.account?.name ?? data.crm?.headline?.name ?? 'Client';
  const editable = canEdit && Boolean(projectId);

  return (
    <section
      aria-labelledby="c360-title"
      className="overflow-hidden rounded-xl border border-border-subtle bg-panel shadow-xs lg:col-span-2"
      data-testid="customer-360"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border-subtle px-4 py-3">
        <h2 id="c360-title" className="flex min-w-0 items-center gap-2 text-md font-semibold text-fg">
          {data.customer ? (
            <CustomerPanelLink customer={data.customer} />
          ) : (
            <span className="truncate">{name}</span>
          )}
          {data.customer ? (
            <span className="shrink-0 rounded-sm bg-sunken px-1.5 py-px text-2xs font-semibold tracking-[0.08em] text-fg-secondary">
              {data.customer.code}
            </span>
          ) : null}
        </h2>
        <span className="text-xs text-fg-muted">Client</span>
        <span className="ml-auto flex items-center gap-1">
          <span className="hidden text-xs text-fg-muted sm:inline">
            Updated {formatRelative(data.checkedAt)}
          </span>
          <IconButton
            size="sm"
            label={`Refresh. Updated ${formatRelative(data.checkedAt)}, and again whenever you come back to this tab`}
            icon={<RefreshCw aria-hidden className={cn(query.isFetching && 'animate-spin')} />}
            onClick={() => void query.refetch()}
            data-testid="c360-refresh"
          />
        </span>
      </header>
      <RiskList risks={data.risks} />
      <div className="flex flex-col gap-3 p-3 empty:hidden">
        {data.available.crm ? (
          <Deal data={data} canEdit={editable && !data.readOnly.crm} onLink={setLinking} />
        ) : null}
        {data.available.wms ? (
          <Warehouse data={data} canEdit={editable && !data.readOnly.wms} onLink={setLinking} />
        ) : null}
      </div>
      {projectId ? (
        <LinkRecordDialog
          open={linking !== null}
          onOpenChange={(open) => {
            if (!open) setLinking(null);
          }}
          owner={{ projectId }}
          initialType={linking ?? undefined}
          onLinked={() => {
            void queryClient.invalidateQueries({ queryKey: customer360Key(projectKey) });
            void queryClient.invalidateQueries({ queryKey: qk.project(projectKey) });
          }}
        />
      ) : null}
    </section>
  );
}
