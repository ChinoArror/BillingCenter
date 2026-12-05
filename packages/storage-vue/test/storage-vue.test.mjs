import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  StorageUploader,
  createMemoryController,
  describeStorageError,
  formatBytes,
  formatSpeed,
  progressPercent
} from '../dist/index.js';
import manifest from '../storage-vue.manifest.json' with { type: 'json' };

const item = (over) => ({
  id: 'a', name: 'synthetic.bin', sizeBytes: 1000, transferredBytes: 250, speedBytesPerSecond: 2048, state: 'uploading', ...over
});
const render = (controller, props = {}) =>
  renderToString(createSSRApp({ render: () => h(StorageUploader, { controller, ...props }) }));

test('formatters use binary units and tolerate bad input', () => {
  assert.equal(formatBytes(3221225472), '3.00 GiB');
  assert.equal(formatBytes(16 * 1024 * 1024), '16.0 MiB');
  assert.equal(formatBytes(-1), '\u2014');
  assert.equal(formatSpeed(0), '\u2014');
  assert.equal(formatSpeed(1048576), '1.00 MiB/s');
  assert.equal(progressPercent(5, 0), 0);
  assert.equal(progressPercent(2000, 1000), 100);
});

test('error codes map to quota/fatal/retryable kinds', () => {
  assert.equal(describeStorageError('STORAGE_QUOTA_EXCEEDED').kind, 'quota');
  assert.equal(describeStorageError('FILE_TOO_LARGE').kind, 'fatal');
  assert.equal(describeStorageError('NOPE').kind, 'retryable');
  assert.match(describeStorageError(undefined).message, /failed/i);
});

test('renders every state with progress semantics and per-state actions', async () => {
  const states = ['idle', 'reserving', 'uploading', 'paused', 'completing', 'ready', 'error', 'canceled'];
  const controller = createMemoryController(states.map((s) => item({ id: s, state: s, errorCode: s === 'error' ? 'NETWORK_ERROR' : undefined })));
  const html = await render(controller);
  for (const s of states) assert.match(html, new RegExp(`data-state="${s}"`));
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="25"/);
  assert.match(html, /aria-label="Pause: synthetic\.bin"/);
  assert.match(html, /aria-label="Resume: synthetic\.bin"/);
  assert.match(html, /aria-label="Retry: synthetic\.bin"/);
  assert.match(html, /role="alert"/);
  assert.match(html, /2\.00 KiB\/s/);
});

test('quota error shows guidance; fatal errors offer no retry', async () => {
  const quota = await render(createMemoryController([item({ state: 'error', errorCode: 'STORAGE_QUOTA_EXCEEDED' })]));
  assert.match(quota, /asv-message--quota/);
  assert.match(quota, /Not enough storage space/);
  const fatal = await render(createMemoryController([item({ state: 'error', errorCode: 'FILE_TOO_LARGE' })]));
  assert.doesNotMatch(fatal, /Retry:/);
  assert.match(fatal, /Cancel:/);
});

test('requiresFile paused item offers reselect instead of resume', async () => {
  const html = await render(createMemoryController([item({ state: 'paused', requiresFile: true })]));
  assert.match(html, /Select file to resume/);
});

test('quota summary, empty state, labels override and accessibility hooks', async () => {
  const c = createMemoryController();
  c.setQuota({ limitBytes: 1073741824, usedBytes: 536870912 });
  const html = await render(c, { labels: { title: 'Dateien' }, maxFileSizeBytes: 20 * 1024 * 1024 });
  assert.match(html, /Dateien/);
  assert.match(html, /512 MiB of 1\.00 GiB used/);
  assert.match(html, /role="meter"/);
  assert.match(html, /No files yet/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /20\.0 MiB/);
});

test('memory controller implements the contract', () => {
  const c = createMemoryController();
  let notified = 0;
  const off = c.subscribe(() => notified++);
  c.enqueue([new File([new Uint8Array(10)], 'x.txt')]);
  const [first] = c.getItems();
  assert.equal(first.state, 'idle');
  assert.equal(first.sizeBytes, 10);
  c.patch(first.id, { state: 'uploading' });
  c.pause(first.id);
  assert.equal(c.getItems()[0].state, 'paused');
  c.resume(first.id);
  assert.equal(c.getItems()[0].state, 'uploading');
  c.cancel(first.id);
  assert.equal(c.getItems()[0].state, 'canceled');
  off();
  c.pause(first.id);
  assert.equal(notified, 5);
});

test('manifest declares the full state contract and no runtime dependencies', () => {
  assert.equal(manifest.name, '@aryuki-dev/storage-vue');
  assert.deepEqual(manifest.contract.states, ['idle', 'reserving', 'uploading', 'paused', 'completing', 'ready', 'error', 'canceled']);
  assert.deepEqual(manifest.dependencies.runtime, []);
});
