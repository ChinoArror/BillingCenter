import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const destination = resolve('artifacts');
mkdirSync(destination, {recursive:true});
for (const name of ['shared-types','auth-sdk','billing-sdk','ai-sdk','storage-sdk','transfer-client','storage-vue']) {
  const result = spawnSync(process.execPath,
    [process.env.npm_execpath, 'pack', '--ignore-scripts', '--pack-destination', destination, '-w', '@aryuki-dev/' + name],
    {stdio:'inherit'});
  if (result.status !== 0) throw new Error('Could not pack ' + name);
}
