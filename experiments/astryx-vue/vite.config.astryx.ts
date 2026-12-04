import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  plugins: [vue()],
  base: './',
  resolve: {
    // Workaround for Vite 6.4.6 failing to resolve @astryx-vue/themes@0.43.1
    // wildcard CSS exports: "./*.css": { "types": "./css.d.ts", "default": "./*.css" }
    alias: [
      {
        find: /^@astryx-vue\/themes\/(.+)$/,
        replacement: resolve(__dirname, 'node_modules/@astryx-vue/themes/$1'),
      },
    ],
  },
  build: {
    outDir: 'dist-astryx',
    emptyOutDir: true,
    rollupOptions: {
      input: 'astryx.html',
    },
  },
});
