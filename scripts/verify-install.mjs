import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const cwd = mkdtempSync(join(tmpdir(), 'aryuki-sdk-install-'));
const names = ['shared-types','auth-sdk','billing-sdk','ai-sdk','storage-sdk','transfer-client','storage-vue'];
try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({name:'aryuki-fixture-consumer',type:'module',private:true}));
  mkdirSync(join(cwd, 'packages'));
  for (const name of names) {
    const tarball = 'aryuki-' + name + '-0.1.0-alpha.1.tgz';
    copyFileSync(resolve('artifacts', tarball), join(cwd, 'packages', tarball));
  }
  const tarballs = names.map(name => './packages/aryuki-' + name + '-0.1.0-alpha.1.tgz');
  const install = spawnSync(process.execPath, [process.env.npm_execpath, 'install', '--offline',
    '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs], {cwd, stdio:'inherit'});
  if (install.status !== 0) throw new Error('Offline tarball install failed');
  for (const name of ['fixture.mjs','run.mjs']) copyFileSync(resolve('examples', name), join(cwd, name));
  const run = spawnSync(process.execPath, ['run.mjs'], {cwd, stdio:'inherit'});
  if (run.status !== 0) throw new Error('Installed package smoke test failed');
  writeFileSync(join(cwd,'storage-smoke.mjs'), `
    import assert from 'node:assert/strict';
    import {createStorageHandler,S3CompatibleAdapter} from '@aryuki/storage-sdk';
    import {TransferClient} from '@aryuki/transfer-client';
    import {StorageUploader} from '@aryuki/storage-vue';
    assert.equal(typeof createStorageHandler,'function');
    assert.equal(typeof S3CompatibleAdapter,'function');
    assert.equal(typeof TransferClient,'function');
    assert.equal(StorageUploader.name,'StorageUploader');
  `);
  const storage = spawnSync(process.execPath, ['storage-smoke.mjs'], {cwd, stdio:'inherit'});
  if (storage.status !== 0) throw new Error('Installed storage package smoke test failed');
} finally {
  rmSync(cwd, {recursive:true, force:true});
}
