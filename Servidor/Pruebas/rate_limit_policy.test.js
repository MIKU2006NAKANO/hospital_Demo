import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('el límite general no bloquea la sincronización ni reemplaza el límite de autenticación', async () => {
  const security = await readFile(resolve(projectRoot, 'Servidor/Seguridad/security.js'), 'utf8');

  assert.match(security, /req\.path === '\/api\/shared-state'/);
  assert.match(security, /req\.path\.startsWith\('\/api\/auth\/'\)/);
  assert.match(security, /skipSuccessfulRequests: true/);
});
