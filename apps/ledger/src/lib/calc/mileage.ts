/**
 * Mileage (polish round 3): a person is paid back for miles they drove for work. The amount is the
 * miles times the shop's rate per mile, to the cent (half a cent rounds up). Pure, so the editor shows
 * the same amount the server saves.
 */

/** The most miles on one trip. */
export const MAX_MILES = 10_000;
/** The highest rate per mile a shop can set, in dollars. */
export const MAX_MILE_RATE = 10;

const MILES = /^\d{1,5}(\.\d)?$/;
const RATE = /^\d{1,2}(\.\d{1,4})?$/;

/** "1,204.5" to "1204.5". Null when it is not a distance (one decimal at most, above 0, at most 10,000). */
export function parseMiles(text: string): string | null {
  const clean = text.trim().replace(/,/g, '');
  if (!MILES.test(clean)) return null;
  const value = Number(clean);
  if (!(value > 0) || value > MAX_MILES) return null;
  return clean.includes('.') ? clean.replace(/\.0$/, '') : clean;
}

/** "0.70" to "0.7000". Null when it is not a rate (4 decimals at most, from 0 to 10 dollars). */
export function parseMileRate(text: string): string | null {
  const clean = text.trim().replace(/^\$/, '');
  if (!RATE.test(clean)) return null;
  const value = Number(clean);
  if (value < 0 || value > MAX_MILE_RATE) return null;
  return value.toFixed(4);
}

/** Tenths of a mile, as a whole number. */
const tenthsOf = (miles: string): bigint => {
  const [whole, part = '0'] = miles.split('.');
  return BigInt(whole!) * BigInt(10) + BigInt(part.slice(0, 1) || '0');
};

/** Rate in ten thousandths of a dollar, as a whole number. */
const rateUnits = (rate: string): bigint => {
  const [whole, part = ''] = rate.split('.');
  return BigInt(whole!) * BigInt(10_000) + BigInt((part + '0000').slice(0, 4));
};

/** Miles times rate, in cents: tenths x units / 1000, half a cent up. */
export function mileageCents(miles: string, rate: string): bigint {
  const product = tenthsOf(miles) * rateUnits(rate);
  return (product + BigInt(500)) / BigInt(1000);
}

/** "42.5 miles at $0.70 a mile" for the page and the activity log. */
export function mileageWords(miles: string, rate: string): string {
  const shown = Number(miles).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const perMile = Number(rate).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  return `${shown} ${shown === '1' ? 'mile' : 'miles'} at ${perMile} a mile`;
}
