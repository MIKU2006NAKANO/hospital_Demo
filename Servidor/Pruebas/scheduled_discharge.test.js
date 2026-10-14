import assert from 'node:assert/strict';
import test from 'node:test';
import DatabaseService from '../Servicios/DatabaseService.js';

function patient(overrides = {}) {
  return {
    id: 'patient',
    type: 'patient',
    code: 'MED-001',
    patientName: 'Ana Pérez',
    admissionStatus: 'admitted',
    scheduledDischargeStatus: 'scheduled',
    scheduledDischargeAt: '2026-10-13T10:00:00.000Z',
    scheduledDischargeBy: 'registro',
    scheduledDischargeCreatedAt: '2026-10-13T09:00:00.000Z',
    scheduledDischargeNote: 'Continuar el tratamiento ambulatorio.',
    updatedAt: '2026-10-13T09:00:00.000Z',
    ...overrides
  };
}

test('los egresos programados vencidos se ejecutan una sola vez y dejan auditoría', async () => {
  const original = {
    pool: DatabaseService.pool,
    isUsingLocalDb: DatabaseService.isUsingLocalDb,
    storageMode: DatabaseService.storageMode,
    localData: DatabaseService.localData,
    writeChain: DatabaseService.sharedStateWriteChain,
    saveLocalDb: DatabaseService._saveLocalDb
  };

  let localWrites = 0;
  const duePatient = patient({ id: 'due-patient' });
  const futurePatient = patient({
    id: 'future-patient',
    code: 'MED-002',
    patientName: 'Beatriz López',
    scheduledDischargeAt: '2026-10-13T11:00:00.000Z'
  });
  const invalidSchedule = patient({
    id: 'invalid-schedule',
    code: 'MED-003',
    scheduledDischargeAt: 'sin fecha válida'
  });
  const visitor = {
    id: 'visitor-ticket',
    type: 'visitor',
    admissionStatus: 'admitted',
    scheduledDischargeStatus: 'scheduled',
    scheduledDischargeAt: '2026-10-13T10:00:00.000Z',
    updatedAt: '2026-10-13T09:00:00.000Z'
  };

  DatabaseService.pool = null;
  DatabaseService.isUsingLocalDb = true;
  DatabaseService.storageMode = 'json';
  DatabaseService.sharedStateWriteChain = Promise.resolve();
  DatabaseService.localData = {
    users: [],
    qr_consumed: [],
    qr_tokens: [],
    audit_logs: [],
    shared_state: {
      revision: 7,
      updatedAt: '2026-10-13T09:00:00.000Z',
      state: {
        areas: [],
        fields: [],
        tickets: [duePatient, futurePatient, invalidSchedule, visitor],
        visits: [],
        ingressLog: [],
        auditLogs: [{ id: 'previous-audit', timestamp: '2026-10-13T08:00:00.000Z' }],
        deletions: [],
        ticketCounters: {}
      }
    }
  };
  DatabaseService._saveLocalDb = () => { localWrites += 1; };

  try {
    const processedAt = new Date('2026-10-13T10:05:00.000Z');
    const [firstRun, simultaneousRun] = await Promise.all([
      DatabaseService.processDueScheduledDischarges(processedAt),
      DatabaseService.processDueScheduledDischarges(processedAt)
    ]);

    assert.deepEqual(
      [firstRun.processed, simultaneousRun.processed].sort(),
      [0, 1],
      'la cola permite que solo una revisión procese al mismo paciente'
    );
    assert.equal(localWrites, 1, 'solo se persiste la revisión que encontró un egreso vencido');

    const savedState = DatabaseService.localData.shared_state.state;
    const discharged = savedState.tickets.find(ticket => ticket.id === 'due-patient');
    assert.equal(discharged.admissionStatus, 'discharged');
    assert.equal(discharged.dischargedAt, processedAt.toISOString());
    assert.equal(discharged.dischargedBy, 'Sistema (egreso programado)');
    assert.equal(discharged.dischargeMethod, 'scheduled');
    assert.equal(discharged.dischargeNote, 'Continuar el tratamiento ambulatorio.');
    assert.equal(discharged.scheduledDischargeStatus, 'completed');
    assert.equal(discharged.scheduledDischargeCompletedAt, processedAt.toISOString());
    assert.equal(discharged.updatedAt, processedAt.toISOString());

    assert.equal(savedState.tickets.find(ticket => ticket.id === 'future-patient').admissionStatus, 'admitted');
    assert.equal(savedState.tickets.find(ticket => ticket.id === 'invalid-schedule').admissionStatus, 'admitted');
    assert.equal(savedState.tickets.find(ticket => ticket.id === 'visitor-ticket').admissionStatus, 'admitted');

    const auditEntry = savedState.auditLogs[0];
    assert.equal(auditEntry.user, 'Sistema');
    assert.equal(auditEntry.module, 'paciente');
    assert.equal(auditEntry.operation, 'Egreso programado');
    assert.match(auditEntry.action, /Ana Pérez/);
    assert.match(auditEntry.detail, /MED-001/);

    const revisionAfterDischarge = DatabaseService.localData.shared_state.revision;
    const idleRun = await DatabaseService.processDueScheduledDischarges(processedAt);
    assert.equal(idleRun.processed, 0);
    assert.equal(localWrites, 1, 'una revisión sin vencimientos no escribe el estado');
    assert.equal(DatabaseService.localData.shared_state.revision, revisionAfterDischarge);
    assert.equal(savedState.auditLogs.filter(entry => entry.operation === 'Egreso programado').length, 1);
  } finally {
    DatabaseService.pool = original.pool;
    DatabaseService.isUsingLocalDb = original.isUsingLocalDb;
    DatabaseService.storageMode = original.storageMode;
    DatabaseService.localData = original.localData;
    DatabaseService.sharedStateWriteChain = original.writeChain;
    DatabaseService._saveLocalDb = original.saveLocalDb;
  }
});
