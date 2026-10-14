import test from 'node:test';
import assert from 'node:assert/strict';
import CryptoService from '../Servicios/CryptoService.js';
import TwoFactorService from '../Servicios/TwoFactorService.js';

const service = new CryptoService(
  '01234567890123456789012345678901',
  'abcdefghijklmnopqrstuvwxyz123456',
  2,
  null,
  'signing-key-that-is-long-enough-for-tests',
  60,
  false
);

test('cifra y verifica un QR firmado', () => {
  const generated = service.generateEncryptedQRData({ id: 'test-1', code: 'CH-001', type: 'visitor' });
  const value = service.verifyAndDecryptQR(generated.qrString);
  assert.equal(value.id, 'test-1');
  assert.equal(value.code, 'CH-001');
});

test('rechaza QR sin firma cuando no se habilitó compatibilidad heredada', () => {
  assert.throws(() => service.verifyAndDecryptQR(JSON.stringify({ id: 'test-1', code: 'CH-001' })), /formato no soportado/);
});

test('rechaza firmas o tokens con datos alterados sin lanzar un error criptográfico interno', () => {
  const generated = service.generateEncryptedQRData({ id: 'test-2', code: 'CH-002' });
  let tampered;
  if (generated.qrString.startsWith('HQ2_')) {
    tampered = generated.qrString.slice(0, 10) + (generated.qrString[10] === 'A' ? 'B' : 'A') + generated.qrString.slice(11);
  } else {
    const payload = JSON.parse(generated.qrString);
    payload.signature = 'AA==';
    tampered = JSON.stringify(payload);
  }
  assert.throws(() => service.verifyAndDecryptQR(tampered), /Firma digital inválida|alterado/);
});

test('soporta descifrar QRs generados con el formato anterior v1 (retrocompatibilidad)', () => {
  const payloadV1 = { id: 'legacy-1', code: 'CH-OLD', type: 'visitor', data: { visitorName: 'Pedro' } };
  const encrypted = service.encrypt(payloadV1);
  const encryptedString = JSON.stringify(encrypted);
  const signature = service._signPayload(encryptedString);
  const qrEnvelope = JSON.stringify({
    encrypted,
    signature,
    signatureVersion: 1,
    expiresAt: new Date(Date.now() + 86400000).toISOString()
  });

  const decrypted = service.verifyAndDecryptQR(qrEnvelope);
  assert.equal(decrypted.id, 'legacy-1');
  assert.equal(decrypted.code, 'CH-OLD');
});

test('rechaza QRs corruptos o truncados limpiamente', () => {
  assert.throws(() => service.verifyAndDecryptQR('HQ2_AA=='), /incompleto o corrupto|inválido/);
});

test('los códigos de respaldo solo se pueden usar una vez', () => {
  const codes = [{ code: 'ABCDE123', used: false }];
  const first = TwoFactorService.validateBackupCode('ABCDE123', codes);
  assert.equal(first.valid, true);
  assert.equal(TwoFactorService.validateBackupCode('ABCDE123', first.backupCodes).valid, false);
});

test('un QR firmado puede validarse más de una vez para registrar entrada y salida', () => {
  const generated = service.generateEncryptedQRData({ id: 'visit-test', code: 'CH-003' });
  assert.equal(service.verifyAndDecryptQR(generated.qrString).id, 'visit-test');
  assert.equal(service.verifyAndDecryptQR(generated.qrString).id, 'visit-test');
});

test('un pase QR se emite con vencimiento de dos horas', () => {
  const twoHourService = new CryptoService(
    '01234567890123456789012345678901',
    null,
    1,
    null,
    'signing-key-that-is-long-enough-for-tests',
    120,
    false
  );
  const generated = twoHourService.generateEncryptedQRData({ id: 'two-hours', code: 'CH-120' });
  const scanned = twoHourService.verifyAndDecryptQR(generated.qrString);
  const minutesUntilExpiry = (new Date(scanned.expiresAt).getTime() - Date.now()) / 60000;

  assert.ok(minutesUntilExpiry > 119 && minutesUntilExpiry <= 120.1);
});

test('un QR vencido informa claramente que expiró', () => {
  const expiredService = new CryptoService(
    '01234567890123456789012345678901',
    null,
    1,
    null,
    'signing-key-that-is-long-enough-for-tests',
    -1,
    false
  );
  const generated = expiredService.generateEncryptedQRData({ id: 'expired', code: 'CH-EXP' });
  assert.throws(() => expiredService.verifyAndDecryptQR(generated.qrString), /QR expirado/);
});
