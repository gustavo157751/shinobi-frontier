import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Issue #30, M21b: testes do web com Vitest sobre o Vite 8. Config
// separada do vite.config.ts para build e teste não se misturarem.
// globals: true habilita o cleanup automático do Testing Library.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
});
