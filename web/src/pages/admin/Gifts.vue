<script setup lang="ts">
import { useFieldErrors } from '../../lib/forms';
import { computed, onMounted, ref, watch } from 'vue';
import { Archive, Download, Gift, HardDrive, LayoutGrid, Pencil, Plus, RefreshCcw, RotateCcw, Send, Sparkles, Gauge, Ticket, Users, Zap } from '@lucide/vue';
import { adminGet, adminSend, commandKey, describeError } from '../../lib/admin-api';
import { hasScope } from '../../lib/session';
import { count, dateInputToEpoch, dateOnly, dateTime, resetKindHelp, resetKindLabels, todayInput } from '../../lib/format';
import { personName, resolvePeople } from '../../lib/people';
import { loadApps, loadMeters, appName, type AdminApp, type Meter } from '../../lib/admin-data';
import { useResource } from '../../lib/resource';
import { toast } from '../../lib/toast';
import PageHeader from '../../components/ui/PageHeader.vue';
import StateView from '../../components/ui/StateView.vue';
import EmptyState from '../../components/ui/EmptyState.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import UiDrawer from '../../components/ui/UiDrawer.vue';
import UiModal from '../../components/ui/UiModal.vue';
import CopyText from '../../components/ui/CopyText.vue';
import UiDatePicker from '../../components/ui/UiDatePicker.vue';
import UiField from '../../components/ui/UiField.vue';
import UiSelect from '../../components/ui/UiSelect.vue';
import UserPicker from '../../components/ui/UserPicker.vue';
import AppPicker from '../../components/ui/AppPicker.vue';
import ExpiryInput, { type Expiry } from '../../components/ExpiryInput.vue';

// Gifts: what to give (optionally saved as a reusable, versioned gift), then how to give it. "Send now" delivers to one
// or several people; every recipient gets an ordinary gift, applied once by the same engine as purchases.
type GiftRow = { gift_id: string; target_uuid: string; operator: string; reason: string; state: string; created_at: number; kinds: string[];
  template_name: string | null; template_version: number | null; send_size: number | null; send_id: string | null; revoked_at: number | null };
type Component = Record<string, unknown> & { kind: string; state?: string };
type Template = { template_id: string; name: string; current_version: number; state: 'active' | 'archived'; updated_at: number; delivered: number; components: Component[] };
const list = useResource<{ items: GiftRow[] }>(() => '/v1/admin/gifts');
const library = useResource<{ items: Template[] }>(() => '/v1/admin/gift-templates?archived=1');
const canWrite = computed(() => hasScope('grants:write'));
const startTab = location.pathname.endsWith('/gift-codes') || location.pathname.endsWith('/registration-gifts') || new URLSearchParams(location.search).get('tab') === 'codes' ? 'codes' : 'sent';
const tab = ref<'sent' | 'saved' | 'codes'>(startTab);
// /dash/gift-codes (the Gift codes menu item) opens the Codes tab; the page component is shared with /dash/gifts.
const props = defineProps<{ area?: string }>();
watch(() => props.area, area => { if (area === 'gift-codes' || area === 'registration-gifts') tab.value = 'codes'; else if (area === 'gifts' && tab.value === 'codes') tab.value = 'sent'; });
type Batch = { batch_id: string; label: string; template_name: string | null; template_version: number; code_count: number; expires_at: number | null; state: 'active' | 'revoked';
  created_at: number; available: number; redeemed: number; revoked: number };
type Code = { code_id: string; code: string | null; state: 'available' | 'redeemed' | 'revoked'; redeemed_by: string | null; redeemed_at: number | null; gift_state: string | null };
const batches = useResource<{ items: Batch[] }>(() => '/v1/admin/gift-codes');
const apps = ref<AdminApp[]>([]);
const meters = ref<Meter[]>([]);
const filter = ref<'all' | 'fulfilled' | 'attention'>('all');
const showArchived = ref(false);
const open = ref(false);
const mode = ref<'send' | 'save'>('send');
const step = ref(1);
const busy = ref(false);
const errors = useFieldErrors();
const preview = ref<Component[] | null>(null);
const key = ref('');
// Sending a saved gift fixes its contents; editing one uses its ID and version to refuse stale edits.
const template = ref<Template | null>(null);
const noExpiry = (): Expiry => ({ mode: 'none', date: '', days: null });
const blank = () => ({ recipients: [] as string[], parts: { apps: false, credits: false, storage: false, cards: false, reset: false, meter: false },
  appIds: [] as string[], credits: null as number | null, creditsExpiry: noExpiry(), storageAmount: null as number | null, storageUnit: 'GB', storageExpiry: noExpiry(),
  cardKind: 'session', cardCount: 1, cardExpiry: noExpiry(), resetKind: 'session', meterKey: '', meterQuantity: null as number | null, meterExpiry: noExpiry(),
  reason: '', saveAs: false, name: '', delivery: 'now' as 'now' | 'codes', codeCount: 10 as number | null, codeLabel: '', codeExpiry: '' });
const form = ref(blank());
const initial = ref('');
const kindIcons: Record<string, unknown> = { lifetime_apps: LayoutGrid, credits: Sparkles, storage: HardDrive, reset_cards: RefreshCcw, immediate_reset: Zap, meter: Gauge };
const kindLabels: Record<string, string> = { lifetime_apps: 'Lifetime Apps', credits: 'AI credits', storage: 'Storage', reset_cards: 'Reset cards', immediate_reset: 'Immediate reset', meter: 'Meter units' };
const rows = computed(() => (list.data.value?.items ?? []).filter(row => filter.value === 'all' || (filter.value === 'fulfilled' ? row.state === 'fulfilled' : row.state !== 'fulfilled')));
const templates = computed(() => (library.data.value?.items ?? []).filter(item => showArchived.value || item.state === 'active'));
const activeCount = computed(() => (library.data.value?.items ?? []).filter(item => item.state === 'active').length);
const lifetimeEligible = (app: AdminApp) => app.access_model !== 'lifetime' ? 'Only lifetime Apps can be gifted' : app.status !== 'active' ? 'App is not active' : true as const;
const activeMeters = computed(() => meters.value.filter(meter => meter.state === 'active'));
const meterOptions = computed(() => activeMeters.value.map(meter => ({ value: meter.app_id + '/' + meter.meter_code, label: meter.display_name, hint: `${appName(apps.value, meter.app_id)} · counted in ${meter.unit}s` })));
const kindOptions = Object.entries(resetKindLabels).map(([value, label]) => ({ value, label, hint: resetKindHelp[value] }));
const dirty = computed(() => open.value && JSON.stringify(form.value) !== initial.value);
const selectedParts = computed(() => Object.values(form.value.parts).filter(Boolean).length);
const steps = computed(() => mode.value === 'save' ? ['What to give', 'Name and save'] : ['What to give', 'How to give', form.value.delivery === 'codes' ? 'Review and create' : 'Review and send']);
const asCodes = computed(() => mode.value === 'send' && form.value.delivery === 'codes');
const fixedContents = computed(() => mode.value === 'send' && !!template.value);

const expiryOf = (e: Expiry) => e.mode === 'date' ? { expires_at: dateInputToEpoch(e.date) } : e.mode === 'days' ? { expires_in_days: e.days } : { expires_at: null };
const components = computed<Component[]>(() => {
  if (fixedContents.value) return template.value!.components;
  const f = form.value;
  const out: Component[] = [];
  if (f.parts.apps && f.appIds.length) out.push({ kind: 'lifetime_apps', app_ids: [...f.appIds] });
  if (f.parts.credits && f.credits) out.push({ kind: 'credits', units: f.credits, ...expiryOf(f.creditsExpiry) });
  if (f.parts.storage && f.storageAmount) out.push({ kind: 'storage', bytes: Math.round(f.storageAmount * (f.storageUnit === 'GB' ? 1024 ** 3 : 1024 ** 2)), ...expiryOf(f.storageExpiry) });
  if (f.parts.cards) out.push({ kind: 'reset_cards', reset_kind: f.cardKind, count: f.cardCount, ...expiryOf(f.cardExpiry) });
  if (f.parts.reset) out.push({ kind: 'immediate_reset', reset_kind: f.resetKind });
  if (f.parts.meter && f.meterKey && f.meterQuantity) { const [app_id, meter_code] = f.meterKey.split('/'); out.push({ kind: 'meter', app_id, meter_code, quantity: f.meterQuantity, ...expiryOf(f.meterExpiry) }); }
  return out;
});
const toDateInput = (epoch: unknown) => typeof epoch === 'number' ? new Date(epoch * 1000).toISOString().slice(0, 10) : '';
const expiryFrom = (c: Component): Expiry => typeof c.expires_in_days === 'number' ? { mode: 'days', date: '', days: c.expires_in_days }
  : typeof c.expires_at === 'number' ? { mode: 'date', date: toDateInput(c.expires_at), days: null } : noExpiry();
/** Loads saved contents into the form, for editing a saved gift. */
function fromComponents(items: Component[]) {
  const f = blank();
  for (const c of items) {
    if (c.kind === 'lifetime_apps') { f.parts.apps = true; f.appIds = [...(c.app_ids as string[])]; }
    if (c.kind === 'credits') { f.parts.credits = true; f.credits = c.units as number; f.creditsExpiry = expiryFrom(c); }
    if (c.kind === 'storage') {
      const bytes = c.bytes as number; const gb = bytes % 1024 ** 3 === 0;
      f.parts.storage = true; f.storageUnit = gb ? 'GB' : 'MB'; f.storageAmount = bytes / (gb ? 1024 ** 3 : 1024 ** 2); f.storageExpiry = expiryFrom(c);
    }
    if (c.kind === 'reset_cards') { f.parts.cards = true; f.cardKind = c.reset_kind as string; f.cardCount = c.count as number; f.cardExpiry = expiryFrom(c); }
    if (c.kind === 'immediate_reset') { f.parts.reset = true; f.resetKind = c.reset_kind as string; }
    if (c.kind === 'meter') { f.parts.meter = true; f.meterKey = c.app_id + '/' + c.meter_code; f.meterQuantity = c.quantity as number; f.meterExpiry = expiryFrom(c); }
  }
  return f;
}
const expiryText = (c: Component, none = ', no expiry') => typeof c.expires_in_days === 'number'
  ? `, expires ${c.expires_in_days} day${c.expires_in_days === 1 ? '' : 's'} after it’s given`
  : c.expires_at ? ', expiring ' + dateOnly(c.expires_at as number) : none;
function storageText(bytes: number) {
  return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '') + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB';
}
function describe(c: Component) {
  switch (c.kind) {
    case 'lifetime_apps': return `Lifetime access to ${(c.app_ids as string[]).map(id => appName(apps.value, id)).join(', ')}`;
    case 'credits': return `${count(c.units as number)} extra AI credits${expiryText(c)}`;
    case 'storage': return `${storageText(c.bytes as number)} extra storage${expiryText(c, ', permanent')}`;
    case 'reset_cards': return `${c.count} × ${resetKindLabels[c.reset_kind as string]} card${(c.count as number) === 1 ? '' : 's'}${expiryText(c, '')}`;
    case 'immediate_reset': return `${resetKindLabels[c.reset_kind as string]} applied immediately`;
    case 'meter': {
      const meter = meters.value.find(m => m.app_id === c.app_id && m.meter_code === c.meter_code);
      return `${count(c.quantity as number)} ${meter?.unit ?? 'unit'}s of ${meter?.display_name ?? c.meter_code}${expiryText(c, '')}`;
    }
    default: return c.kind;
  }
}
function expiryError(e: Expiry) {
  if (e.mode === 'date' && !e.date) return 'Choose a date.';
  if (e.mode === 'days' && !(Number.isSafeInteger(e.days) && (e.days ?? 0) >= 1 && (e.days ?? 0) <= 3650)) return 'Enter 1–3650 days.';
  return '';
}
function validateContents() {
  if (fixedContents.value) return {};
  const f = form.value; const e: Record<string, string> = {};
  if (!selectedParts.value) e.parts = 'Choose at least one thing to give.';
  if (f.parts.apps && !f.appIds.length) e.apps = 'Choose at least one lifetime App.';
  if (f.parts.credits && !(Number.isSafeInteger(f.credits) && (f.credits ?? 0) > 0)) e.credits = 'Enter a whole number of credits greater than 0.';
  if (f.parts.credits && expiryError(f.creditsExpiry)) e.creditsExpiry = expiryError(f.creditsExpiry);
  if (f.parts.storage && !((f.storageAmount ?? 0) > 0)) e.storage = 'Enter an amount greater than 0.';
  if (f.parts.storage && expiryError(f.storageExpiry)) e.storageExpiry = expiryError(f.storageExpiry);
  if (f.parts.cards && !(f.cardCount >= 1 && f.cardCount <= 50)) e.cards = 'Give between 1 and 50 cards.';
  if (f.parts.cards && expiryError(f.cardExpiry)) e.cardExpiry = expiryError(f.cardExpiry);
  if (f.parts.meter && (!f.meterKey || !(Number.isSafeInteger(f.meterQuantity) && (f.meterQuantity ?? 0) > 0))) e.meter = 'Choose a meter and enter a whole quantity greater than 0.';
  if (f.parts.meter && expiryError(f.meterExpiry)) e.meterExpiry = expiryError(f.meterExpiry);
  return e;
}
const sourceOf = () => template.value
  ? { template_id: template.value.template_id, template_version: template.value.current_version }
  : { components: components.value };
async function next() {
  const e: Record<string, string> = step.value === 1 ? validateContents() : {};
  if (mode.value === 'send' && step.value === 2 && !asCodes.value && !form.value.recipients.length) e.recipients = 'Choose at least one person.';
  if (asCodes.value && step.value === 2) {
    if (!(Number.isSafeInteger(form.value.codeCount) && (form.value.codeCount ?? 0) >= 1 && (form.value.codeCount ?? 0) <= 1000)) e.codeCount = 'Create between 1 and 1000 codes.';
    if (!form.value.codeLabel.trim()) e.codeLabel = 'Give the codes a label, for example “Newsletter December”.';
  }
  errors.value = e;
  if (Object.keys(e).length) return;
  // Codes need a saved gift: contents typed here are saved under a name on the review step.
  if (asCodes.value && step.value === 2) { if (!template.value) form.value.saveAs = true; preview.value = null; step.value++; return; }
  if (mode.value === 'send' && step.value === 2) {
    busy.value = true;
    key.value ||= commandKey('send');
    const result = await adminSend<{ components: Component[] }>('/v1/admin/gifts/send', 'POST', { recipients: form.value.recipients, send_key: key.value, preview: true, ...sourceOf() });
    busy.value = false;
    if (!result.ok) { errors.value = { recipients: describeError(result.code) }; return; }
    preview.value = result.data.components;
  }
  step.value++;
}
function reasonOk() {
  if (form.value.reason.trim().length >= 3) return true;
  errors.value = { reason: 'Enter an audit reason of at least 3 characters.' };
  return false;
}
function saveTemplate(name: string, existing: Template | null) {
  return adminSend<{ template_id: string; version: number }>('/v1/admin/gift-templates', 'POST', { name: name.trim(), reason: form.value.reason.trim(), components: components.value,
    ...(existing ? { template_id: existing.template_id, version: existing.current_version } : {}) });
}
async function finish() {
  if (!reasonOk()) return;
  if (mode.value === 'save') {
    if (!form.value.name.trim()) { errors.value = { name: 'Give the gift a name.' }; return; }
    busy.value = true;
    const result = await saveTemplate(form.value.name, template.value);
    busy.value = false;
    if (!result.ok) { errors.value = { reason: describeError(result.code) }; return; }
    toast(template.value ? `Saved version ${result.data.version} of “${form.value.name.trim()}”. Gifts already given keep their version.` : `Saved “${form.value.name.trim()}”.`);
    open.value = false;
    await library.load();
    return;
  }
  if (form.value.saveAs && !form.value.name.trim()) { errors.value = { name: asCodes.value ? 'Codes need a saved gift: give it a name.' : 'Give the gift a name, or untick saving it.' }; return; }
  busy.value = true;
  let source: Record<string, unknown> = sourceOf();
  if (!template.value && form.value.saveAs) {
    const saved = await saveTemplate(form.value.name, null);
    if (!saved.ok) { busy.value = false; errors.value = { name: describeError(saved.code) }; return; }
    source = { template_id: saved.data.template_id, template_version: saved.data.version };
  }
  if (asCodes.value) {
    key.value ||= commandKey('codes');
    const made = await adminSend<{ batch_id: string; count: number }>('/v1/admin/gift-codes', 'POST', { command_key: key.value, ...source, count: form.value.codeCount,
      label: form.value.codeLabel.trim(), expires_at: dateInputToEpoch(form.value.codeExpiry), reason: form.value.reason.trim() });
    busy.value = false;
    if (!made.ok) { errors.value = { reason: describeError(made.code) }; return; }
    toast(`${made.data.count} code${made.data.count === 1 ? '' : 's'} created. You can view and export them at any time.`);
    open.value = false; tab.value = 'codes';
    await Promise.all([batches.load(), library.load()]);
    await viewBatch(made.data.batch_id);
    return;
  }
  const result = await adminSend<{ delivered: number; total: number }>('/v1/admin/gifts/send', 'POST', { recipients: form.value.recipients, send_key: key.value, reason: form.value.reason.trim(), ...source });
  busy.value = false;
  if (!result.ok) { errors.value = { reason: describeError(result.code) }; toast('The gift was not sent. ' + describeError(result.code), 'error'); return; }
  const { delivered, total } = result.data;
  const who = total === 1 ? personName(form.value.recipients[0]) : `${total} people`;
  toast(delivered === total ? `Gift delivered to ${who}.` : `Gift recorded for ${who}. ${total - delivered} still being delivered; they retry automatically.`, delivered === total ? 'success' : 'info');
  open.value = false;
  await Promise.all([list.load(), library.load()]);
}
function begin(newMode: 'send' | 'save', from: Template | null = null, recipients: string[] = []) {
  mode.value = newMode; template.value = from; preview.value = null; key.value = ''; errors.value = {};
  step.value = newMode === 'send' && from ? 2 : 1;
  form.value = { ...(from && newMode === 'save' ? fromComponents(from.components) : blank()), recipients, name: from && newMode === 'save' ? from.name : '' };
  initial.value = JSON.stringify(form.value);
  open.value = true;
}
// Codes: a batch's full codes are shown on demand (they are stored encrypted); export downloads a CSV.
const batch = ref<(Batch & { codes: Code[]; viewable: boolean; reason: string }) | null>(null);
const batchBusy = ref(false);
async function viewBatch(batchId: string) {
  batchBusy.value = true;
  const result = await adminGet<Batch & { codes: Code[]; viewable: boolean; reason: string }>('/v1/admin/gift-codes/' + batchId);
  batchBusy.value = false;
  if (!result.ok) { toast(describeError(result.code), 'error'); return; }
  batch.value = result.data;
  resolvePeople(result.data.codes.map(code => code.redeemed_by).filter((id): id is string => !!id));
}
const codeRevoke = ref<{ batchId: string; code: Code | null; label: string } | null>(null);
const codeReason = ref('');
const codeError = ref('');
function startCodeRevoke(batchId: string, label: string, code: Code | null = null) { codeRevoke.value = { batchId, code, label }; codeReason.value = ''; codeError.value = ''; }
async function confirmCodeRevoke() {
  const target = codeRevoke.value;
  if (!target) return;
  if (codeReason.value.trim().length < 3) { codeError.value = 'Enter an audit reason of at least 3 characters.'; return; }
  busy.value = true;
  const path = target.code ? `/v1/admin/gift-codes/${target.batchId}/codes/${target.code.code_id}/revoke` : `/v1/admin/gift-codes/${target.batchId}/revoke`;
  const result = await adminSend<{ disabled?: number; gift_revoked?: number; outcome?: string }>(path, 'POST', { reason: codeReason.value.trim() });
  busy.value = false;
  if (!result.ok) { codeError.value = describeError(result.code); return; }
  toast(target.code ? (result.data.outcome === 'disabled' ? 'Code disabled.' : 'Code revoked; the gift it gave was withdrawn.')
    : `Codes revoked: ${result.data.disabled ?? 0} unused disabled, ${result.data.gift_revoked ?? 0} redeemed gifts withdrawn.`);
  codeRevoke.value = null;
  await batches.load();
  if (batch.value?.batch_id === target.batchId) await viewBatch(target.batchId);
}

async function setState(item: Template, action: 'archive' | 'restore') {
  const result = await adminSend(`/v1/admin/gift-templates/${item.template_id}/${action}`, 'POST', { reason: action === 'archive' ? 'Saved gift no longer offered' : 'Saved gift offered again' });
  if (result.ok) toast(action === 'archive' ? `“${item.name}” archived. It can’t be sent until restored.` : `“${item.name}” restored.`);
  else toast(describeError(result.code), 'error');
  await library.load();
}
// Revoking: the server previews what each part loses now; confirming needs a reason (and a recent sign-in).
type RevokePart = Component & { action: 'reclaim' | 'cancel' | 'nothing' | 'keep' | 'done'; effect?: Record<string, any> };
const revoking = ref<GiftRow | null>(null);
const revokePreview = ref<RevokePart[] | null>(null);
const revokeReason = ref('');
const revokeAll = ref(false);
const revokeError = ref('');
const revokeBusy = ref(false);
async function startRevoke(gift: GiftRow) {
  revoking.value = gift; revokePreview.value = null; revokeReason.value = ''; revokeAll.value = false; revokeError.value = '';
  const result = await adminGet<{ components: RevokePart[] }>(`/v1/admin/gifts/${gift.gift_id}/revoke`);
  if (!result.ok) { revokeError.value = describeError(result.code); return; }
  revokePreview.value = result.data.components;
}
function effectText(part: RevokePart) {
  const e = part.effect ?? {};
  if (part.action === 'cancel') return 'Not delivered yet: delivery is cancelled.';
  if (part.action === 'nothing') return 'Changed nothing when it was given, so there is nothing to reclaim.';
  if (part.action === 'done') return 'Already revoked.';
  if (part.action === 'keep') return 'Already applied; a usage reset can’t be undone.';
  switch (part.kind) {
    case 'lifetime_apps': return e.apps?.length ? e.apps.map((app: { app_id: string; keeps_access: boolean }) => app.keeps_access
      ? `${appName(apps.value, app.app_id)}: keeps access (owned another way)` : `Access to ${appName(apps.value, app.app_id)} ends`).join('; ') : 'Nothing to reclaim.';
    case 'credits': return e.expired ? 'Already expired; nothing left to reclaim.'
      : `${count(e.reclaimed)} unused credits withdrawn; ${count(e.used)} used stay used${e.in_use ? `; ${count(e.in_use)} held by a request in progress are forfeited when it finishes` : ''}.`;
    case 'storage': return !e.ended ? 'Already ended; nothing to reclaim.'
      : `The ${storageText(e.bytes)} grant ends: limit ${storageText(e.limit_before)} → ${storageText(e.limit_after)}${e.used_bytes !== null && e.used_bytes !== undefined ? `, using ${storageText(e.used_bytes)}` : ''}.`;
    case 'reset_cards': return `${e.cancelled} unused card${e.cancelled === 1 ? '' : 's'} cancelled; ${e.used} already used.`;
    case 'meter': return e.expired ? 'Already expired; nothing to reclaim.' : `${count(e.reclaimed)} unused units reclaimed; ${count(e.kept)} already used stay used.`;
    default: return '';
  }
}
const overLimit = computed(() => revokePreview.value?.some(part => part.kind === 'storage' && part.effect?.over_limit));
async function confirmRevoke() {
  const gift = revoking.value;
  if (!gift || revokeBusy.value) return;
  if (revokeReason.value.trim().length < 3) { revokeError.value = 'Enter an audit reason of at least 3 characters.'; return; }
  revokeBusy.value = true; revokeError.value = '';
  const path = revokeAll.value && gift.send_id ? `/v1/admin/gift-sends/${gift.send_id}/revoke` : `/v1/admin/gifts/${gift.gift_id}/revoke`;
  const result = await adminSend<{ state?: string; revoked?: number; total?: number }>(path, 'POST', { reason: revokeReason.value.trim() });
  revokeBusy.value = false;
  if (!result.ok) { revokeError.value = describeError(result.code); return; }
  if (revokeAll.value) toast(result.data.revoked === result.data.total ? `Revoked for all ${result.data.total} people.` : `Revoked for ${result.data.revoked} of ${result.data.total} people; the rest finish automatically.`, result.data.revoked === result.data.total ? 'success' : 'info');
  else toast(result.data.state === 'revoked' ? `Gift revoked for ${personName(gift.target_uuid)}. Unused amounts were reclaimed.` : 'Revocation started; it finishes automatically.', result.data.state === 'revoked' ? 'success' : 'info');
  revoking.value = null;
  await list.load();
}

async function retry(id: string) {
  const result = await adminSend('/v1/admin/gifts/' + id + '/retry', 'POST', {});
  if (result.ok) toast('Retry finished.'); else toast(describeError(result.code), 'error');
  await list.load();
}
onMounted(async () => {
  await Promise.all([list.load(), library.load(), batches.load()]);
  resolvePeople((list.data.value?.items ?? []).map(row => row.target_uuid));
  const [appList, meterList] = await Promise.allSettled([loadApps(), canWrite.value ? loadMeters() : Promise.resolve([])]);
  if (appList.status === 'fulfilled') apps.value = appList.value;
  if (meterList.status === 'fulfilled') meters.value = meterList.value;
  const user = new URLSearchParams(location.search).get('user');
  if (user && canWrite.value) { begin('send', null, [user]); resolvePeople([user]); }
});
</script>

<template>
  <PageHeader title="Gifts" description="Give lifetime Apps, AI credits, storage, reset cards or meter units. Save what you give often as a reusable gift. Gifts use the same delivery engine as purchases and each part is applied once.">
    <button v-if="canWrite && tab === 'saved'" type="button" class="btn btn-secondary" @click="begin('save')"><Plus :size="16" aria-hidden="true" />New saved gift</button>
    <button v-if="canWrite" type="button" class="btn btn-primary" @click="begin('send')"><Send :size="16" aria-hidden="true" />Send a gift</button>
  </PageHeader>
  <nav class="tabs" role="tablist" aria-label="Gift sections" style="margin-bottom:16px">
    <button type="button" class="tab" role="tab" :aria-selected="tab === 'sent'" @click="tab = 'sent'">Sent</button>
    <button type="button" class="tab" role="tab" :aria-selected="tab === 'codes'" @click="tab = 'codes'">Codes</button>
    <button type="button" class="tab" role="tab" :aria-selected="tab === 'saved'" @click="tab = 'saved'">Saved gifts<span v-if="activeCount" class="badge" style="margin-left:6px">{{ activeCount }}</span></button>
  </nav>

  <template v-if="tab === 'sent'">
    <div class="toolbar"><div class="segmented" role="group" aria-label="Filter gifts">
      <button type="button" :aria-pressed="filter === 'all'" @click="filter = 'all'">All</button>
      <button type="button" :aria-pressed="filter === 'fulfilled'" @click="filter = 'fulfilled'">Delivered</button>
      <button type="button" :aria-pressed="filter === 'attention'" @click="filter = 'attention'">Needs attention</button>
    </div></div>
    <StateView :state="list.state.value" :error="list.error.value" :has-data="!!list.data.value" label="gifts" @retry="list.load">
      <EmptyState v-if="!list.data.value?.items.length" :icon="Gift" title="No gifts sent yet" description="Gifts you send appear here with what they contained and whether every part was delivered.">
        <button v-if="canWrite" type="button" class="btn btn-primary" @click="begin('send')">Send the first gift</button>
      </EmptyState>
      <EmptyState v-else-if="!rows.length" title="No gifts in this view" />
      <div v-else class="table-wrap"><table class="table">
        <thead><tr><th>Recipient</th><th>Contents</th><th>Reason</th><th>Sent by</th><th>Date</th><th>Status</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="gift in rows" :key="gift.gift_id">
          <td><a :href="'/dash/users?user=' + encodeURIComponent(gift.target_uuid)">{{ personName(gift.target_uuid) }}</a></td>
          <td><div class="cell-main">
            <span class="row" style="gap:4px"><span v-for="kind in gift.kinds" :key="kind" class="badge"><component :is="kindIcons[kind]" :size="12" aria-hidden="true" />{{ kindLabels[kind] ?? kind }}</span></span>
            <span v-if="gift.template_name || (gift.send_size ?? 0) > 1" class="subtle-text">
              <template v-if="gift.template_name">{{ gift.template_name }} · v{{ gift.template_version }}</template>
              <template v-if="(gift.send_size ?? 0) > 1"><template v-if="gift.template_name"> · </template><Users :size="11" aria-hidden="true" style="display:inline" /> sent to {{ gift.send_size }} people</template>
            </span>
          </div></td>
          <td class="truncate" style="max-width:16rem" :title="gift.reason">{{ gift.reason }}</td>
          <td>{{ personName(gift.operator) }}</td><td class="nowrap subtle-text">{{ dateTime(gift.created_at) }}</td>
          <td><StatusBadge :status="gift.state" /><span v-if="gift.revoked_at" class="subtle-text" style="display:block">{{ dateTime(gift.revoked_at) }}</span></td>
          <td class="actions"><span class="row" style="justify-content:flex-end;flex-wrap:nowrap">
            <button v-if="canWrite && (gift.state === 'pending' || gift.state === 'partial_failure')" type="button" class="btn btn-secondary btn-sm" @click="retry(gift.gift_id)">Retry</button>
            <button v-if="canWrite && gift.state !== 'revoked'" type="button" class="btn btn-ghost btn-sm" :aria-label="'Revoke gift for ' + personName(gift.target_uuid)" @click="startRevoke(gift)">{{ gift.state === 'revoking' ? 'Finish revoking' : 'Revoke' }}</button>
          </span></td>
        </tr></tbody></table></div>
    </StateView>
  </template>

  <template v-else-if="tab === 'codes'">
    <StateView :state="batches.state.value" :error="batches.error.value" :has-data="!!batches.data.value" label="gift codes" @retry="batches.load">
      <EmptyState v-if="!batches.data.value?.items.length" :icon="Ticket" title="No gift codes yet" description="Create codes for a saved gift with Send a gift → As codes. People redeem them on their Redeem gift code page; each code works once.">
        <button v-if="canWrite" type="button" class="btn btn-primary" @click="begin('send'); form.delivery = 'codes'">Create codes</button>
      </EmptyState>
      <div v-else class="table-wrap"><table class="table">
        <thead><tr><th>Codes</th><th>Gift</th><th>Redeemed</th><th>Expires</th><th>Created</th><th>Status</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in batches.data.value.items" :key="item.batch_id">
          <td><div class="cell-main"><strong>{{ item.label }}</strong><span class="subtle-text">{{ count(item.code_count) }} codes</span></div></td>
          <td>{{ item.template_name ?? '—' }} <span class="subtle-text">v{{ item.template_version }}</span></td>
          <td class="tabular">{{ count(item.redeemed) }} of {{ count(item.code_count) }}<span v-if="item.revoked" class="subtle-text" style="display:block">{{ count(item.revoked) }} revoked</span></td>
          <td class="nowrap subtle-text">{{ item.expires_at ? dateOnly(item.expires_at) : 'No expiry' }}</td>
          <td class="nowrap subtle-text">{{ dateTime(item.created_at) }}</td>
          <td><StatusBadge :status="item.state === 'revoked' ? 'revoked' : item.expires_at && item.expires_at * 1000 < Date.now() ? 'expired' : 'active'" /></td>
          <td class="actions"><span class="row" style="justify-content:flex-end;flex-wrap:nowrap">
            <button v-if="canWrite" type="button" class="btn btn-secondary btn-sm" :aria-label="'View codes ' + item.label" @click="viewBatch(item.batch_id)">View codes</button>
            <a v-if="canWrite" class="btn btn-ghost btn-sm" :href="'/v1/admin/gift-codes/' + item.batch_id + '/export'" :aria-label="'Export codes ' + item.label"><Download :size="13" aria-hidden="true" />Export</a>
            <button v-if="canWrite && item.state === 'active'" type="button" class="btn btn-ghost btn-sm" :aria-label="'Revoke codes ' + item.label" @click="startCodeRevoke(item.batch_id, item.label)">Revoke</button>
          </span></td>
        </tr></tbody></table></div>
    </StateView>
  </template>

  <template v-else>
    <div class="toolbar"><label class="check"><input v-model="showArchived" type="checkbox"><span class="check-copy"><strong>Show archived</strong></span></label></div>
    <StateView :state="library.state.value" :error="library.error.value" :has-data="!!library.data.value" label="saved gifts" @retry="library.load">
      <EmptyState v-if="!templates.length" :icon="Gift" title="No saved gifts yet" description="Save what you give often, such as a launch bonus, then send it in a few clicks. Editing a saved gift creates a new version; gifts already given keep theirs.">
        <button v-if="canWrite" type="button" class="btn btn-primary" @click="begin('save')">Create a saved gift</button>
      </EmptyState>
      <div v-else class="table-wrap"><table class="table">
        <thead><tr><th>Gift</th><th>Contents</th><th>Version</th><th>Given</th><th>Updated</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in templates" :key="item.template_id">
          <td><div class="cell-main"><strong>{{ item.name }}</strong><span v-if="item.state === 'archived'" class="badge">Archived</span></div></td>
          <td><ul class="stack-xs subtle-text gift-contents"><li v-for="(c, index) in item.components" :key="index">{{ describe(c) }}</li></ul></td>
          <td class="tabular">v{{ item.current_version }}</td><td class="tabular">{{ count(item.delivered) }}</td>
          <td class="nowrap subtle-text">{{ dateTime(item.updated_at) }}</td>
          <td class="actions"><span v-if="canWrite" class="row" style="justify-content:flex-end;flex-wrap:nowrap">
            <template v-if="item.state === 'active'">
              <button type="button" class="btn btn-primary btn-sm" :aria-label="'Send ' + item.name" @click="begin('send', item)"><Send :size="13" aria-hidden="true" />Send</button>
              <button type="button" class="btn btn-secondary btn-sm" :aria-label="'Edit ' + item.name" @click="begin('save', item)"><Pencil :size="13" aria-hidden="true" />Edit</button>
              <button type="button" class="btn btn-ghost btn-sm" :aria-label="'Archive ' + item.name" @click="setState(item, 'archive')"><Archive :size="13" aria-hidden="true" />Archive</button>
            </template>
            <button v-else type="button" class="btn btn-secondary btn-sm" :aria-label="'Restore ' + item.name" @click="setState(item, 'restore')"><RotateCcw :size="13" aria-hidden="true" />Restore</button>
          </span></td>
        </tr></tbody></table></div>
    </StateView>
  </template>

  <UiModal :open="!!revoking" :title="'Revoke gift for ' + (revoking ? personName(revoking.target_uuid) : '')" description="Unused amounts are reclaimed. What the person already used stays used." @close="!revokeBusy && (revoking = null)">
    <template v-if="revoking">
      <span v-if="!revokePreview && !revokeError" class="skeleton" style="height:96px" aria-label="Loading what will be reclaimed" />
      <div v-if="revokePreview" class="subtle-box stack-sm" aria-label="What revoking does now">
        <div v-for="part in revokePreview" :key="part.ordinal as number" class="stack-xs revoke-part">
          <strong>{{ kindLabels[part.kind] }}</strong><span class="subtle-text">{{ describe(part) }}</span><span>{{ effectText(part) }}</span>
        </div>
      </div>
      <p v-if="overLimit" class="callout" data-tone="warning" role="note">After this, they use more storage than their limit. New uploads are blocked until they are under it; nothing is deleted.</p>
      <label v-if="(revoking.send_size ?? 0) > 1 && revoking.send_id" class="check"><input v-model="revokeAll" type="checkbox"><span class="check-copy"><strong>Revoke for all {{ revoking.send_size }} people in this send</strong><small>Each person’s unused amounts are reclaimed the same way.</small></span></label>
      <UiField label="Audit reason" required :error="revokeError" v-slot="{ id, describedby, invalid }">
        <textarea :id="id" v-model="revokeReason" data-suggest="Gift given by mistake" class="textarea" rows="2" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid" />
      </UiField>
    </template>
    <template #footer>
      <button type="button" class="btn btn-secondary" :disabled="revokeBusy" @click="revoking = null">Cancel</button>
      <button type="button" class="btn btn-danger" :disabled="revokeBusy || !revokePreview" @click="confirmRevoke"><span v-if="revokeBusy" class="spinner" aria-hidden="true" />{{ revokeAll ? 'Revoke for ' + revoking?.send_size + ' people' : 'Revoke gift' }}</button>
    </template>
  </UiModal>

  <UiDrawer :open="!!batch" size="lg" :title="'Codes · ' + (batch?.label ?? '')" :description="batch ? `${batch.template_name ?? 'Gift'} v${batch.template_version} · ${batch.expires_at ? 'expires ' + dateOnly(batch.expires_at) : 'no expiry'}` : ''" @close="batch = null">
    <template v-if="batch">
      <p v-if="!batch.viewable" class="callout" data-tone="warning">Codes can’t be shown right now (the code key is not configured). Redeeming still works.</p>
      <div class="row" style="justify-content:space-between"><span class="subtle-text">{{ count(batch.codes.filter(c => c.state === 'redeemed').length) }} redeemed · {{ count(batch.codes.filter(c => c.state === 'available').length) }} unused · {{ count(batch.codes.filter(c => c.state === 'revoked').length) }} revoked</span>
        <a class="btn btn-secondary btn-sm" :href="'/v1/admin/gift-codes/' + batch.batch_id + '/export'"><Download :size="13" aria-hidden="true" />Export CSV</a></div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Code</th><th>Status</th><th>Redeemed by</th><th class="actions"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="code in batch.codes" :key="code.code_id">
          <td><CopyText v-if="code.code" :value="code.code" :display="code.code" :label="'Copy code ' + code.code" /><span v-else class="subtle-text">Hidden</span></td>
          <td><StatusBadge :status="code.state === 'redeemed' && code.gift_state === 'revoked' ? 'revoked' : code.state" :label="code.state === 'available' ? 'Unused' : code.state === 'redeemed' ? (code.gift_state === 'revoked' ? 'Withdrawn' : 'Redeemed') : 'Revoked'" /></td>
          <td><template v-if="code.redeemed_by">{{ personName(code.redeemed_by) }}<span class="subtle-text" style="display:block">{{ dateTime(code.redeemed_at!) }}</span></template><span v-else class="subtle-text">—</span></td>
          <td class="actions"><button v-if="canWrite && (code.state === 'available' || (code.state === 'redeemed' && code.gift_state !== 'revoked'))" type="button" class="btn btn-ghost btn-sm" :aria-label="'Revoke code ' + (code.code ?? '')" @click="startCodeRevoke(batch.batch_id, batch.label, code)">Revoke</button></td>
        </tr></tbody></table></div>
    </template>
  </UiDrawer>

  <UiModal :open="!!codeRevoke" :title="codeRevoke?.code ? 'Revoke this code?' : 'Revoke all codes in “' + (codeRevoke?.label ?? '') + '”?'"
    :description="codeRevoke?.code ? (codeRevoke.code.state === 'available' ? 'The code stops working.' : 'The gift it gave is withdrawn: unused amounts are reclaimed, what was used stays used.') : 'Unused codes stop working, and gifts from redeemed codes are withdrawn (unused amounts are reclaimed).'" @close="!busy && (codeRevoke = null)">
    <UiField v-if="codeRevoke" label="Audit reason" required :error="codeError" v-slot="{ id, describedby, invalid }">
      <textarea :id="id" v-model="codeReason" data-suggest="Promotion withdrawn" class="textarea" rows="2" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid" />
    </UiField>
    <template #footer>
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="codeRevoke = null">Cancel</button>
      <button type="button" class="btn btn-danger" :disabled="busy" @click="confirmCodeRevoke"><span v-if="busy" class="spinner" aria-hidden="true" />{{ codeRevoke?.code ? 'Revoke code' : 'Revoke codes' }}</button>
    </template>
  </UiModal>

  <UiDrawer :open="open" size="lg" :title="mode === 'save' ? (template ? 'Edit saved gift' : 'New saved gift') : template ? 'Send “' + template.name + '”' : 'Send a gift'"
    :description="mode === 'save' ? 'Choose what the gift contains. Saving creates a new version; gifts already given keep theirs.' : 'Choose what to give, who receives it, then review before sending.'"
    :dirty="dirty" :busy="busy" @close="open = false">
    <template #steps><ol class="drawer-steps" style="list-style:none;margin:0">
      <li v-for="(label, index) in steps" :key="label" class="step" :aria-current="step === index + 1 ? 'step' : undefined" :data-done="step > index + 1"><span class="step-num">{{ index + 1 }}</span>{{ label }}</li>
    </ol></template>
    <template v-if="step === 1">
      <div v-if="fixedContents" class="subtle-box stack-sm">
        <strong>{{ template!.name }} · version {{ template!.current_version }}</strong>
        <ul class="stack-xs gift-contents"><li v-for="(c, index) in template!.components" :key="index">{{ describe(c) }}</li></ul>
        <span class="subtle-text">To change the contents, edit the saved gift under Saved gifts.</span>
      </div>
      <template v-else>
        <p v-if="errors.parts" class="field-error" role="alert">{{ errors.parts }}</p>
        <section class="form-section">
          <label class="check"><input v-model="form.parts.apps" type="checkbox"><span class="check-copy"><strong>Lifetime Apps</strong><small>Permanent access, as if purchased. Apps the person already owns are skipped.</small></span></label>
          <UiField v-if="form.parts.apps" label="Apps" required :error="errors.apps" v-slot="{ id, describedby, invalid }">
            <AppPicker v-model="form.appIds" multiple :apps="apps" :eligible="lifetimeEligible" :input-id="id" :describedby="describedby" :invalid="invalid" />
          </UiField>
        </section>
        <section class="form-section">
          <label class="check"><input v-model="form.parts.credits" type="checkbox"><span class="check-copy"><strong>Extra AI credits</strong><small>Separate from plan allowances; plan resets never clear them.</small></span></label>
          <div v-if="form.parts.credits" class="form-grid">
            <UiField label="Credits" hint="Whole number, for example 1000." required :error="errors.credits" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.credits" class="input" type="number" min="1" step="1" inputmode="numeric" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
            <UiField label="Expires" hint="Dates end at 23:59 UTC." optional :error="errors.creditsExpiry"><ExpiryInput v-model="form.creditsExpiry" label="Credits expire on" :invalid="!!errors.creditsExpiry" /></UiField>
          </div>
        </section>
        <section class="form-section">
          <label class="check"><input v-model="form.parts.storage" type="checkbox"><span class="check-copy"><strong>Extra storage</strong><small>Added to the person’s shared storage limit across Apps.</small></span></label>
          <div v-if="form.parts.storage" class="form-grid">
            <UiField label="Amount" required :error="errors.storage" v-slot="{ id, describedby, invalid }"><div class="input-affix"><input :id="id" v-model.number="form.storageAmount" class="input" type="number" min="1" step="any" :aria-describedby="describedby" :aria-invalid="invalid">
              <UiSelect v-model="form.storageUnit" :options="[{ value: 'MB', label: 'MB' }, { value: 'GB', label: 'GB' }]" label="Unit" style="width:84px" /></div></UiField>
            <UiField label="Until" optional :error="errors.storageExpiry"><ExpiryInput v-model="form.storageExpiry" label="Storage until" none-label="Permanent" :invalid="!!errors.storageExpiry" /></UiField>
          </div>
        </section>
        <section class="form-section">
          <label class="check"><input v-model="form.parts.cards" type="checkbox"><span class="check-copy"><strong>Reset cards</strong><small>The person decides when to use them from their Reset cards page.</small></span></label>
          <div v-if="form.parts.cards" class="form-grid">
            <UiField label="Card type" required v-slot="{ id }"><UiSelect :id="id" v-model="form.cardKind" :options="kindOptions" label="Card type" /></UiField>
            <UiField label="Number of cards" hint="1–50" required :error="errors.cards" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.cardCount" class="input" type="number" min="1" max="50" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
            <UiField label="Expires" optional :error="errors.cardExpiry"><ExpiryInput v-model="form.cardExpiry" label="Cards expire on" :invalid="!!errors.cardExpiry" /></UiField>
          </div>
        </section>
        <section class="form-section">
          <label class="check"><input v-model="form.parts.reset" type="checkbox"><span class="check-copy"><strong>Reset usage now</strong><small>Applied immediately. Does nothing if there is no recorded usage.</small></span></label>
          <UiField v-if="form.parts.reset" label="Window" required v-slot="{ id }"><UiSelect :id="id" v-model="form.resetKind" :options="kindOptions" label="Window to reset" /></UiField>
        </section>
        <section class="form-section">
          <label class="check"><input v-model="form.parts.meter" type="checkbox" :disabled="!activeMeters.length"><span class="check-copy"><strong>Meter units</strong><small>{{ activeMeters.length ? 'Adds to an App resource balance, such as exports.' : 'No active meters are defined. Create one under Meters first.' }}</small></span></label>
          <div v-if="form.parts.meter" class="form-grid">
            <UiField label="Meter" required v-slot="{ id }"><UiSelect :id="id" v-model="form.meterKey" :options="meterOptions" placeholder="Choose a meter" label="Meter" /></UiField>
            <UiField label="Quantity" required :error="errors.meter" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.meterQuantity" class="input" type="number" min="1" step="1" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
            <UiField label="Expires" optional :error="errors.meterExpiry"><ExpiryInput v-model="form.meterExpiry" label="Meter units expire on" :invalid="!!errors.meterExpiry" /></UiField>
          </div>
        </section>
      </template>
    </template>
    <template v-else-if="mode === 'send' && step === 2">
      <fieldset class="choice-cards"><legend class="field-label">How to give</legend>
        <label class="choice-card" :data-selected="form.delivery === 'now'"><input v-model="form.delivery" type="radio" name="delivery" value="now"><span class="check-copy"><strong>Send now</strong><small>To one person or several people (up to 100). Each person gets the gift once.</small></span></label>
        <label class="choice-card" :data-selected="form.delivery === 'codes'"><input v-model="form.delivery" type="radio" name="delivery" value="codes"><span class="check-copy"><strong>As codes</strong><small>One-time codes people redeem on their Redeem gift code page. You can view and export the codes at any time.</small></span></label>
      </fieldset>
      <template v-if="form.delivery === 'codes'">
        <div class="form-grid">
          <UiField label="Number of codes" hint="1–1000" required :error="errors.codeCount" v-slot="{ id, describedby, invalid }"><input :id="id" v-model.number="form.codeCount" class="input" type="number" min="1" max="1000" step="1" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
          <UiField label="Codes expire on" hint="Leave empty for no expiry. Ends at 23:59 UTC." optional v-slot="{ id }"><UiDatePicker :id="id" v-model="form.codeExpiry" label="Codes expire on" :min="todayInput(1)" /></UiField>
        </div>
        <UiField label="Label" hint="Shown in the Codes list and to people who redeem them, for example “Newsletter December”." required :error="errors.codeLabel" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.codeLabel" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      </template>
      <UiField v-else label="Recipients" hint="Search by name, email or username, or paste user IDs. Add up to 100 people." required :error="errors.recipients" v-slot="{ id, describedby, invalid }">
        <UserPicker v-model="form.recipients" multiple :input-id="id" :describedby="describedby" :invalid="invalid" />
      </UiField>
    </template>
    <template v-else>
      <div class="subtle-box stack-sm">
        <template v-if="asCodes">
          <div class="kv-row"><span>Codes</span><strong>{{ count(form.codeCount ?? 0) }} × “{{ form.codeLabel }}”</strong></div>
          <div class="kv-row"><span>Codes expire</span><span>{{ form.codeExpiry ? dateOnly(dateInputToEpoch(form.codeExpiry)!) : 'No expiry' }}</span></div>
        </template>
        <template v-else-if="mode === 'send'">
          <div class="kv-row"><span>{{ form.recipients.length === 1 ? 'Recipient' : 'Recipients' }}</span><strong>{{ form.recipients.length === 1 ? personName(form.recipients[0]) : form.recipients.length + ' people' }}</strong></div>
          <div v-if="form.recipients.length > 1" class="subtle-text" style="text-align:right">{{ form.recipients.slice(0, 8).map(id => personName(id)).join(', ') }}{{ form.recipients.length > 8 ? ' and ' + (form.recipients.length - 8) + ' more' : '' }}</div>
        </template>
        <div v-for="(item, index) in (mode === 'send' ? preview ?? components : components)" :key="index" class="kv-row"><span>{{ kindLabels[item.kind] }}</span><span style="text-align:right">{{ describe(item) }}</span></div>
      </div>
      <p v-if="asCodes" class="subtle-text">Each person who redeems a code receives these contents once. “Days after it’s given” counts from the day they redeem.</p>
      <p v-else-if="mode === 'send'" class="subtle-text">This is the server’s preview of what each person receives. Lifetime Apps someone already owns are recorded but change nothing for them.</p>
      <UiField v-if="mode === 'save'" label="Name" hint="For example “Launch bonus” or “Outage compensation”." required :error="errors.name" v-slot="{ id, describedby, invalid }">
        <input :id="id" v-model="form.name" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid">
      </UiField>
      <template v-else-if="!template">
        <label class="check"><input v-model="form.saveAs" type="checkbox" :disabled="asCodes"><span class="check-copy"><strong>{{ asCodes ? 'Saved as a reusable gift (codes need one)' : 'Also save as a reusable gift' }}</strong><small>Send the same contents again later from Saved gifts.</small></span></label>
        <UiField v-if="form.saveAs" label="Name" required :error="errors.name" v-slot="{ id, describedby, invalid }"><input :id="id" v-model="form.name" class="input" maxlength="80" :aria-describedby="describedby" :aria-invalid="invalid"></UiField>
      </template>
      <UiField label="Audit reason" :hint="mode === 'save' ? 'Why the saved gift is created or changed.' : 'Why this gift is being sent. Example: “Compensation for the 3 Dec outage, ticket 4821”.'" required :error="errors.reason" v-slot="{ id, describedby, invalid }">
        <textarea :id="id" v-model="form.reason" :data-suggest="mode === 'save' ? 'Saved gift for a promotion' : 'Goodwill gift from Aryuki support'" class="textarea" rows="3" maxlength="300" :aria-describedby="describedby" :aria-invalid="invalid" />
      </UiField>
    </template>
    <template #footer>
      <span class="foot-note">Step {{ step }} of {{ steps.length }}</span>
      <button v-if="step > 1 && !(fixedContents && step === 2)" type="button" class="btn btn-secondary" :disabled="busy" @click="step--">Back</button>
      <button v-if="step < steps.length" type="button" class="btn btn-primary" :disabled="busy" @click="next"><span v-if="busy" class="spinner" aria-hidden="true" />{{ step === steps.length - 1 ? 'Review' : 'Continue' }}</button>
      <button v-else type="button" class="btn btn-primary" :disabled="busy" @click="finish"><span v-if="busy" class="spinner" aria-hidden="true" />{{ mode === 'save' ? 'Save gift' : asCodes ? 'Create ' + (form.codeCount ?? 0) + ' codes' : form.recipients.length > 1 ? 'Send to ' + form.recipients.length + ' people' : 'Send gift' }}</button>
    </template>
  </UiDrawer>
</template>
