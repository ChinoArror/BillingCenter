// Plain-language descriptions of gift contents, for the store (custom products) and the person's gift history.
import { credits } from './credits';
import { count, dateOnly, resetKindLabels } from './format';

export type GiftPart = { kind: string; state?: string; app_ids?: string[]; units?: number; bytes?: number; count?: number; reset_kind?: string;
  quantity?: number; meter_code?: string; expires_at?: number | null; expires_in_days?: number | null };

const size = (bytes: number) => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '') + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB';
const validity = (part: GiftPart) => typeof part.expires_in_days === 'number' ? ` for ${count(part.expires_in_days)} days`
  : part.expires_at ? ' until ' + dateOnly(part.expires_at) : '';

export function describeGiftPart(part: GiftPart, appName: (id: string) => string = id => id) {
  switch (part.kind) {
    case 'lifetime_apps': return 'Lifetime access to ' + (part.app_ids ?? []).map(appName).join(', ');
    case 'credits': return `${credits(part.units)} AI credits${validity(part)}`;
    case 'storage': return `${size(part.bytes ?? 0)} of storage${validity(part) || ', permanent'}`;
    case 'reset_cards': return `${part.count} ${resetKindLabels[part.reset_kind ?? ''] ?? ''} reset card${part.count === 1 ? '' : 's'}${validity(part)}`;
    case 'immediate_reset': return 'A usage reset';
    case 'meter': return `${count(part.quantity ?? 0)} ${part.meter_code ?? 'meter'} units${validity(part)}`;
    default: return part.kind;
  }
}
