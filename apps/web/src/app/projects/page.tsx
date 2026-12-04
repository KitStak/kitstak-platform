import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbLd, softwareApplicationLd } from '@/lib/seo';
import { ClosingSection } from '@/components/closing/closing-section';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { Chapter, TileGrid } from '@/components/product/chapter';
import { Faq } from '@/components/product/cta';
import { PriceBand } from '@/components/product/price-band';
import { ProductHero } from '@/components/product/product-hero';
import { SubNav } from '@/components/product/sub-nav';
import { ProjectViews } from '@/components/projects/project-views';
import {
  AUTOMATION_FEATURES,
  FAQ,
  LINK_DETAILS,
  PLANNING_TILES,
  PRICE_INCLUDED,
  PROJECT_VIEWS,
  SECTIONS,
  STACK_FEATURES,
  TASK_FEATURES,
} from '@/components/projects/projects-content';
import { CrossRecipes, CustomerCard, TemplateGrid } from '@/components/projects/projects-static-visuals';
import { QuickAdd } from '@/components/projects/quick-add';
import { RecipeBrowser } from '@/components/projects/recipe-browser';
import { DEMO_LABEL, ROUTES, START_LABEL, startFreeHref } from '@/components/site-links';
import { PROJECTS_CATALOG } from '@/generated/projects/catalog';

const START = startFreeHref('projects', 'product');

export const metadata: Metadata = {
  title: 'KitStak Projects - tasks and timelines for client work',
  description: `Tasks, ${PROJECTS_CATALOG.views.length} project views, timelines, templates and automations, linked to CRM deals and WMS orders.`,
  alternates: { canonical: '/projects' },
  openGraph: {
    title: 'KitStak Projects',
    description: 'Project and task management for client work.',
    url: 'https://kitstak.com/projects',
    siteName: 'KitStak',
    type: 'website',
  },
};

export default function ProjectsPage() {
  return (
    <>
      <Header />
      <main id="main">
        <JsonLd data={[softwareApplicationLd('projects'), breadcrumbLd([{ name: 'KitStak Projects', path: '/projects' }])]} />
        <ProductHero
          product="KitStak Projects"
          app="projects"
          title="Project and task management for client work"
          lead="Tasks, timelines and workload for the work between a client request and a delivery."
          primary={{ href: START, label: START_LABEL }}
          secondary={{ href: ROUTES.demo, label: DEMO_LABEL }}
          visual={<ProjectViews />}
        />
        <SubNav current="projects" sections={SECTIONS} cta={{ href: START, label: START_LABEL }} />

        <Chapter
          id="tasks"
          title="Tasks and quick add"
          lead="Capturing a task should take less time than deciding to. Type it the way you would say it. The quick add box on this page runs the same parser the app does."
          features={TASK_FEATURES}
          visual={<QuickAdd />}
        />

        <Chapter
          id="views"
          title="Views"
          lead="Timeline, board and workload look at the same tasks. A view can be saved."
          tone="sunken"
        >
          <TileGrid tiles={PROJECT_VIEWS} />
        </Chapter>

        <Chapter
          id="planning"
          title="Timelines and workload"
          lead="Dated work sits on a timeline. Incoming work sits in a queue. Workload shows who is carrying how much."
        >
          <TileGrid tiles={PLANNING_TILES} />
        </Chapter>

        <Chapter
          id="templates"
          title="Templates"
          lead="Each template arrives with its statuses, sections, dated tasks and rules, scheduled from the day you start. Save any project as a template of your own."
          tone="sunken"
        >
          <TemplateGrid />
        </Chapter>

        <Chapter
          id="automations"
          title="Automations"
          lead="Rules can open work in Projects when something happens in KitStak CRM or the WMS. The recipes shipped with the app are listed here."
          features={AUTOMATION_FEATURES}
          visual={<RecipeBrowser />}
          isFlipped
        />

        <Chapter
          id="stack"
          title="Linked to customers and orders"
          lead="Projects shares a customer list with the CRM and the WMS, so a task can point at the deal or the order it is for."
          features={STACK_FEATURES}
          visual={<CustomerCard />}
          tone="sunken"
        />

        <Chapter
          id="cross-app"
          title="Rules from the CRM and the WMS"
          lead="Workspace rules watch the CRM and the WMS and open the project or the task."
          visual={<CrossRecipes />}
          tone="sunken"
          isFlipped
        >
          <TileGrid tiles={LINK_DETAILS} columns={4} />
        </Chapter>

        <PriceBand product="projects" included={PRICE_INCLUDED} />

        <Faq items={FAQ} />
        <ClosingSection title="Try KitStak free for 14 days" startHref={START} />
      </main>
      <Footer />
    </>
  );
}
