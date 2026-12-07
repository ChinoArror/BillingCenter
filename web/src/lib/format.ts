// Consistent formatting for the whole Billing UI. Amounts are minor units (cents); currency codes are ISO 4217.
// Dates are shown in the viewer's time zone with the zone named where it matters.
const locale = 'en';

export function money(minor: number | null | undefined, currency: string | null | undefined) {
  if (minor === null || minor === undefined || !currency) return '—';
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: minor % 100 === 0 ? 0 : 2 }).format(minor / 100);
  } catch { return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`; }
}

export function moneyExact(minor: number, currency: string) {
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase() }).format(minor / 100); }
  catch { return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`; }
}

export function toDate(value: number | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = typeof value === 'number' ? new Date(value > 1e12 ? value : value * 1000) : new Date(value.includes('T') || value.includes('Z') ? value : value.replace(' ', 'T') + 'Z');
  return Number.isFinite(date.getTime()) ? date : null;
}

export function dateTime(value: number | string | null | undefined) {
  const date = toDate(value);
  return date ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '—';
}

export function dateOnly(value: number | string | null | undefined) {
  const date = toDate(value);
  return date ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date) : '—';
}

export function isoAttr(value: number | string | null | undefined) {
  return toDate(value)?.toISOString();
}

export function relative(value: number | string | null | undefined) {
  const date = toDate(value);
  if (!date) return '—';
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (abs < 60) return rtf.format(seconds, 'second');
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(seconds / 86400), 'day');
  return dateOnly(value);
}

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function bytes(value: number | string | null | undefined) {
  const num = typeof value === 'string' ? Number(value) : value;
  if (num === null || num === undefined || !Number.isFinite(num) || num < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let current = num; let unit = 0;
  while (current >= 1024 && unit < units.length - 1) { current /= 1024; unit++; }
  // 1023.96 MB would print as "1024 MB": show it in the next unit, matching how the total is shown.
  if (unit > 0 && unit < units.length - 1 && Number(current.toFixed(current >= 100 ? 0 : 1)) >= 1024) { current /= 1024; unit++; }
  return `${unit === 0 ? current : current.toFixed(current >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function count(value: number | string | null | undefined) {
  const num = typeof value === 'string' ? Number(value) : value;
  return num === null || num === undefined || !Number.isFinite(num) ? '—' : new Intl.NumberFormat(locale).format(num);
}

export function humanize(value: string | null | undefined) {
  if (!value) return '—';
  const text = value.replace(/[_-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function initials(text: string | null | undefined) {
  const words = (text ?? '').match(/[\p{L}\p{N}]+/gu) ?? [];
  return [words[0], words.length > 1 ? words.at(-1) : null].filter(Boolean).map(word => Array.from(word!)[0].toLocaleUpperCase()).join('') || '?';
}

export function shortId(id: string | null | undefined, keep = 8) {
  if (!id) return '—';
  return id.length > keep + 3 ? id.slice(0, keep) + '…' : id;
}

export const accessModelLabel: Record<string, string> = {
  lifetime: 'Lifetime purchase', subscription: 'Subscription', free: 'Free', restricted: 'Invitation only',
};

export const resetKindLabels: Record<string, string> = {
  session: '5-hour reset', weekly: 'Weekly reset', full: 'Full reset (5-hour and weekly)', forgiveness: 'Usage forgiveness',
};
export const resetKindHelp: Record<string, string> = {
  session: 'Starts a fresh 5-hour window on the next use.',
  weekly: 'Starts a fresh weekly window on the next use.',
  full: 'Starts fresh 5-hour and weekly windows on the next use.',
  forgiveness: 'Gives back usage counted in the current windows without changing when they reset.',
};

/** YYYY-MM-DD (date input) to the end of that day in UTC, as epoch seconds. */
export function dateInputToEpoch(value: string): number | null {
  if (!value) return null;
  const time = Date.parse(value + 'T23:59:59Z');
  return Number.isFinite(time) ? Math.floor(time / 1000) : null;
}

export function todayInput(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Parses a decimal amount ("12", "12.5", "12.50") into minor units, or null when invalid. */
export function parseAmount(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  const text = String(input).trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, cents = ''] = text.split('.');
  return Number(whole) * 100 + Number(cents.padEnd(2, '0'));
}
