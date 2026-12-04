import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbLd, softwareApplicationLd } from '@/lib/seo';
import { ClosingSection } from '@/components/closing/closing-section';
import { BoardMorph } from '@/components/crm/board-morph';
import {
  ADMIN_TILES,
  AUTOMATION_FEATURES,
  BOARD_FEATURES,
  CONNECT,
  DASHBOARD_FEATURES,
  FAQ,
  PRICE_INCLUDED,
  SALES_FEATURES,
  SECTIONS,
  START_TILES,
  WORK_FEATURES,
} from '@/components/crm/crm-content';
import { ColumnWall, DashboardMock, PipelineView, UpdateThread } from '@/components/crm/crm-static-visuals';
import { RecipeBuilder } from '@/components/crm/recipe-builder';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { AccountLink } from '@/components/mock/account-link';
import { Chapter, TileGrid } from '@/components/product/chapter';
import { BundleBand, Faq } from '@/components/product/cta';
import { IntegrationWall } from '@/components/product/integrations';
import { PriceBand } from '@/components/product/price-band';
import { ProductHero } from '@/components/product/product-hero';
import { SubNav } from '@/components/product/sub-nav';
import { DEMO_LABEL, ROUTES, START_LABEL, startFreeHref } from '@/components/site-links';

export const metadata: Metadata = {
  title: 'KitStak CRM - accounts, deals and follow-ups',
  description: 'KitStak CRM keeps accounts, deals and follow-ups, with boards, a pipeline, automations and dashboards.',
  alternates: { canonical: '/crm' },
  openGraph: {
    title: 'KitStak CRM',
    description: 'CRM for accounts, deals and follow-ups.',
    url: 'https://kitstak.com/crm',
    siteName: 'KitStak',
    type: 'website',
  },
};

export default function CrmPage() {
  return (
    <>
      <Header />
      <main id="main">
        <JsonLd data={[softwareApplicationLd('crm'), breadcrumbLd([{ name: 'KitStak CRM', path: '/crm' }])]} />
        <ProductHero
          product="KitStak CRM"
          app="crm"
          title="CRM for accounts, deals and follow-ups"
          lead="KitStak CRM keeps leads, deals, accounts and follow-ups on boards your team sets up."
          primary={{ href: startFreeHref('crm', 'product'), label: START_LABEL }}
          secondary={{ href: ROUTES.demo, label: DEMO_LABEL }}
          visual={<BoardMorph />}
        />
        <SubNav current="crm" sections={SECTIONS} cta={{ href: startFreeHref('crm', 'product'), label: START_LABEL }} />

        <Chapter
          id="boards"
          title="Boards and views"
          lead="A board is a list of items with the columns you choose. Add a status, an owner, a value and a date and you have a pipeline. Change the columns and it is something else."
          features={BOARD_FEATURES}
          visual={<ColumnWall />}
        />

        <Chapter
          id="sales"
          title="Sales pipeline"
          lead="The CRM suite gives sales its own pages on top of the boards: a pipeline with a forecast, a page for every account, and a clean path from lead to deal."
          features={SALES_FEATURES}
          visual={<PipelineView />}
          tone="sunken"
          isFlipped
        />

        <Chapter
          id="automations"
          title="Automations"
          lead="Pick a recipe or write your own, test it against an item, then switch it on."
          features={AUTOMATION_FEATURES}
          visual={<RecipeBuilder />}
        />

        <Chapter
          id="dashboards"
          title="Dashboards"
          lead="A review reads from the boards, so it stays current."
          features={DASHBOARD_FEATURES}
          visual={<DashboardMock />}
          tone="sunken"
          isFlipped
        />

        <Chapter
          id="work"
          title="Follow-ups"
          lead="The conversation lives on the item, and the work assigned to you is in one place."
          features={WORK_FEATURES}
          visual={<UpdateThread />}
        />

        <Chapter
          id="start"
          title="Imports and duplicate handling"
          lead="Start from a template or from a spreadsheet. Duplicate customers can be found and merged on the sales records."
          tone="sunken"
        >
          <TileGrid tiles={START_TILES} columns={4} />
        </Chapter>

        <Chapter
          id="admin"
          title="Permissions"
          lead="Decide who sees what, keep a record of changes, and connect the CRM to other tools."
        >
          <TileGrid tiles={ADMIN_TILES} />
          <IntegrationWall groups={CONNECT} />
        </Chapter>

        <BundleBand
          from="crm"
          title="Warehouse data on each account"
          body="Add KitStak WMS and link an account to the customer the warehouse ships for."
          points={[
            'On-hand units and open shipment orders on the account page',
            'One customer list used by both apps',
            'One sign-in and one bill',
            'With Pulse, a won deal can show the profit on the jobs made from it',
          ]}
          visual={<AccountLink />}
        />

        <PriceBand product="crm" included={PRICE_INCLUDED} />
        <Faq items={FAQ} />
        <ClosingSection title="Try KitStak free for 14 days" startHref={startFreeHref('crm', 'product')} />
      </main>
      <Footer />
    </>
  );
}
