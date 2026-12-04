import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  base: './',
  build: {
    outDir: 'dist-baseline',
    emptyOutDir: true,
    rollupOptions: {
      input: 'baseline.html',
    },
  },
});
