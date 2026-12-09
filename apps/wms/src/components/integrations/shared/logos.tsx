'use client';

/** Channel / carrier logo tile and the "provider · store" cell used across logs and monitoring grids. */
import * as React from 'react';
import { CARRIERS, CHANNELS, monogramSvg, svgDataUri } from '@/lib/channel-catalog';
import { cn } from '@/lib/utils';
import { brandLogoAsset, brandMarkSvg } from './brand-marks';

const SANDBOX = { name: 'KitStak Sandbox', svg: monogramSvg('KS', '#2E6BE6') };

export function providerMeta(
  kind: 'channel' | 'carrier',
  key: string,
  isSandbox = false,
): { name: string; svg: string; brandKey: string | null } {
  if (isSandbox || key === 'kitstaks-sandbox')
    return kind === 'channel'
      ? {
          name: `${CHANNELS.find((c) => c.key === key)?.name ?? 'Store'} · Sandbox`,
          svg: SANDBOX.svg,
          brandKey: null,
        }
      : { ...SANDBOX, brandKey: null };
  const e = (kind === 'channel' ? CHANNELS : CARRIERS).find(
    (c) =>
      c.key === key ||
      (key === 'usps-stamps' && c.key === 'stamps-com') ||
      (key === 'custom' && c.key === 'custom-carrier'),
  );
  return e
    ? { name: e.name, svg: brandMarkSvg(kind, e.key, e.logoSvg), brandKey: e.key }
    : { name: key, svg: monogramSvg(key.slice(0, 2).toUpperCase(), '#475467'), brandKey: null };
}

/**
 * A brand logo at a square size: the official artwork when it ships under `public/logos/`, otherwise
 * the drawn tile (or `fallbackSvg` for the KitStak Sandbox). Transparent marks sit on a white tile.
 */
export function BrandLogo({
  kind,
  brandKey,
  fallbackSvg,
  size,
  alt = '',
  className,
}: {
  readonly kind: 'channel' | 'carrier';
  readonly brandKey: string | null;
  readonly fallbackSvg: string;
  readonly size: number;
  readonly alt?: string;
  readonly className?: string;
}) {
  const asset = brandKey ? brandLogoAsset(kind, brandKey) : null;
  if (!asset || asset.bleed) {
    const src = asset
      ? asset.src
      : svgDataUri(brandKey ? brandMarkSvg(kind, brandKey, fallbackSvg) : fallbackSvg);
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={alt}
        width={size}
        height={size}
        className={cn('shrink-0 object-cover', className)}
      />
    );
  }
  const pad = Math.max(asset.wide ? 1 : 2, Math.round(size * (asset.wide ? 0.05 : 0.14)));
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center border border-border bg-white',
        className,
      )}
      style={{ width: size, height: size, padding: pad }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={asset.src} alt={alt} className="h-full w-full object-contain" />
    </span>
  );
}

export function ProviderLogo({
  kind,
  provider,
  isSandbox,
  size = 20,
  className,
}: {
  readonly kind: 'channel' | 'carrier';
  readonly provider: string;
  readonly isSandbox?: boolean;
  readonly size?: number;
  readonly className?: string;
}) {
  const meta = providerMeta(kind, provider, isSandbox);
  return (
    <BrandLogo
      kind={kind}
      brandKey={meta.brandKey}
      fallbackSvg={meta.svg}
      size={size}
      alt={meta.name}
      className={cn('rounded', className)}
    />
  );
}

export function ProviderCell({
  kind,
  provider,
  isSandbox,
  label,
}: {
  readonly kind: 'channel' | 'carrier';
  readonly provider: string;
  readonly isSandbox?: boolean;
  readonly label?: string;
}) {
  const meta = providerMeta(kind, provider, isSandbox);
  // In grid cells a sandbox channel reads "Shopify" next to the blue KS sandbox tile (full "Shopify · Sandbox" on hover) so it fits.
  const short = label ?? (kind === 'channel' && isSandbox ? meta.name.replace(/ · Sandbox$/, '') : meta.name);
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5" title={meta.name}>
      <ProviderLogo kind={kind} provider={provider} isSandbox={isSandbox} />
      <span className="truncate">{short}</span>
    </span>
  );
}

export function providerOptions(kind: 'channel' | 'carrier'): readonly { value: string; label: string }[] {
  return (kind === 'channel' ? CHANNELS : CARRIERS).map((c) => ({ value: c.key, label: c.name }));
}
