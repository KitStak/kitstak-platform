/** Screen name of a carrier code. Codes are stored in capitals; only FedEx is written differently on screen. */
export function carrierLabel(code: string): string {
  return /^fedex$/i.test(code.trim()) ? 'FedEx' : code;
}

/**
 * "BG-TEST Sandbox Carrier · UPS Ground": the carrier account a label was bought on, then the service.
 * The carrier code alone ("UPS · UPS Ground") made sandbox labels look like real UPS shipments (F-61).
 */
export function shipmentCarrierText(shipment: {
  readonly carrierCode: string;
  readonly carrierName?: string | null;
  readonly serviceName: string;
}): string {
  const name = shipment.carrierName?.trim() || carrierLabel(shipment.carrierCode);
  return `${name} · ${shipment.serviceName}`;
}
