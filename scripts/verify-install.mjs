import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const cwd = mkdtempSync(join(tmpdir(), 'aryuki-sdk-install-'));
const names = ['shared-types','auth-sdk','billing-sdk','ai-sdk','storage-sdk','transfer-client','storage-vue'];
const published = process.argv.includes('--published');
const manifests = names.map(name=>JSON.parse(readFileSync(resolve('packages',name,'package.json'),'utf8')));
try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({name:'aryuki-fixture-consumer',type:'module',private:true}));
  let specs;
  if (published) {
    writeFileSync(join(cwd,'.npmrc'),'@aryuki-dev:registry=https://npm.pkg.github.com\n');
    specs=manifests.map(({name,version})=>name+'@'+version);
  } else {
    mkdirSync(join(cwd,'packages'));
    specs=manifests.map(({name,version})=>{
      const tarball=name.slice(1).replace('/','-')+'-'+version+'.tgz';
      copyFileSync(resolve('artifacts',tarball),join(cwd,'packages',tarball));
      return './packages/'+tarball;
    });
  }
  const install = spawnSync(process.execPath, [process.env.npm_execpath, 'install', published ? '--prefer-online' : '--offline',
    '--ignore-scripts', '--no-audit', '--no-fund', ...specs], {cwd, stdio:'inherit'});
  if (install.status !== 0) throw new Error(published ? 'Registry installation failed' : 'Offline tarball install failed');
  for (const name of ['fixture.mjs','run.mjs']) copyFileSync(resolve('examples', name), join(cwd, name));
  const run = spawnSync(process.execPath, ['run.mjs'], {cwd, stdio:'inherit'});
  if (run.status !== 0) throw new Error('Installed package smoke test failed');
  writeFileSync(join(cwd,'storage-smoke.mjs'), `
    import assert from 'node:assert/strict';
    import {createStorageHandler,S3CompatibleAdapter} from '@aryuki-dev/storage-sdk';
    import {TransferClient} from '@aryuki-dev/transfer-client';
    import {StorageUploader} from '@aryuki-dev/storage-vue';
    assert.equal(typeof createStorageHandler,'function');
    assert.equal(typeof S3CompatibleAdapter,'function');
    assert.equal(typeof TransferClient,'function');
    assert.equal(StorageUploader.name,'StorageUploader');
  `);
  const storage = spawnSync(process.execPath, ['storage-smoke.mjs'], {cwd, stdio:'inherit'});
  if (storage.status !== 0) throw new Error('Installed storage package smoke test failed');
  if (published) {
    const lock=JSON.parse(readFileSync(join(cwd,'package-lock.json'),'utf8'));
    for (const {name,version} of manifests) {
      const item=lock.packages['node_modules/'+name];
      if (item?.version!==version || new URL(item.resolved).origin!=='https://npm.pkg.github.com') {
        throw new Error('Unexpected installed package source for '+name);
      }
      console.log(name+'@'+version,'installed from GitHub Packages');
    }
  }
} finally {
  rmSync(cwd, {recursive:true, force:true});
}
