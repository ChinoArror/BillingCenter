import { onUnmounted, ref, shallowRef } from 'vue';
import { describeError } from './admin-api';

// Loads JSON for a page section. Keeps the last good data visible while refreshing, ignores responses that
// arrive after a newer request (route or account changes), and distinguishes loading, empty, failed and denied.
export type LoadState = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error' | 'denied' | 'signed-out' | 'unavailable';

export function useResource<T>(source: () => string | null, options: { timeout?: number; transform?: (data: unknown) => T } = {}) {
  const data = shallowRef<T | null>(null);
  const state = ref<LoadState>('idle');
  const error = ref('');
  const code = ref('');
  const fetchedAt = ref<number | null>(null);
  let generation = 0;
  let controller: AbortController | null = null;

  async function load() {
    const url = source();
    if (!url) return;
    const mine = ++generation;
    controller?.abort();
    controller = new AbortController();
    state.value = data.value === null ? 'loading' : 'refreshing';
    try {
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeout ?? 12_000)]) });
      const text = await response.text();
      const body = text ? JSON.parse(text) : null;
      if (mine !== generation) return;
      if (!response.ok) {
        code.value = typeof body?.code === 'string' ? body.code : 'request_failed';
        error.value = describeError(code.value);
        state.value = response.status === 401 ? 'signed-out' : response.status === 403 ? 'denied' : response.status >= 500 || response.status === 429 ? 'unavailable' : 'error';
        return;
      }
      data.value = options.transform ? options.transform(body) : body as T;
      fetchedAt.value = Date.now();
      error.value = ''; code.value = '';
      state.value = 'ready';
    } catch (cause) {
      if (mine !== generation) return;
      if (cause instanceof DOMException && cause.name === 'AbortError' && controller?.signal.aborted) return;
      code.value = cause instanceof DOMException && cause.name === 'TimeoutError' ? 'request_timeout' : 'network_error';
      error.value = code.value === 'request_timeout' ? 'The request took too long. Try again.' : 'Could not reach Aryuki Billing. Check your connection and try again.';
      state.value = 'unavailable';
    }
  }
  onUnmounted(() => { generation++; controller?.abort(); });
  return { data, state, error, code, fetchedAt, load };
}
