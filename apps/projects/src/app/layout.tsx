import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import { Providers } from './providers';
import { ThemeScript } from './theme-script';
import { EarlyKeysScript } from '@/features/command/early-keys';
import '@/styles/globals.css';
import { appOriginsFromEnv } from '@kitstak/ui/app-urls';

/** Sibling-app origins for the cross-app theme handoff; production builds never fall back to localhost (F-70). */
const APP_ORIGINS = appOriginsFromEnv();
const SIBLING_APP_URLS = [
  APP_ORIGINS.portal,
  APP_ORIGINS.crm,
  APP_ORIGINS.wms,
  APP_ORIGINS.pulse,
  APP_ORIGINS.crew,
  APP_ORIGINS.ledger,
];

/* KitStak type: Inter for all UI text and headings (same face as Portal, CRM and WMS). */
const inter = Inter({ variable: '--font-inter', subsets: ['latin'], display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'KitStak Projects', template: '%s · KitStak Projects' },
  description:
    'KitStak Projects: plan work, assign tasks and hit every deadline, together with your CRM and warehouse.',
  robots: { index: false, follow: false },
  applicationName: 'KitStak Projects',
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4f1e9' },
    { media: '(prefers-color-scheme: dark)', color: '#0d0e10' },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // data-theme is set by THEME_INIT_SCRIPT before hydration, so the attribute differs from SSR on purpose.
    <html lang="en" className={`${inter.variable} h-full`} suppressHydrationWarning>
      <head>
        <ThemeScript />
        <EarlyKeysScript />
      </head>
      <body className="min-h-full">
        <Providers siblingUrls={SIBLING_APP_URLS}>{children}</Providers>
      </body>
    </html>
  );
}
