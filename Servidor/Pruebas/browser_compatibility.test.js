import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const localBrowserAssets = [
  'Interfaz/vendor/flatpickr/flatpickr.min.css',
  'Interfaz/vendor/flatpickr/flatpickr.min.js',
  'Interfaz/vendor/flatpickr/es.js',
  'Interfaz/vendor/qrcodejs/qrcode.min.js',
  'Interfaz/vendor/jsqr/jsQR.js',
  'Interfaz/vendor/jspdf/jspdf.umd.min.js',
  'Interfaz/vendor/jspdf/jspdf.plugin.autotable.min.js',
  'Interfaz/vendor/xlsx/xlsx.full.min.js'
];

test('las funciones de navegador usan API segura, recursos locales y respaldo QR', async () => {
  const [index, app, styles] = await Promise.all([
    readFile(resolve(projectRoot, 'index.html'), 'utf8'),
    readFile(resolve(projectRoot, 'Interfaz/app.js'), 'utf8'),
    readFile(resolve(projectRoot, 'Estilos/style.css'), 'utf8')
  ]);

  await Promise.all(localBrowserAssets.map(async asset => {
    const info = await stat(resolve(projectRoot, asset));
    assert.ok(info.size > 1000, `${asset} debe estar incluido localmente`);
  }));

  const scriptSources = [...index.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match => match[1]);
  assert.ok(scriptSources.every(source => !/^https?:\/\//i.test(source)), 'no debe haber scripts funcionales remotos');
  assert.match(index, /Interfaz\/vendor\/jsqr\/jsQR\.js/);
  assert.match(index, /Interfaz\/vendor\/xlsx\/xlsx\.full\.min\.js/);
  assert.match(app, /window\.location\.origin/);
  assert.match(app, /function requestCameraStream\(\)/);
  assert.match(app, /video: true, audio: false/);
  assert.match(app, /typeof window\.BarcodeDetector === 'function'/);
  assert.match(app, /function synchronizeSharedState\(\)/);
  assert.match(app, /sharedStateDirty \? pushSharedState\(\) : pullSharedState\(\)/);
  assert.match(app, /await pushSharedState\(\{ force: true \}\)/);
  assert.match(app, /showPwaInstallControls\(true\)/);
  assert.match(app, /if \(typeof defaultValue === 'string'\) return item;/);
  assert.match(app, /String\(session\.username \|\| ''\)\.toLowerCase\(\) !== username/);
  assert.doesNotMatch(index, /data-sync-status/, 'el estado interno de sincronización no debe mostrarse en la interfaz');
  assert.match(index, /btn-install-app-mobile/);
  assert.match(index, /tab-add-patient-form" novalidate/);
  assert.match(styles, /\.sidebar-brand-logo\s*\{\s*width: 56px;\s*height: 56px;/);
  assert.match(index, /data-password-toggle/);
  assert.match(index, /aria-controls="password"/);
  assert.match(index, /aria-controls="new-password"/);
  assert.match(index, /<option value="empleado">Registro<\/option>/);
  assert.match(index, /<option value="recepcion">Validación<\/option>/);
  assert.match(app, /empleado: \{ label: 'Registro'/);
  assert.match(app, /recepcion: \{ label: 'Validación'/);
  assert.match(app, /Rol: \$\{getRoleLabel\(role\)\}/);
  assert.match(app, /function initPasswordVisibilityToggles\(\)/);
  assert.match(app, /passwordInput\.type = isVisible \? 'text' : 'password'/);
  assert.match(styles, /\.password-visibility-toggle/);
  assert.match(styles, /input::-ms-reveal/);
  assert.match(index, /id="patient-discharge-modal"/);
  assert.match(index, /id="scheduled-discharge-at"/);
  assert.match(index, /id="btn-cancel-scheduled-discharge"/);
  assert.match(app, /function isPatientDischargeScheduled\(patient\)/);
  assert.match(app, /function initPatientDischargeModal\(\)/);
  assert.match(app, /scheduledDischargeStatus = 'scheduled'/);
  assert.match(app, /El paciente seguirá disponible para visitas hasta la fecha programada/);
  assert.match(styles, /\.patient-status-badge\.is-scheduled/);
  assert.match(styles, /\.discharge-modal-content/);
  assert.match(app, /document\.addEventListener\('DOMContentLoaded', async \(\) => \{\s*initAuth\(\);\s*initInstallableApp\(\);\s*initNavigation\(\);/,
    'la navegación debe inicializarse aunque index.html se abra directamente');
  assert.doesNotMatch(app, /function initAuth\(\) \{\s*if \(IS_DIRECT_FILE_LAUNCH\) return;/,
    'la apertura directa no debe desactivar el formulario ni las pestañas');
});
