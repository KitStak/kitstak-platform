import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'KitStak',
    short_name: 'KitStak',
    description: 'Warehouse and job-profit software for 3PL, kitting and contract packaging.',
    start_url: '/',
    display: 'browser',
    background_color: '#0a1628',
    theme_color: '#0a1628',
    icons: [{ src: '/brand/kitstak-icon-512.png', sizes: '512x512', type: 'image/png' }],
  };
}
