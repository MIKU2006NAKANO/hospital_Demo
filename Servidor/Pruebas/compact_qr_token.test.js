import assert from 'node:assert/strict';
import test from 'node:test';
import CryptoService from '../Servicios/CryptoService.js';
import DatabaseService from '../Servicios/DatabaseService.js';
import QRTokenService from '../Servicios/QRTokenService.js';

test('el QR de referencia es corto y conserva el contenido cifrado en el servidor', async () => {
  const records = new Map();
  const saveOriginal = DatabaseService.saveQrToken;
  const getOriginal = DatabaseService.getQrToken;
  DatabaseService.saveQrToken = async record => records.set(record.token, record);
  DatabaseService.getQrToken = async token => records.get(token) || null;

  try {
    const cryptoService = new CryptoService('clave-de-prueba-segura-de-32-caracteres');
    const generated = await QRTokenService.create(cryptoService, {
      id: 'visit-9001',
      code: 'VIS-9001',
      type: 'visitor',
      visitorName: 'Visitante de prueba',
      targetPatientName: 'Paciente de prueba',
      areaName: 'Pediatría',
      dpi: '1234567890123',
      visitorCount: 1
    });

    assert.match(generated.qrString, /^HQR3_[A-Za-z0-9_-]{16}$/);
    assert.equal(generated.size, 21);
    assert.equal(records.size, 1);

    const resolved = await QRTokenService.resolve(cryptoService, generated.qrString);
    assert.equal(resolved.id, 'visit-9001');
    assert.equal(resolved.data.visitorName, 'Visitante de prueba');
  } finally {
    DatabaseService.saveQrToken = saveOriginal;
    DatabaseService.getQrToken = getOriginal;
  }
});
