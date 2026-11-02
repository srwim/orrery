// The WordPress plugin, run under PHP against stand-ins for the WordPress functions it uses (test/wordpress-plugin.php).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('WordPress plugin: connecting, shortcodes, the floating button, send status and the admin screens', (t) => {
  const r = spawnSync('php', ['test/wordpress-plugin.php'], { encoding: 'utf8' });
  if (r.error) return t.skip('needs PHP');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
