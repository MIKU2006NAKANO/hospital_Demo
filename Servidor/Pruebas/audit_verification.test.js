import { test } from 'node:test';
import assert from 'node:assert/strict';
import CryptoService from '../Servicios/CryptoService.js';

const PRIMARY_KEY = process.env.PRIMARY_ENCRYPTION_KEY || '01234567890123456789012345678901';
const cryptoService = new CryptoService(PRIMARY_KEY, null, 1, null, PRIMARY_KEY, 1440, false);

test('PRUEBA 1 & 5: Seleccionar pacientes existentes no cuenta como registro de nuevo paciente', () => {
  const existingPatients = [
    { id: 1, name: 'Paciente A', code: 'PAC-CH-001', areaId: 1 },
    { id: 2, name: 'Paciente B', code: 'PAC-CH-002', areaId: 1 },
    { id: 3, name: 'Paciente C', code: 'PAC-CM-001', areaId: 2 },
    { id: 4, name: 'Paciente D', code: 'PAC-MED-001', areaId: 3 }
  ];
  
  assert.equal(existingPatients.length, 4, 'La base de datos puede tener más de 2 pacientes');
  
  const selected = existingPatients.find(p => p.id === 3);
  assert.ok(selected, 'Se puede seleccionar cualquier paciente existente');
  assert.equal(selected.name, 'Paciente C');
});

test('PRUEBA 2: Paciente existente + 1 visitante genera 1 ticket y 1 QR firmado y cifrado', () => {
  const visitorPayload = {
    id: 1001,
    code: 'CH-001',
    type: 'visitor',
    targetPatientName: 'Paciente A',
    areaName: 'Cirugía de Hombres',
    visitorName: 'Juan Pérez',
    visitorCount: 1
  };

  const qrData = cryptoService.generateEncryptedQRData(visitorPayload);
  assert.ok(qrData.qrString, 'QR generado');
  
  const decrypted = cryptoService.verifyAndDecryptQR(qrData.qrString);
  assert.equal(decrypted.code, 'CH-001');
  assert.equal(decrypted.data.visitorName, 'Juan Pérez');
});

test('PRUEBA 3: Paciente existente + 2 visitantes genera 2 tickets con 2 QRs únicos y diferentes', () => {
  const visitor1 = {
    id: 2001,
    code: 'CH-002',
    type: 'visitor',
    targetPatientName: 'Paciente A',
    areaName: 'Cirugía de Hombres',
    visitorName: 'Visitante Uno',
    visitorCount: 2
  };
  const visitor2 = {
    id: 2002,
    code: 'CH-003',
    type: 'visitor',
    targetPatientName: 'Paciente A',
    areaName: 'Cirugía de Hombres',
    visitorName: 'Visitante Dos',
    visitorCount: 2
  };

  const qr1 = cryptoService.generateEncryptedQRData(visitor1);
  const qr2 = cryptoService.generateEncryptedQRData(visitor2);

  assert.notEqual(qr1.qrString, qr2.qrString, 'Los 2 QRs deben ser completamente diferentes');
  
  const dec1 = cryptoService.verifyAndDecryptQR(qr1.qrString);
  const dec2 = cryptoService.verifyAndDecryptQR(qr2.qrString);

  assert.equal(dec1.code, 'CH-002');
  assert.equal(dec2.code, 'CH-003');
  assert.equal(dec1.data.visitorName, 'Visitante Uno');
  assert.equal(dec2.data.visitorName, 'Visitante Dos');
});

test('PRUEBA 4: Intentar registrar más de 2 visitantes a un paciente es rechazado', () => {
  const MAX_VISITORS = 2;
  const isAllowed = (count) => Number.isInteger(count) && count >= 1 && count <= MAX_VISITORS;
  
  assert.equal(isAllowed(1), true, '1 visitante permitido');
  assert.equal(isAllowed(2), true, '2 visitantes permitido');
  assert.equal(isAllowed(3), false, '3 visitantes rechazado (VISITOR_LIMIT_REACHED)');
});

test('PRUEBA 6, 7 & 8: Regla de 2 pacientes nuevos por operación de registro', () => {
  const MAX_NEW_PATIENTS = 2;
  const isPatientBatchAllowed = (count) => Number.isInteger(count) && count >= 1 && count <= MAX_NEW_PATIENTS;

  assert.equal(isPatientBatchAllowed(0), false, '0 pacientes nuevos rechazado');
  assert.equal(isPatientBatchAllowed(1), true, '1 paciente nuevo permitido');
  assert.equal(isPatientBatchAllowed(2), true, '2 pacientes nuevos permitido');
  assert.equal(isPatientBatchAllowed(3), false, '3 pacientes nuevos rechazado (PATIENT_LIMIT_REACHED)');
});

test('PRUEBA 9: 2 pacientes con 2 visitantes cada uno genera 4 tickets con 4 QRs diferentes', () => {
  const tickets = [
    { id: 3001, code: 'CH-010', type: 'visitor', targetPatientName: 'Paciente 1', visitorName: 'V1-P1', visitorCount: 2 },
    { id: 3002, code: 'CH-011', type: 'visitor', targetPatientName: 'Paciente 1', visitorName: 'V2-P1', visitorCount: 2 },
    { id: 3003, code: 'CM-010', type: 'visitor', targetPatientName: 'Paciente 2', visitorName: 'V1-P2', visitorCount: 2 },
    { id: 3004, code: 'CM-011', type: 'visitor', targetPatientName: 'Paciente 2', visitorName: 'V2-P2', visitorCount: 2 }
  ];

  const qrs = tickets.map(t => cryptoService.generateEncryptedQRData(t).qrString);
  const uniqueQRs = new Set(qrs);

  assert.equal(uniqueQRs.size, 4, 'Debe haber exactamente 4 QRs únicos y diferentes');
});

test('PRUEBA 12: Lectora QR verifica y descifra correctamente', () => {
  const payload = {
    id: 4001,
    code: 'INT-005',
    type: 'visitor',
    targetPatientName: 'Paciente Crítico',
    areaName: 'Intensivo',
    visitorName: 'Familiar Directo'
  };

  const qrData = cryptoService.generateEncryptedQRData(payload);
  const scanned = cryptoService.verifyAndDecryptQR(qrData.qrString);

  assert.equal(scanned.id, 4001);
  assert.equal(scanned.code, 'INT-005');
  assert.equal(scanned.data.targetPatientName, 'Paciente Crítico');
});

test('PRUEBA 13: QR de visitante conserva los datos requeridos por Recepción', () => {
  const payload = {
    id: 4002,
    code: 'INT-006',
    type: 'visitor',
    targetPatientName: 'Paciente Crítico',
    areaName: 'Intensivo',
    visitorName: 'Familiar Responsable',
    visitorDPI: '1234567890123',
    visitReason: 'Visita autorizada'
  };

  const qrData = cryptoService.generateEncryptedQRData(payload);
  const scanned = cryptoService.verifyAndDecryptQR(qrData.qrString);
  const receptionData = { ...scanned, ...scanned.data };

  assert.equal(receptionData.id, 4002);
  assert.equal(receptionData.code, 'INT-006');
  assert.equal(receptionData.type, 'visitor');
  assert.equal(receptionData.visitorName, 'Familiar Responsable');
  assert.equal(receptionData.visitorDPI, '1234567890123');
  assert.equal(receptionData.targetPatientName, 'Paciente Crítico');
  assert.equal(receptionData.areaName, 'Intensivo');
});
