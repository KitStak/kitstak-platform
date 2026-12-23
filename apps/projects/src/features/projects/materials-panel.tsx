'use client';
/**
 * The manual material list on the project Overview (fallback FB-01). People type what the project
 * needs. It is a plan only: nothing here reads or reserves warehouse stock.
 */
import { useState } from 'react';
import { MoreHorizontal, Package, Plus, Trash2, X } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Input,
  IsoDatePicker,
  toast,
} from '@/components/ui';
import { DueDate } from '@/components/pm';
import { Panel } from '@/components/layout/page';
import { useServerAction } from '@/lib/hooks/use-action';
import type { MaterialStatus, ProjectDetail } from '@/lib/types';
import { createMaterialAction, deleteMaterialAction, updateMaterialAction } from '@/server/actions/materials';

export const MATERIAL_STATUS_LABELS: Readonly<Record<MaterialStatus, string>> = {
  needed: 'Needed',
  ordered: 'Ordered',
  on_hand: 'On hand',
};
const QUANTITY = /^\d{1,8}(\.\d{1,3})?$/;

export function MaterialsPanel({
  project,
  canEdit,
  onChange,
}: {
  readonly project: ProjectDetail;
  readonly canEdit: boolean;
  readonly onChange: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [neededBy, setNeededBy] = useState<string | null>(null);
  const create = useServerAction(createMaterialAction, {
    successMessage: 'Material added',
    onSuccess: () => {
      setName('');
      setQuantity('');
      setUnit('');
      setNeededBy(null);
      setAdding(false);
      onChange();
    },
  });
  const run = async (promise: Promise<{ ok: boolean; error?: { message: string } }>, success: string) => {
    const result = await promise;
    if (!result.ok) {
      toast.error("Couldn't update the material list", result.error?.message);
      return;
    }
    toast.success(success);
    onChange();
  };
  const ready = Boolean(name.trim()) && QUANTITY.test(quantity.trim()) && Number(quantity) > 0;

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Package aria-hidden className="size-4 text-icon" />
          Materials
        </span>
      }
      action={
        canEdit && !adding ? (
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Plus aria-hidden />}
            onClick={() => setAdding(true)}
            data-testid="add-material"
          >
            Add
          </Button>
        ) : null
      }
    >
      <p className="mb-3 text-xs text-fg-muted">
        A list you keep by hand. It does not check or reserve warehouse stock.
      </p>
      {adding ? (
        <form
          className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-sunken/50 p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready)
              void create.run({
                projectId: project.id,
                name: name.trim(),
                quantity: quantity.trim(),
                unit: unit.trim() || null,
                neededBy,
              });
          }}
        >
          <Input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Material, e.g. Shipping cartons"
            aria-label="Material name"
            containerClassName="min-w-0 flex-1 basis-48"
            maxLength={120}
            data-testid="material-name"
          />
          <Input
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            placeholder="Quantity"
            aria-label="Quantity"
            inputMode="decimal"
            containerClassName="w-24"
            maxLength={12}
            data-testid="material-quantity"
          />
          <Input
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
            placeholder="Unit, e.g. each"
            aria-label="Unit"
            containerClassName="w-28"
            maxLength={20}
          />
          <div className="w-40">
            <IsoDatePicker
              value={neededBy}
              onChange={setNeededBy}
              placeholder="Needed by"
              aria-label="Needed by"
            />
          </div>
          <Button type="submit" variant="secondary" size="md" loading={create.pending} disabled={!ready}>
            Add
          </Button>
          <IconButton label="Cancel" icon={<X aria-hidden />} onClick={() => setAdding(false)} />
        </form>
      ) : null}
      {project.materials.length === 0 && !adding ? (
        <p className="text-sm text-fg-muted">No materials listed yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border-subtle">
          {project.materials.map((material) => (
            <li key={material.id} className="group flex items-center gap-3 py-2.5" data-testid="material-row">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-fg">{material.name}</p>
                <p className="text-xs text-fg-muted tabular-nums">
                  {material.quantity} {material.unit}
                  {material.sku ? ` · ${material.sku}` : ''}
                </p>
              </div>
              <span className="rounded-full border border-border-subtle px-2 py-0.5 text-xs text-fg-muted">
                {MATERIAL_STATUS_LABELS[material.status]}
              </span>
              {material.neededBy ? (
                <DueDate date={material.neededBy} done={material.status === 'on_hand'} />
              ) : (
                <span className="text-xs text-fg-muted">No date</span>
              )}
              {canEdit ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      label={`More for ${material.name}`}
                      icon={<MoreHorizontal aria-hidden />}
                      size="sm"
                      className="opacity-70 group-hover:opacity-100"
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {(Object.keys(MATERIAL_STATUS_LABELS) as MaterialStatus[])
                      .filter((status) => status !== material.status)
                      .map((status) => (
                        <DropdownMenuItem
                          key={status}
                          onSelect={() =>
                            void run(
                              updateMaterialAction({ materialId: material.id, patch: { status } }),
                              `Marked as ${MATERIAL_STATUS_LABELS[status].toLowerCase()}`,
                            )
                          }
                        >
                          Mark as {MATERIAL_STATUS_LABELS[status].toLowerCase()}
                        </DropdownMenuItem>
                      ))}
                    <DropdownMenuItem
                      icon={<Trash2 aria-hidden />}
                      variant="danger"
                      onSelect={() =>
                        void run(
                          deleteMaterialAction({ materialId: material.id }),
                          `Removed ${material.name}`,
                        )
                      }
                    >
                      Remove from the list
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
