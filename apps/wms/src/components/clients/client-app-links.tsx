'use client';

/**
 * "Connected apps" on a WMS client (fix list F-68): a chip for each KitStak app this client is
 * linked to (the CRM account, the Projects work, the Pulse client), and a prompt for each app that
 * is available but not linked yet. "Link to CRM" picks an existing CRM account here; "Link to
 * Pulse" opens Pulse on this client (its job, or a new job with the client filled in); "Start a
 * project" opens a new project in Projects with the client filled in. Hidden when no app is
 * available.
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Link2 } from 'lucide-react';
import { CrmAccountPicker } from '@/components/crm/crm-account-picker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogHeader } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { apiRequest, isApiError } from '@/lib/api-client';
import { clientAppLinks, type ClientAppLink } from '@/lib/client-app-links';
import { useApiQuery } from '@/lib/query-client';
import type { CrmAccountRef, ClientCrmDto } from '@/server/crm/accounts';
import type { ClientProjectsDto } from '@/server/projects/bridge';
import type { ClientPulseDto } from '@/server/pulse/bridge';

const QUIET = { staleTime: 15_000, refetchOnWindowFocus: true, retry: false } as const;

function Chip({ link }: { readonly link: ClientAppLink }) {
  return (
    <a
      href={link.href ?? undefined}
      target="_blank"
      rel="noopener noreferrer"
      className="group inline-flex max-w-[280px] items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-body hover:border-border-strong"
      data-testid={`client-app-link-${link.app}`}
    >
      <span className="font-medium text-secondary">{link.appLabel}</span>
      <span className="truncate text-foreground">{link.label}</span>
      <ArrowUpRight aria-hidden className="size-3 shrink-0 opacity-60 group-hover:opacity-100" />
    </a>
  );
}

export function ClientAppLinks({
  client,
  canEdit,
}: {
  readonly client: { readonly id: string; readonly name: string };
  readonly canEdit: boolean;
}) {
  const id = encodeURIComponent(client.id);
  const crm = useApiQuery<ClientCrmDto>(['client-crm', client.id], `/api/clients/${id}/crm`, QUIET);
  // The same queries as the Projects and Pulse strips, so nothing is fetched twice.
  const projects = useApiQuery<ClientProjectsDto>(
    ['client-projects', client.id],
    `/api/clients/${id}/projects`,
    QUIET,
  );
  const pulse = useApiQuery<ClientPulseDto>(['client-pulse', client.id], `/api/clients/${id}/pulse`, QUIET);
  const queryClient = useQueryClient();
  const [picking, setPicking] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const links = clientAppLinks({
    client,
    crm: crm.data?.data ?? null,
    projects: projects.data?.data ?? null,
    pulse: pulse.data?.data ?? null,
  });
  if (links.length === 0) return null;
  const linked = links.filter((link) => link.state === 'linked');
  const prompts = links.filter((link) => link.state === 'prompt');

  const link = async (account: CrmAccountRef) => {
    setBusyId(account.id);
    try {
      await apiRequest<ClientCrmDto>(`/api/clients/${id}/crm`, {
        method: 'POST',
        body: { itemId: account.id },
      });
      await queryClient.invalidateQueries({ queryKey: ['client-crm', client.id] });
      await queryClient.invalidateQueries({ queryKey: ['crm-accounts'] });
      toast.success('Linked to CRM', `${client.name} is linked to ${account.name}.`);
      setPicking(false);
    } catch (error) {
      toast.error(
        "Couldn't link the CRM account",
        isApiError(error) ? error.message : 'Something went wrong',
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label="Connected apps"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3 shadow-xs"
      data-testid="client-app-links"
    >
      <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
        <Link2 aria-hidden className="size-4 text-secondary" />
        Connected apps
      </span>
      {linked.map((item) => (
        <Chip key={`${item.app}-${item.label}`} link={item} />
      ))}
      {prompts.length > 0 ? (
        <span className="text-sm text-secondary">
          {linked.length === 0 ? 'Not linked to the other apps yet.' : 'Also link:'}
        </span>
      ) : null}
      {prompts.map((item) =>
        item.app === 'crm' ? (
          canEdit ? (
            <Button
              key="crm"
              size="sm"
              variant="secondary"
              onClick={() => setPicking(true)}
              data-testid="client-app-prompt-crm"
            >
              {item.label}
            </Button>
          ) : null
        ) : (
          <a
            key={item.app}
            href={item.href ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline"
            data-testid={`client-app-prompt-${item.app}`}
          >
            {item.label}
            <ArrowUpRight aria-hidden className="size-3" />
          </a>
        ),
      )}
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent size="sm">
          <DialogHeader title="Link to CRM" description={`Pick the CRM account for ${client.name}.`} />
          <DialogBody>
            <CrmAccountPicker
              onPick={(account) => void link(account)}
              currentClientId={client.id}
              busyId={busyId}
              autoFocus
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </section>
  );
}
