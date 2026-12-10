'use client';

/**
 * Shipping methods tab of the Edit store connection drawer (F-51). Downloaded orders always show
 * the store's shipping method (for example Shopify "Standard" or "Express") as the requested
 * option; a method mapped here also sets the order's carrier and service. Part of the drawer's
 * Save (connection settings `orders.shippingMethods`).
 */
import * as React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { useApiQuery } from '@/lib/query-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

export interface ShippingMethodMapping {
  readonly storeMethod: string;
  readonly carrierServiceId: string;
}

const serviceSchema = z.object({
  id: z.string(),
  label: z.string(),
  sublabel: z.string().nullish(),
  meta: z.object({ carrierCode: z.string().nullish() }).partial().nullish(),
});

function useCarrierServiceOptions(clientId: string) {
  const query = useApiQuery<unknown>(
    ['picker', 'carrier-services', clientId, 'all'],
    '/api/pickers/carrier-services',
    { query: { clientId, limit: 500 } },
  );
  const raw: unknown[] = Array.isArray(query.data?.data) ? (query.data?.data as unknown[]) : [];
  const options = raw.flatMap((r) => {
    const p = serviceSchema.safeParse(r);
    if (!p.success) return [];
    const carrier = p.data.meta?.carrierCode;
    return [
      {
        value: p.data.id,
        label: carrier ? `${carrier} · ${p.data.label}` : p.data.label,
        description: p.data.sublabel ?? undefined,
      },
    ];
  });
  return { options, loading: query.isPending };
}

export function ShippingMethodsPanel({
  clientId,
  value,
  onChange,
  errors,
}: {
  readonly clientId: string;
  readonly value: readonly ShippingMethodMapping[];
  readonly onChange: (next: ShippingMethodMapping[]) => void;
  /** Save errors keyed `settings.orders.shippingMethods.<i>.<field>`. */
  readonly errors: Readonly<Record<string, string>>;
}) {
  const { options, loading } = useCarrierServiceOptions(clientId);
  const set = (i: number, patch: Partial<ShippingMethodMapping>) =>
    onChange(value.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const err = (i: number, field: keyof ShippingMethodMapping) =>
    errors[`settings.orders.shippingMethods.${i}.${field}`];
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface px-4 py-3">
      <div>
        <h3 className="text-xs font-semibold text-secondary">Shipping methods</h3>
        <p className="text-2xs text-secondary">
          Downloaded orders show the store&apos;s shipping method as the requested option. Map a method to a
          carrier service to also set the order&apos;s carrier and service. Use the method name exactly as the
          store shows it at checkout, for example Standard or Express.
        </p>
      </div>
      {value.length === 0 ? (
        <p className="text-sm text-secondary">No shipping methods mapped yet.</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Shipping method mappings">
          {value.map((m, i) => (
            <li key={i} className="grid grid-cols-[1fr_1fr_auto] items-start gap-2">
              <div>
                <Input
                  aria-label={`Store shipping method ${i + 1}`}
                  placeholder="Store shipping method"
                  value={m.storeMethod}
                  aria-invalid={Boolean(err(i, 'storeMethod')) || undefined}
                  onChange={(e) => set(i, { storeMethod: e.target.value })}
                />
                {err(i, 'storeMethod') ? (
                  <p role="alert" className="mt-1 text-xs text-danger">
                    {err(i, 'storeMethod')}
                  </p>
                ) : null}
              </div>
              <div>
                <Select
                  aria-label={`Carrier service ${i + 1}`}
                  placeholder={loading ? 'Loading…' : 'Choose a carrier service'}
                  options={options}
                  value={m.carrierServiceId || null}
                  invalid={Boolean(err(i, 'carrierServiceId'))}
                  onChange={(v) => set(i, { carrierServiceId: v ?? '' })}
                />
                {err(i, 'carrierServiceId') ? (
                  <p role="alert" className="mt-1 text-xs text-danger">
                    {err(i, 'carrierServiceId')}
                  </p>
                ) : null}
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove shipping method ${i + 1}`}
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        variant="secondary"
        size="sm"
        className="w-fit"
        onClick={() => onChange([...value, { storeMethod: '', carrierServiceId: '' }])}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        Add shipping method
      </Button>
    </section>
  );
}
