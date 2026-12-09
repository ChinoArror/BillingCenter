// AI credits are US dollars: 1 AI credit = US$1 of AI usage, measured at the provider's token prices. Billing stores
// and the quota object counts them in units of one millionth (1 credit = 1,000,000 units). People see credits with up
// to two decimals; plan windows are shown only as a percentage.
export const UNITS_PER_CREDIT = 1_000_000;

/** Units → a credit amount for display, for example 15360000 → "15.36". */
export function credits(units: number | string | null | undefined, digits = 2): string {
  const value = Number(units ?? 0) / UNITS_PER_CREDIT;
  if (!Number.isFinite(value)) return '0';
  // Small but non-zero balances show as "< 0.01" instead of rounding to nothing.
  if (value > 0 && value < 10 ** -digits) return '< ' + (10 ** -digits).toFixed(digits);
  return value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

/** A typed credit amount ("12.5", 12.5) → units, or null when it isn't a positive amount with at most 6 decimals. */
export function creditsToUnits(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined || input === '') return null;
  const text = String(input).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const units = Number(whole) * UNITS_PER_CREDIT + Number(fraction.padEnd(6, '0'));
  return Number.isSafeInteger(units) && units > 0 ? units : null;
}

/** Units → the value to put back in an input ("12.5"). */
export const unitsToInput = (units: number | null | undefined) => units ? String(units / UNITS_PER_CREDIT) : '';
