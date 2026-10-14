import assert from 'node:assert/strict';
import test from 'node:test';
import mysql from 'mysql2/promise';
import DatabaseService from '../Servicios/DatabaseService.js';

test('no cambia a JSON si MySQL ya fue fijado como fuente oficial y falla', async () => {
  const original = {
    createConnection: mysql.createConnection,
    readMode: DatabaseService._readStorageMode,
    initLocal: DatabaseService._initLocalDb,
    pool: DatabaseService.pool,
    local: DatabaseService.isUsingLocalDb,
    storageMode: DatabaseService.storageMode,
    configuredMode: process.env.DATABASE_MODE
  };

  let initializedLocal = false;
  mysql.createConnection = async () => { throw new Error('MySQL de prueba no disponible'); };
  DatabaseService._readStorageMode = () => 'mysql';
  DatabaseService._initLocalDb = async () => { initializedLocal = true; };
  DatabaseService.pool = null;
  DatabaseService.isUsingLocalDb = false;
  DatabaseService.storageMode = null;
  process.env.DATABASE_MODE = 'auto';

  try {
    await assert.rejects(() => DatabaseService.init(), /no cambiará a JSON/);
    assert.equal(initializedLocal, false);
    assert.equal(DatabaseService.isUsingLocalDb, false);
  } finally {
    mysql.createConnection = original.createConnection;
    DatabaseService._readStorageMode = original.readMode;
    DatabaseService._initLocalDb = original.initLocal;
    DatabaseService.pool = original.pool;
    DatabaseService.isUsingLocalDb = original.local;
    DatabaseService.storageMode = original.storageMode;
    if (original.configuredMode === undefined) delete process.env.DATABASE_MODE;
    else process.env.DATABASE_MODE = original.configuredMode;
  }
});
