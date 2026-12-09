import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  build: {
    license: { fileName: 'renderer-licenses.json' },
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        draft: fileURLToPath(new URL('./draft.html', import.meta.url)),
      },
    },
  },
});
