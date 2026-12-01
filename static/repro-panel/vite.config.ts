import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base is mandatory for Atlassian Forge Custom UI static resource hosting.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
