import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('la PWA es instalable sin guardar datos clínicos en Cache Storage', async () => {
  const [manifestText, index, serviceWorker] = await Promise.all([
    readFile(resolve(projectRoot, 'manifest.webmanifest'), 'utf8'),
    readFile(resolve(projectRoot, 'index.html'), 'utf8'),
    readFile(resolve(projectRoot, 'service-worker.js'), 'utf8')
  ]);
  const manifest = JSON.parse(manifestText);

  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.ok(manifest.icons.some(icon => icon.type === 'image/png' && icon.sizes === '300x300'));
  assert.match(index, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(index, /id="btn-install-app"/);
  assert.match(serviceWorker, /addEventListener\('fetch'/);
  assert.doesNotMatch(serviceWorker, /caches\./i);
  assert.doesNotMatch(serviceWorker, /respondWith\s*\(/i);
});
