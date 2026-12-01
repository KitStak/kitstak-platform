/** Screen name of a carrier code. Codes are stored in capitals; only FedEx is written differently on screen. */
export function carrierLabel(code: string): string {
  return /^fedex$/i.test(code.trim()) ? 'FedEx' : code;
}
