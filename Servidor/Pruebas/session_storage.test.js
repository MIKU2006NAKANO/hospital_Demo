import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('un token de sesión se recupera como texto tras recargar la página', async () => {
  const app = await readFile(resolve(projectRoot, 'Interfaz/app.js'), 'utf8');
  const start = app.indexOf('function loadFromStorage');
  const end = app.indexOf('\nfunction saveToStorage', start);
  assert.ok(start >= 0 && end > start, 'debe encontrarse el lector de almacenamiento');

  const token = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VybmFtZSI6ImFkbWluIn0.firma';
  const stored = new Map([
    ['h_auth_token', token],
    ['h_auth_session', JSON.stringify({ username: 'admin', token })]
  ]);
  const context = {
    localStorage: { getItem: key => stored.get(key) ?? null }
  };

  vm.runInNewContext(`${app.slice(start, end)}\nresult = { token: loadFromStorage('h_auth_token', ''), session: loadFromStorage('h_auth_session', null) };`, context);

  assert.equal(context.result.token, token);
  assert.equal(context.result.session.username, 'admin');
  assert.equal(context.result.session.token, token);
});
