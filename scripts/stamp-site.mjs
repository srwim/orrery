// Stamps site/*.html so orrery.css and app.js are fetched fresh whenever they change (browsers and Cloudflare cache them for hours).
// Run after editing either file: npm run site. test/site.test.mjs fails if it was forgotten.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
export const stampOf = (file) => createHash('sha256').update(readFileSync(new URL(`../site/${file}`, import.meta.url))).digest('hex').slice(0, 8);
export const stamped = (html) => ['orrery.css', 'app.js'].reduce((h, f) => h.replace(new RegExp(`((?:href|src)=")${f.replace('.', '\\.')}(?:\\?v=[0-9a-f]+)?(")`, 'g'), `$1${f}?v=${stampOf(f)}$2`), html);
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const dir = new URL('../site/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.html'))) {
    const before = readFileSync(new URL(f, dir), 'utf8'), after = stamped(before);
    if (after !== before) { writeFileSync(new URL(f, dir), after); console.log(`stamped ${f}`); }
  }
}
