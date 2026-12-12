/**
 * The "Connected apps" row on a WMS client (fix list F-68): one entry per KitStak app the client
 * can be connected to. A linked app shows a chip that opens the record there; an app that is
 * available but not linked yet shows a prompt to link it. An app this organization or person
 * cannot use is left out. An app that is view only (`readOnly`, CR-4, F-127) keeps its chips and
 * gets no prompt, since every prompt makes a link or a record there. Pure, so the rules are
 * tested without a page.
 */
import { pulseUrls } from '@kitstak/pulse-bridge/urls';

export type ClientAppId = 'crm' | 'projects' | 'pulse';

export interface ClientAppLink {
  readonly app: ClientAppId;
  readonly state: 'linked' | 'prompt';
  /** "CRM", "Projects", "Pulse". */
  readonly appLabel: string;
  /** Chip text ("Glow Co. LLC", "2 projects") or the prompt ("Link to CRM"). */
  readonly label: string;
  /** Where the chip or prompt goes. Null for a prompt that opens a picker here (CRM). */
  readonly href: string | null;
}

export interface ClientAppLinksInput {
  readonly client: { readonly id: string; readonly name: string };
  readonly crm?: {
    readonly available: boolean;
    readonly readOnly?: boolean;
    readonly accounts: readonly { readonly name: string; readonly url: string }[];
  } | null;
  readonly projects?: {
    readonly available: boolean;
    readonly readOnly?: boolean;
    readonly projectsUrl: string;
    readonly filteredUrl: string;
    readonly projects: readonly { readonly archived?: boolean; readonly status?: string }[];
  } | null;
  readonly pulse?: {
    readonly available: boolean;
    readonly readOnly?: boolean;
    readonly pulseUrl: string;
    readonly client: { readonly name: string; readonly url: string } | null;
  } | null;
}

export function clientAppLinks(input: ClientAppLinksInput): readonly ClientAppLink[] {
  const out: ClientAppLink[] = [];
  const { client, crm, projects, pulse } = input;
  if (crm?.available) {
    if (crm.accounts.length > 0) {
      for (const account of crm.accounts)
        out.push({ app: 'crm', state: 'linked', appLabel: 'CRM', label: account.name, href: account.url });
    } else if (!crm.readOnly) {
      out.push({ app: 'crm', state: 'prompt', appLabel: 'CRM', label: 'Link to CRM', href: null });
    }
  }
  if (projects?.available) {
    const live = projects.projects.filter((project) => !project.archived && project.status !== 'completed');
    if (projects.projects.length > 0) {
      const count = live.length > 0 ? live.length : projects.projects.length;
      const noun = live.length > 0 ? 'active' : '';
      out.push({
        app: 'projects',
        state: 'linked',
        appLabel: 'Projects',
        label: `${count} ${noun ? `${noun} ` : ''}${count === 1 ? 'project' : 'projects'}`,
        href: projects.filteredUrl,
      });
    } else if (!projects.readOnly) {
      const params = new URLSearchParams({ customer: client.id, name: client.name });
      out.push({
        app: 'projects',
        state: 'prompt',
        appLabel: 'Projects',
        label: 'Start a project',
        href: `${projects.projectsUrl}/projects/new?${params.toString()}`,
      });
    }
  }
  if (pulse?.available && (pulse.client || !pulse.readOnly)) {
    out.push(
      pulse.client
        ? {
            app: 'pulse',
            state: 'linked',
            appLabel: 'Pulse',
            label: pulse.client.name,
            href: pulse.client.url,
          }
        : {
            app: 'pulse',
            state: 'prompt',
            appLabel: 'Pulse',
            label: 'Link to Pulse',
            href: pulseUrls(pulse.pulseUrl).byLink('wms_client', client.id),
          },
    );
  }
  return out;
}
