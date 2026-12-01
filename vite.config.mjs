// Builds the page editor (editor/, Solid 2.0) into one script the worker serves as /static/editor.js.
// Built, never committed: wrangler runs it before deploy and dev ([build] in wrangler.toml), npm test before the tests.
import { defineConfig } from 'vite';
import solid from '@solidjs/vite-plugin';

export default defineConfig({
  plugins: [solid()],
  logLevel: 'warn',
  build: {
    outDir: process.env.EDITOR_OUT || 'src',
    emptyOutDir: false,
    minify: true,
    target: 'es2020',
    lib: { entry: 'editor/main.jsx', formats: ['iife'], name: 'OrreryEditor', fileName: () => 'editor.client.js' }
  }
});
