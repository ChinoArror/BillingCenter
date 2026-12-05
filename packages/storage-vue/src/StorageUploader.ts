import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type PropType,
  type VNode
} from 'vue';
import {
  ACTIVE_STATES,
  DEFAULT_LABELS,
  describeStorageError,
  formatBytes,
  formatSpeed,
  progressPercent
} from './format.js';
import type { StorageUploaderLabels, UploadController, UploadItem } from './types.js';

let uid = 0;

export const StorageUploader = defineComponent({
  name: 'StorageUploader',
  props: {
    controller: { type: Object as PropType<UploadController>, required: true },
    accept: { type: String, default: undefined },
    multiple: { type: Boolean, default: true },
    disabled: { type: Boolean, default: false },
    /** Client-side hint only; the server policy stays authoritative. */
    maxFileSizeBytes: { type: Number, default: undefined },
    labels: { type: Object as PropType<Partial<StorageUploaderLabels>>, default: () => ({}) }
  },
  emits: {
    error: (_error: unknown, _context: { action: string; id?: string }) => true,
    rejected: (_files: readonly File[]) => true
  },
  setup(props, { emit }) {
    const id = `asv-${++uid}`;
    const items = shallowRef<readonly UploadItem[]>(props.controller.getItems().slice());
    const announcement = ref('');
    const dragging = ref(false);
    const input = ref<HTMLInputElement | null>(null);
    const reselectInput = ref<HTMLInputElement | null>(null);
    let reselectId: string | null = null;
    let lastStates = new Map<string, string>();
    let unsubscribe: (() => void) | null = null;

    const labels = computed<StorageUploaderLabels>(() => ({
      ...DEFAULT_LABELS,
      ...props.labels,
      states: { ...DEFAULT_LABELS.states, ...(props.labels.states ?? {}) }
    }));

    function sync(): void {
      const next = props.controller.getItems().slice();
      // Announce state transitions politely for assistive tech (not every progress tick).
      for (const item of next) {
        const prev = lastStates.get(item.id);
        if (prev !== undefined && prev !== item.state && ['ready', 'error', 'canceled', 'paused'].includes(item.state)) {
          announcement.value = `${item.name}: ${labels.value.states[item.state]}`;
        }
      }
      lastStates = new Map(next.map((i) => [i.id, i.state]));
      items.value = next;
    }

    watch(
      () => props.controller,
      (controller) => {
        unsubscribe?.();
        lastStates = new Map();
        sync();
        unsubscribe = controller.subscribe(sync);
      },
      { immediate: true }
    );
    onBeforeUnmount(() => unsubscribe?.());

    async function run(action: string, itemId: string | undefined, fn: () => void | Promise<void>): Promise<void> {
      try {
        await fn();
      } catch (error) {
        emit('error', error, { action, id: itemId });
      }
    }

    function addFiles(list: FileList | File[] | null): void {
      const files = Array.from(list ?? []);
      if (!files.length || props.disabled) return;
      const max = props.maxFileSizeBytes;
      const accepted = max ? files.filter((f) => f.size <= max) : files;
      if (accepted.length !== files.length) {
        emit('rejected', files.filter((f) => !accepted.includes(f)));
      }
      if (accepted.length) void run('enqueue', undefined, () => props.controller.enqueue(accepted));
    }

    function onDrop(event: DragEvent): void {
      event.preventDefault();
      dragging.value = false;
      addFiles(event.dataTransfer?.files ?? null);
    }

    function onResume(item: UploadItem): void {
      if (item.requiresFile) {
        reselectId = item.id;
        reselectInput.value?.click();
        return;
      }
      void run('resume', item.id, () => props.controller.resume(item.id));
    }

    function renderItem(item: UploadItem): VNode {
      const l = labels.value;
      const percent = progressPercent(item.transferredBytes, item.sizeBytes);
      const busy = item.state === 'reserving' || item.state === 'uploading' || item.state === 'completing';
      const desc = item.state === 'error' ? describeStorageError(item.errorCode) : undefined;
      const labelId = `${id}-${item.id}-name`;
      const buttons: VNode[] = [];

      const btn = (text: string, cls: string, onClick: () => void): VNode =>
        h(
          'button',
          { type: 'button', class: ['asv-btn', cls], 'aria-label': `${text}: ${item.name}`, onClick },
          text
        );

      if (item.state === 'uploading') {
        buttons.push(btn(l.pause, 'asv-btn--ghost', () => void run('pause', item.id, () => props.controller.pause(item.id))));
      }
      if (item.state === 'paused') {
        buttons.push(btn(item.requiresFile ? l.reselect : l.resume, 'asv-btn--primary', () => onResume(item)));
      }
      if (item.state === 'error' && desc?.kind !== 'fatal') {
        buttons.push(btn(item.requiresFile ? l.reselect : l.retry, 'asv-btn--primary', () => onResume(item)));
      }
      if (ACTIVE_STATES.has(item.state) || item.state === 'error') {
        buttons.push(btn(l.cancel, 'asv-btn--ghost', () => void run('cancel', item.id, () => props.controller.cancel(item.id))));
      }

      const meta: string[] = [];
      if (item.state === 'ready') meta.push(formatBytes(item.sizeBytes));
      else meta.push(`${formatBytes(item.transferredBytes)} / ${formatBytes(item.sizeBytes)}`);
      if (item.state === 'uploading') meta.push(formatSpeed(item.speedBytesPerSecond));

      return h('li', { class: ['asv-item', `asv-item--${item.state}`], key: item.id, 'data-state': item.state }, [
        h('div', { class: 'asv-item__head' }, [
          h('span', { class: 'asv-item__name', id: labelId, title: item.name }, item.name),
          h('span', { class: ['asv-badge', `asv-badge--${item.state}`] }, l.states[item.state])
        ]),
        item.state !== 'canceled'
          ? h('div', {
              class: ['asv-progress', busy && 'asv-progress--busy'],
              role: 'progressbar',
              'aria-labelledby': labelId,
              'aria-valuemin': 0,
              'aria-valuemax': 100,
              'aria-valuenow': percent,
              'aria-valuetext': `${percent}%, ${l.states[item.state]}`
            }, [h('div', { class: 'asv-progress__bar', style: { inlineSize: `${percent}%` } })])
          : null,
        h('div', { class: 'asv-item__foot' }, [
          h('span', { class: 'asv-item__meta' }, meta.join(' · ')),
          h('span', { class: 'asv-item__actions' }, buttons)
        ]),
        desc
          ? h('p', { class: ['asv-message', `asv-message--${desc.kind}`], role: 'alert' }, desc.message)
          : null
      ]);
    }

    return () => {
      const l = labels.value;
      const quota = props.controller.getQuota?.();
      const quotaPercent = quota ? progressPercent(quota.usedBytes, quota.limitBytes) : 0;
      return h('section', { class: 'asv-root', 'aria-labelledby': `${id}-title` }, [
        h('header', { class: 'asv-header' }, [
          h('h2', { class: 'asv-title', id: `${id}-title` }, l.title),
          quota
            ? h('div', { class: 'asv-quota' }, [
                h('span', { class: 'asv-quota__text' }, l.quotaSummary(formatBytes(quota.usedBytes), formatBytes(quota.limitBytes))),
                h('div', {
                  class: ['asv-progress', 'asv-progress--thin', quotaPercent >= 90 && 'asv-progress--warn'],
                  role: 'meter',
                  'aria-label': l.quotaSummary(formatBytes(quota.usedBytes), formatBytes(quota.limitBytes)),
                  'aria-valuemin': 0,
                  'aria-valuemax': quota.limitBytes,
                  'aria-valuenow': Math.min(quota.usedBytes, quota.limitBytes)
                }, [h('div', { class: 'asv-progress__bar', style: { inlineSize: `${quotaPercent}%` } })])
              ])
            : null
        ]),
        h(
          'div',
          {
            class: ['asv-drop', dragging.value && 'asv-drop--active', props.disabled && 'asv-drop--disabled'],
            onDragover: (e: DragEvent) => {
              e.preventDefault();
              if (!props.disabled) dragging.value = true;
            },
            onDragleave: () => (dragging.value = false),
            onDrop
          },
          [
            h('span', { class: 'asv-drop__hint' }, l.dropHint),
            h(
              'button',
              { type: 'button', class: 'asv-btn asv-btn--primary', disabled: props.disabled, onClick: () => input.value?.click() },
              l.choose
            ),
            props.maxFileSizeBytes
              ? h('span', { class: 'asv-drop__limit' }, `\u2264 ${formatBytes(props.maxFileSizeBytes)}`)
              : null,
            h('input', {
              ref: input,
              class: 'asv-visually-hidden',
              type: 'file',
              tabindex: -1,
              'aria-hidden': 'true',
              accept: props.accept,
              multiple: props.multiple,
              onChange: (e: Event) => {
                const el = e.target as HTMLInputElement;
                addFiles(el.files);
                el.value = '';
              }
            }),
            h('input', {
              ref: reselectInput,
              class: 'asv-visually-hidden',
              type: 'file',
              tabindex: -1,
              'aria-hidden': 'true',
              accept: props.accept,
              onChange: (e: Event) => {
                const el = e.target as HTMLInputElement;
                const file = el.files?.[0];
                const target = reselectId;
                reselectId = null;
                el.value = '';
                if (file && target) void run('resume', target, () => props.controller.resume(target, file));
              }
            })
          ]
        ),
        items.value.length
          ? h('ul', { class: 'asv-list' }, items.value.map(renderItem))
          : h('p', { class: 'asv-empty' }, l.empty),
        h('div', { class: 'asv-visually-hidden', role: 'status', 'aria-live': 'polite' }, announcement.value)
      ]);
    };
  }
});
