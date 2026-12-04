import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

const root = process.cwd();
const viteBin = join(root, 'node_modules', 'vite', 'bin', 'vite.js');

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function measureDir(dirName) {
  const dir = join(root, dirName);
  const files = walk(dir);
  const buckets = {
    js: { count: 0, raw: 0, gzip: 0, brotli: 0 },
    css: { count: 0, raw: 0, gzip: 0, brotli: 0 },
    fonts: { count: 0, raw: 0, gzip: 0, brotli: 0 },
    html: { count: 0, raw: 0, gzip: 0, brotli: 0 },
    other: { count: 0, raw: 0, gzip: 0, brotli: 0 },
  };
  const details = [];

  for (const f of files) {
    const buf = readFileSync(f);
    const raw = statSync(f).size;
    const gz = gzipSync(buf, { level: 9 }).length;
    const br = brotliCompressSync(buf, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length;
    const ext = extname(f).toLowerCase();
    let cat = 'other';
    if (ext === '.js' || ext === '.mjs') cat = 'js';
    else if (ext === '.css') cat = 'css';
    else if (ext === '.woff2' || ext === '.woff' || ext === '.ttf') cat = 'fonts';
    else if (ext === '.html') cat = 'html';

    buckets[cat].count += 1;
    buckets[cat].raw += raw;
    buckets[cat].gzip += gz;
    buckets[cat].brotli += br;
    details.push({ file: f.replace(dir + '\\', '').replace(/\\/g, '/'), cat, raw, gz, br });
  }

  const total = Object.values(buckets).reduce(
    (acc, b) => ({
      count: acc.count + b.count,
      raw: acc.raw + b.raw,
      gzip: acc.gzip + b.gzip,
      brotli: acc.brotli + b.brotli,
    }),
    { count: 0, raw: 0, gzip: 0, brotli: 0 },
  );

  const codeOnly = {
    count: buckets.js.count + buckets.css.count + buckets.html.count,
    raw: buckets.js.raw + buckets.css.raw + buckets.html.raw,
    gzip: buckets.js.gzip + buckets.css.gzip + buckets.html.gzip,
    brotli: buckets.js.brotli + buckets.css.brotli + buckets.html.brotli,
  };

  return { dirName, buckets, codeOnly, total, details };
}

console.log('Building Astryx-Vue variant...');
execFileSync(process.execPath, [viteBin, 'build', '--config', 'vite.config.astryx.ts'], { stdio: 'inherit' });
console.log('Building Paired Baseline variant...');
execFileSync(process.execPath, [viteBin, 'build', '--config', 'vite.config.baseline.ts'], { stdio: 'inherit' });

const astryx = measureDir('dist-astryx');
const baseline = measureDir('dist-baseline');

console.log('\n=== PAIRED BUILD BENCHMARK (JSON) ===');
console.log(JSON.stringify({ astryx, baseline }, null, 2));
