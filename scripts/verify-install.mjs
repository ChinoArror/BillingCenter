import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const cwd = mkdtempSync(join(tmpdir(), 'aryuki-sdk-install-'));
const names = ['shared-types','auth-sdk','billing-sdk','ai-sdk'];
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
} finally {
  rmSync(cwd, {recursive:true, force:true});
}
