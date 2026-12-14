import {
  House,
  CalendarCheck2,
  Inbox,
  TextSearch,
  FolderKanban,
  Repeat2,
  Factory,
  Target,
  BarChart3,
  Workflow,
  LayoutTemplate,
  ClipboardList,
  Settings2,
  type LucideIcon,
} from 'lucide-react';
import { routes } from '@/lib/routes';
import { programPageLive } from '@/features/programs/kit/live-pages';

/** One list for the command palette, G shortcuts and both sidebar layouts. */
export function navigation(directory = programPageLive('directory'), floor = programPageLive('floor')) {
  const pages: {
    value: string;
    label: string;
    href: string;
    icon: LucideIcon;
    keywords: string[];
    chord?: string;
  }[] = [
    {
      value: 'home',
      label: 'Home',
      href: routes.home(),
      icon: House,
      keywords: ['dashboard', 'start', 'today'],
      chord: 'H',
    },
    {
      value: 'my-work',
      label: 'My work',
      href: routes.myWork(),
      icon: CalendarCheck2,
      keywords: ['my tasks', 'assigned', 'todo'],
      chord: 'M',
    },
    {
      value: 'inbox',
      label: 'Inbox',
      href: routes.inbox(),
      icon: Inbox,
      keywords: ['notifications', 'mentions'],
      chord: 'I',
    },
    {
      value: 'search',
      label: 'Search',
      href: routes.search(),
      icon: TextSearch,
      keywords: ['find', 'comments'],
      chord: 'S',
    },
    {
      value: 'projects',
      label: 'Projects',
      href: routes.projects(),
      icon: FolderKanban,
      keywords: ['portfolio', 'all projects'],
      chord: 'P',
    },
    ...(directory
      ? [
          {
            value: 'programs',
            label: 'Programs',
            href: routes.programs(),
            icon: Repeat2,
            keywords: ['program', 'recurring', 'kitting', 'repeat work'],
            chord: 'R',
          },
        ]
      : []),
    ...(floor
      ? [
          {
            value: 'floor-today-page',
            label: 'Floor today',
            href: routes.programsToday(),
            icon: Factory,
            keywords: ['floor', 'today', 'runs', 'production'],
            chord: 'F',
          },
        ]
      : []),
    {
      value: 'goals',
      label: 'Goals',
      href: routes.goals(),
      icon: Target,
      keywords: ['okr', 'objectives'],
      chord: 'G',
    },
    {
      value: 'dashboards',
      chord: 'D',
      label: 'Dashboards',
      href: routes.dashboards(),
      icon: BarChart3,
      keywords: ['reports', 'charts'],
    },
    {
      value: 'automations',
      chord: 'A',
      label: 'Automations',
      href: routes.automations(),
      icon: Workflow,
      keywords: ['rules', 'when then'],
    },
    {
      value: 'templates',
      chord: 'T',
      label: 'Templates',
      href: routes.templates(),
      icon: LayoutTemplate,
      keywords: ['blueprints'],
    },
    {
      value: 'forms',
      label: 'Forms',
      href: routes.forms(),
      icon: ClipboardList,
      keywords: ['intake', 'request form', 'survey'],
    },
    {
      value: 'settings',
      label: 'Settings',
      href: routes.settings(),
      icon: Settings2,
      keywords: ['preferences', 'workspace'],
    },
  ];
  return pages;
}
export function shortcut(key: string) {
  return navigation().find((page) => page.chord === key.toUpperCase())?.href;
}

export function matchesPage(href: string, path: string) {
  if (path === href) return true;
  if (href === '/' || href === routes.forms()) return false;
  if (href === routes.programs() && (path === '/programs/today' || path.startsWith('/programs/today/')))
    return false;
  return path.startsWith(href + '/');
}

export function canCreateProject(permitted: boolean, readOnly: boolean) {
  return permitted && !readOnly;
}

export function sidebarPages(running: number, pages = navigation()) {
  const primary = ['home', 'my-work', 'inbox', 'projects', 'programs', 'floor-today-page'];
  return {
    primary: pages.filter(
      (p) => primary.includes(p.value) && (p.value !== 'floor-today-page' || running > 0),
    ),
    secondary: pages.filter(
      (p) => !primary.includes(p.value) && p.value !== 'search' && p.value !== 'settings',
    ),
    settings: pages.find((p) => p.value === 'settings')!,
  };
}
