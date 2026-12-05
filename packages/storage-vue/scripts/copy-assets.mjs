import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
copyFileSync(new URL('../src/storage-vue.css', import.meta.url), new URL('../dist/storage-vue.css', import.meta.url));
