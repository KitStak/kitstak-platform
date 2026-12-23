/**
 * The WMS permission keys that no server code checks yet (PR-11, AF-75): mostly handheld screens
 * that are not built, the barcode template keys and a few single actions. Clearing one stops no
 * request, so the role editor shows each as "Not enforced yet".
 *
 * `test/unenforced.test.ts` holds this list to the code and to the registry: a key that code now
 * checks must come off, and a catalog key that no code names and that is not here fails. The list
 * can only shrink.
 */
export const UNCHECKED_WMS_KEYS: readonly string[] = [
  'fulfillment.packing_station.edit_ship_to_address',
  'fulfillment.shipment_orders.import_shipped_file',
  'fulfillment.shipment_orders.override_allocation_cancel_warning',
  'fulfillment.shipment_orders.shipment_label_upload',
  'inventory.inventory_by_location.transfer_product_convert_uom',
  'inventory.purchase_orders.create_new_product',
  'mobile.cycle_count.complete_location_count',
  'mobile.cycle_count.mark_damage_action',
  'mobile.cycle_count.reset_location_count',
  'mobile.cycle_count.skip_location_action',
  'mobile.instant_count.cancel_instant_count',
  'mobile.instant_count.cancel_location_count',
  'mobile.instant_count.mark_as_damaged',
  'mobile.instant_count.reset_location_count',
  'mobile.instant_count.resume_active_instant_count',
  'mobile.instant_count.view',
  'mobile.loading.view',
  'mobile.look_up.view',
  'mobile.picking.alternate_license_plate',
  'mobile.picking.damaged_action',
  'mobile.picking.inventory_lookup_by_lp_product',
  'mobile.picking.missing_action',
  'mobile.picking.pick_jobs_from_pool',
  'mobile.picking.pick_specific_orders',
  'mobile.picking.pick_your_jobs',
  'mobile.picking.skip_action',
  'mobile.picking.view',
  'mobile.picking.view_pick_and_sort',
  'mobile.picking.view_pick_to_location',
  'mobile.profile.change_password',
  'mobile.profile.change_warehouse',
  'mobile.profile.device_settings',
  'mobile.profile.language',
  'mobile.receiving.capture_product_photo',
  'mobile.receiving.create_new_product',
  'mobile.receiving.damaged_action',
  'mobile.receiving.edit_physical_attributes_verification',
  'mobile.receiving.edit_product_physical_attributes',
  'mobile.receiving.view',
  'mobile.replenishment.cancel_task',
  'mobile.replenishment.damaged_action',
  'mobile.replenishment.missing_action',
  'mobile.replenishment.replenish_from_assigned_jobs',
  'mobile.replenishment.replenish_from_job_pool',
  'mobile.replenishment.replenish_from_scan',
  'mobile.replenishment.skip_action',
  'mobile.replenishment.view',
  'mobile.replenishment.view_direct_put',
  'mobile.replenishment.view_pick_and_put',
  'mobile.shipment.view',
  'mobile.shipment.view_ship_with_shipment_plan',
  'mobile.sorting.view',
  'mobile.sorting.view_sorting_control',
  'mobile.sorting.view_sorting_operations',
  'mobile.transfer.action_button_in_screens',
  'mobile.transfer.sequential_lp_putaway',
  'mobile.transfer.uom_bulk_directed_putaway',
  'mobile.transfer.uom_bulk_transfer',
  'mobile.transfer.uom_one_by_one_directed_putaway',
  'mobile.transfer.uom_one_by_one_transfer',
  'mobile.transfer.view',
  'mobile.transfer.view_directed_putaway',
  'mobile.transfer.view_lp_putaway_directed',
  'mobile.transfer.view_product_putaway_directed',
  'mobile.transfer.view_transfer_location',
  'mobile.transfer.view_transfer_lp_tote',
  'mobile.transfer.view_transfer_product',
  'mobile.vas_entry.view',
  'reports.analytics.view',
  'settings.barcode_templates.create',
  'settings.barcode_templates.delete',
  'settings.barcode_templates.edit',
  'settings.barcode_templates.view',
  'settings.products.label',
  'settings.warehouse.change_log',
  'settings.warehouse.delete',
];

const unchecked: ReadonlySet<string> = new Set(UNCHECKED_WMS_KEYS);

/** True when no WMS code checks the key yet. */
export function isUncheckedWmsKey(key: string): boolean {
  return unchecked.has(key);
}
