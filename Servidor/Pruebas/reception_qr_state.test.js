import assert from 'node:assert/strict';
import test from 'node:test';
import QRStateService from '../Servicios/QRStateService.js';

test('Recepción registra entrada, salida y bloquea reutilizar el QR', async () => {
  const records = new Map();
  const originalGet = QRStateService.getConsumedRecord;
  const originalMark = QRStateService.markConsumed;
  const originalUpdate = QRStateService.updateMetadata;

  QRStateService.getConsumedRecord = async qrId => records.get(qrId) || null;
  QRStateService.markConsumed = async (qrId, metadata) => {
    records.set(qrId, { qrId, consumedAt: metadata.entryAt, metadata });
  };
  QRStateService.updateMetadata = async (qrId, metadata) => {
    const record = records.get(qrId);
    records.set(qrId, { ...record, metadata });
  };

  try {
    const entry = await QRStateService.registerVisitScan('visit-100', { scannedBy: 'recepcion' });
    assert.equal(entry.action, 'entry');
    assert.ok(entry.entryAt);
    assert.equal(entry.exitAt, null);

    const exit = await QRStateService.registerVisitScan('visit-100', { scannedBy: 'recepcion' });
    assert.equal(exit.action, 'exit');
    assert.equal(exit.entryAt, entry.entryAt);
    assert.ok(exit.exitAt);

    await assert.rejects(
      () => QRStateService.registerVisitScan('visit-100', { scannedBy: 'recepcion' }),
      /ya fue finalizada/
    );
  } finally {
    QRStateService.getConsumedRecord = originalGet;
    QRStateService.markConsumed = originalMark;
    QRStateService.updateMetadata = originalUpdate;
  }
});
