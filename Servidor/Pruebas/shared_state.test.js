import assert from 'node:assert/strict';
import test from 'node:test';
import DatabaseService from '../Servicios/DatabaseService.js';

test('el estado compartido combina equipos y conserva anulaciones ante una caché atrasada', async () => {
  const original = {
    pool: DatabaseService.pool,
    isUsingLocalDb: DatabaseService.isUsingLocalDb,
    localData: DatabaseService.localData,
    writeChain: DatabaseService.sharedStateWriteChain,
    saveLocalDb: DatabaseService._saveLocalDb
  };

  DatabaseService.pool = null;
  DatabaseService.isUsingLocalDb = true;
  DatabaseService.localData = { users: [], qr_consumed: [], qr_tokens: [], audit_logs: [], shared_state: null };
  DatabaseService.sharedStateWriteChain = Promise.resolve();
  DatabaseService._saveLocalDb = () => {};

  try {
    await DatabaseService.saveSharedState({
      areas: [{ id: 1, name: 'Medicina' }],
      fields: [],
      tickets: [{ id: 100, patientName: 'Registro de PC', timestamp: '2026-10-12T10:00:00.000Z' }],
      visits: [], ingressLog: [], auditLogs: [], deletions: [], ticketCounters: { MED: 1 }
    });

    const fromPhone = await DatabaseService.saveSharedState({
      areas: [{ id: 1, name: 'Medicina' }],
      fields: [],
      tickets: [{ id: 200, patientName: 'Registro de teléfono', timestamp: '2026-10-12T10:01:00.000Z' }],
      visits: [], ingressLog: [], auditLogs: [], deletions: [], ticketCounters: { MED: 2 }
    });

    assert.equal(fromPhone.state.tickets.length, 2);
    assert.equal(fromPhone.state.ticketCounters.MED, 2);

    const afterDelete = await DatabaseService.saveSharedState({
      areas: [{ id: 1, name: 'Medicina' }], fields: [], tickets: [], visits: [], ingressLog: [], auditLogs: [],
      deletions: [{ collection: 'tickets', id: 100, deletedAt: '2026-10-12T11:00:00.000Z' }], ticketCounters: {}
    });
    assert.deepEqual(afterDelete.state.tickets.map(ticket => ticket.id), [200]);

    const staleClient = await DatabaseService.saveSharedState({
      areas: [{ id: 1, name: 'Medicina' }], fields: [],
      tickets: [{ id: 100, patientName: 'Registro de PC', timestamp: '2026-10-12T10:00:00.000Z' }],
      visits: [], ingressLog: [], auditLogs: [], deletions: [], ticketCounters: { MED: 1 }
    });
    assert.deepEqual(staleClient.state.tickets.map(ticket => ticket.id), [200]);
  } finally {
    DatabaseService.pool = original.pool;
    DatabaseService.isUsingLocalDb = original.isUsingLocalDb;
    DatabaseService.localData = original.localData;
    DatabaseService.sharedStateWriteChain = original.writeChain;
    DatabaseService._saveLocalDb = original.saveLocalDb;
  }
});
