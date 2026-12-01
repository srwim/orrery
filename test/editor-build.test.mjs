// The page editor's script is built from editor/ (Solid 2.0, Vite) and committed as src/editor.client.js, so deploys
// need no build step. This rebuilds it and fails if the committed copy is out of date: run `npm run build`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('the committed editor bundle matches editor/ (run npm run build after changing it)', () => {
  const out = mkdtempSync(join(tmpdir(), 'orrery-editor-'));
  try {
    execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { env: { ...process.env, EDITOR_OUT: out }, stdio: 'pipe' });
    assert.ok(readFileSync(join(out, 'editor.client.js'), 'utf8') === readFileSync('src/editor.client.js', 'utf8'), 'src/editor.client.js is stale: run npm run build and commit it');
  } finally { rmSync(out, { recursive: true, force: true }); }
});
