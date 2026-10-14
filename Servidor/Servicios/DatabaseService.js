import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../Datos');
const DB_FILE = path.resolve(DATA_DIR, 'db.json');
const STORAGE_MODE_FILE = path.resolve(DATA_DIR, 'storage-mode.json');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';
const DB_NAME = process.env.DB_NAME || 'hospital_qr';
const DEFAULT_USER_SEEDS = [
  { username: 'admin', password: 'admin123', role: 'admin' },
  { username: 'recep', password: 'recep123', role: 'recepcion' }
];

class DatabaseService {
  static pool = null;
  static isUsingLocalDb = false;
  static storageMode = null;
  // Serializa escrituras del estado compartido. Así dos registros enviados
  // casi al mismo tiempo desde teléfono y computadora se combinan antes de
  // persistirse, en vez de que el último borre al primero.
  static sharedStateWriteChain = Promise.resolve();
  static localData = {
    users: [],
    qr_consumed: [],
    qr_tokens: [],
    audit_logs: [],
    shared_state: null
  };

  static async init() {
    if (this.pool || this.isUsingLocalDb) {
      return this;
    }

    const configuredMode = String(process.env.DATABASE_MODE || 'auto').toLowerCase();
    if (!['auto', 'mysql', 'json'].includes(configuredMode)) {
      throw new Error('DATABASE_MODE debe ser "auto", "mysql" o "json"');
    }
    const lockedMode = this._readStorageMode();
    if (configuredMode !== 'auto' && lockedMode && configuredMode !== lockedMode) {
      throw new Error(`La fuente oficial está bloqueada en "${lockedMode}". Migre los datos y actualice storage-mode.json mediante un procedimiento autorizado antes de cambiarla.`);
    }

    const selectedMode = configuredMode === 'auto' ? lockedMode : configuredMode;
    if (selectedMode === 'json') {
      this.isUsingLocalDb = true;
      await this._initLocalDb();
      this.storageMode = 'json';
      this._writeStorageMode('json');
      console.log(`✓ Usando almacenamiento local autorizado en ${DB_FILE}`);
      return this;
    }

    try {
      const connectionConfig = {
        host: DB_HOST,
        port: DB_PORT,
        user: DB_USER,
        password: DB_PASSWORD,
        charset: 'utf8mb4',
        connectTimeout: 2000
      };

      const connection = await mysql.createConnection(connectionConfig);
      await connection.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
      await connection.end();

      this.pool = mysql.createPool({
        ...connectionConfig,
        database: DB_NAME,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        namedPlaceholders: true
      });

      await this._initSchema();
      this.storageMode = 'mysql';
      this._writeStorageMode('mysql');
      console.log('✓ Conexión a base de datos MySQL establecida correctamente');
      return this;
    } catch (mysqlError) {
      if (mysqlError?.code === 'STORAGE_MODE_WRITE_FAILED') {
        throw mysqlError;
      }
      if (this.pool) {
        try { await this.pool.end(); } catch { /* La conexión ya falló. */ }
        this.pool = null;
      }
      if (selectedMode === 'mysql' || lockedMode === 'mysql') {
        throw new Error(`MySQL es la fuente oficial configurada y no está disponible. El sistema no cambiará a JSON para evitar datos divergentes. Detalle: ${mysqlError.message}`);
      }
      console.warn(`⚠ MySQL no disponible (${mysqlError.message}). Se establece JSON como fuente oficial local en ${DB_FILE}`);
      this.isUsingLocalDb = true;
      await this._initLocalDb();
      this.storageMode = 'json';
      this._writeStorageMode('json');
      return this;
    }
  }

  static _readStorageMode() {
    if (!fs.existsSync(STORAGE_MODE_FILE)) return null;
    try {
      const value = JSON.parse(fs.readFileSync(STORAGE_MODE_FILE, 'utf8'));
      return value?.mode === 'mysql' || value?.mode === 'json' ? value.mode : null;
    } catch (error) {
      throw new Error(`No se pudo leer la configuración de almacenamiento: ${error.message}`);
    }
  }

  static _writeStorageMode(mode) {
    const tempFile = `${STORAGE_MODE_FILE}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(tempFile, JSON.stringify({ mode, selectedAt: new Date().toISOString() }, null, 2), 'utf8');
      fs.renameSync(tempFile, STORAGE_MODE_FILE);
    } catch (error) {
      try { if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile); } catch { /* no-op */ }
      const writeError = new Error(`No se pudo fijar la fuente oficial de datos: ${error.message}`);
      writeError.code = 'STORAGE_MODE_WRITE_FAILED';
      throw writeError;
    }
  }

  static getStorageInfo() {
    return {
      mode: this.storageMode || (this.isUsingLocalDb ? 'json' : 'mysql'),
      isUsingLocalDb: this.isUsingLocalDb,
      sourceLocked: Boolean(this._readStorageMode())
    };
  }

  static async close() {
    if (this.pool) {
      const currentPool = this.pool;
      this.pool = null;
      await currentPool.end();
    }
  }

  static _createDefaultUser({ id, username, passwordHash, role, active = 1 }) {
    return {
      id,
      username,
      passwordHash,
      role,
      active,
      twoFactorEnabled: 0,
      twoFactorSecret: null,
      backupCodes: null,
      createdAt: new Date().toISOString()
    };
  }

  static async _initSchema() {
    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        username VARCHAR(150) NOT NULL UNIQUE,
        passwordHash VARCHAR(255) NOT NULL,
        role VARCHAR(50) NOT NULL DEFAULT 'empleado',
        active TINYINT(1) NOT NULL DEFAULT 1,
        twoFactorEnabled TINYINT(1) NOT NULL DEFAULT 0,
        twoFactorSecret VARCHAR(255) DEFAULT NULL,
        backupCodes JSON DEFAULT NULL,
        createdAt DATETIME NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS qr_consumed (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        qrId VARCHAR(255) NOT NULL UNIQUE,
        consumedAt DATETIME NOT NULL,
        metadata JSON DEFAULT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS qr_tokens (
        token VARCHAR(64) PRIMARY KEY,
        encryptedPayload MEDIUMTEXT NOT NULL,
        ticketId VARCHAR(255) NOT NULL,
        expiresAt DATETIME NOT NULL,
        createdAt DATETIME NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        timestamp DATETIME NOT NULL,
        user VARCHAR(150) DEFAULT 'Sistema',
        role VARCHAR(50) DEFAULT 'desconocido',
        action VARCHAR(150) DEFAULT 'desconocido',
        path VARCHAR(255) DEFAULT 'desconocido',
        method VARCHAR(10) DEFAULT 'N/A',
        status INT DEFAULT 0,
        result VARCHAR(50) DEFAULT 'unknown',
        reason TEXT DEFAULT NULL,
        ip VARCHAR(45) DEFAULT 'N/A',
        userAgent TEXT DEFAULT NULL,
        equipment VARCHAR(255) DEFAULT NULL,
        duration VARCHAR(50) DEFAULT NULL,
        details TEXT DEFAULT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // Estado operativo compartido por todos los navegadores conectados al
    // mismo servidor (pacientes, pases, visitas y bitácora). Mantenerlo en
    // una sola fila permite que la instalación local y MySQL se comporten
    // exactamente igual.
    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS shared_state (
        id TINYINT UNSIGNED PRIMARY KEY,
        payload JSON NOT NULL,
        revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
        updatedAt DATETIME NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    const [rows] = await this.pool.execute('SELECT COUNT(*) as count FROM users;');
    const count = rows[0]?.count ?? 0;
    if (count === 0) {
      const seededUsers = [
        { username: 'admin', passwordHash: bcrypt.hashSync('admin123', 10), role: 'admin' },
        { username: 'recep', passwordHash: bcrypt.hashSync('Hospital2000.', 10), role: 'recepcion' }
      ];

      await this.pool.execute(`
        INSERT INTO users (username, passwordHash, role, active, twoFactorEnabled, createdAt)
        VALUES ${seededUsers.map(() => '(?, ?, ?, 1, 0, NOW())').join(', ')}
      ;`, seededUsers.flatMap(user => [user.username, user.passwordHash, user.role]));
    }
  }

  static async _initLocalDb() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    if (fs.existsSync(DB_FILE)) {
      try {
        const raw = fs.readFileSync(DB_FILE, 'utf8');
        this.localData = JSON.parse(raw);
        if (!Array.isArray(this.localData.users)) this.localData.users = [];
        if (!Array.isArray(this.localData.qr_consumed)) this.localData.qr_consumed = [];
        if (!Array.isArray(this.localData.qr_tokens)) this.localData.qr_tokens = [];
        if (!Array.isArray(this.localData.audit_logs)) this.localData.audit_logs = [];
        if (!this.localData.shared_state || typeof this.localData.shared_state !== 'object') this.localData.shared_state = null;
      } catch (err) {
        console.error('Error leyendo db.json local:', err.message);
        this.localData = { users: [], qr_consumed: [], qr_tokens: [], audit_logs: [], shared_state: null };
      }
    }

    const seededUsers = DEFAULT_USER_SEEDS.map(({ username, password, role }, index) => {
      const existingIndex = this.localData.users.findIndex(u => u.username.toLowerCase() === username);
      if (existingIndex >= 0) return null;

      return this._createDefaultUser({
        id: this.localData.users.length + index + 1,
        username,
        passwordHash: bcrypt.hashSync(password, 10),
        role,
        active: 1
      });
    }).filter(Boolean);

    if (seededUsers.length > 0) {
      this.localData.users.push(...seededUsers);
    }

    this._saveLocalDb();
  }

  static _saveLocalDb() {
    const temporaryFile = `${DB_FILE}.${process.pid}.tmp`;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      // Escribir primero junto al archivo final evita dejar un JSON truncado
      // si Windows se apaga o el proceso falla durante una actualización.
      fs.writeFileSync(temporaryFile, JSON.stringify(this.localData, null, 2), 'utf8');
      fs.renameSync(temporaryFile, DB_FILE);
    } catch (err) {
      try {
        if (fs.existsSync(temporaryFile)) fs.unlinkSync(temporaryFile);
      } catch {
        // El error principal se informa a continuación.
      }
      console.error('Error guardando db.json local:', err.message);
    }
  }

  static async query(sql, params = []) {
    if (this.pool && !this.isUsingLocalDb) {
      return this.pool.execute(sql, params);
    }

    const normalized = sql.trim().toUpperCase();

    if (normalized.includes('FROM USERS') && normalized.includes('WHERE LOWER(USERNAME) = LOWER(?)')) {
      const targetUser = String(params[0] || '').toLowerCase();
      const user = this.localData.users.find(u => u.username.toLowerCase() === targetUser);
      return [[user ? { ...user } : undefined].filter(Boolean)];
    }

    if (normalized.includes('FROM USERS') && normalized.includes('ORDER BY CREATEDAT DESC')) {
      const users = this.localData.users
        .slice()
        .reverse()
        .map(({ passwordHash, ...safe }) => safe);
      return [users];
    }

    if (normalized.startsWith('INSERT INTO USERS')) {
      const [username, passwordHash, role] = params;
      const newId = this.localData.users.length > 0 ? Math.max(...this.localData.users.map(u => Number(u.id) || 0)) + 1 : 1;
      const newUser = {
        id: newId,
        username: String(username).toLowerCase(),
        passwordHash,
        role: role || 'empleado',
        active: 1,
        twoFactorEnabled: 0,
        twoFactorSecret: null,
        backupCodes: null,
        createdAt: new Date().toISOString()
      };
      this.localData.users.push(newUser);
      this._saveLocalDb();
      return [{ insertId: newId, affectedRows: 1 }];
    }

    if (normalized.startsWith('UPDATE USERS SET ROLE = ?, ACTIVE = ? WHERE ID = ?')) {
      const [role, active, id] = params;
      const user = this.localData.users.find(u => Number(u.id) === Number(id));
      if (user) {
        user.role = role;
        user.active = active ? 1 : 0;
        this._saveLocalDb();
      }
      return [{ affectedRows: user ? 1 : 0 }];
    }

    if (normalized.startsWith('UPDATE USERS SET TWOFACTORENABLED = ?, TWOFACTORSECRET = ?, BACKUPCODES = ? WHERE ID = ?')) {
      const [twoFactorEnabled, twoFactorSecret, backupCodes, id] = params;
      const user = this.localData.users.find(u => Number(u.id) === Number(id));
      if (user) {
        user.twoFactorEnabled = twoFactorEnabled ? 1 : 0;
        user.twoFactorSecret = twoFactorSecret;
        user.backupCodes = backupCodes;
        this._saveLocalDb();
      }
      return [{ affectedRows: user ? 1 : 0 }];
    }

    if (normalized.startsWith('DELETE FROM USERS WHERE ID = ?')) {
      const [id] = params;
      const initialLen = this.localData.users.length;
      this.localData.users = this.localData.users.filter(u => Number(u.id) !== Number(id));
      this._saveLocalDb();
      return [{ affectedRows: initialLen - this.localData.users.length }];
    }

    if (normalized.includes('FROM QR_CONSUMED') && normalized.includes('WHERE QRID = ?')) {
      const [qrId] = params;
      const found = this.localData.qr_consumed.find(q => q.qrId === qrId);
      return [found ? [{ ...found }] : []];
    }

    if (normalized.startsWith('INSERT INTO QR_CONSUMED')) {
      const [qrId, metadata] = params;
      if (this.localData.qr_consumed.some(q => q.qrId === qrId)) {
        const error = new Error('QR ya registrado como consumido');
        error.code = 'ER_DUP_ENTRY';
        throw error;
      }
      const newEntry = {
        id: this.localData.qr_consumed.length + 1,
        qrId,
        consumedAt: new Date().toISOString(),
        metadata: typeof metadata === 'string' ? JSON.parse(metadata) : metadata
      };
      this.localData.qr_consumed.push(newEntry);
      this._saveLocalDb();
      return [{ insertId: newEntry.id, affectedRows: 1 }];
    }

    if (normalized.startsWith('UPDATE QR_CONSUMED SET METADATA = ? WHERE QRID = ?')) {
      const [metadata, qrId] = params;
      const entry = this.localData.qr_consumed.find(q => q.qrId === qrId);
      if (entry) {
        entry.metadata = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
        this._saveLocalDb();
      }
      return [{ affectedRows: entry ? 1 : 0 }];
    }

    if (normalized.startsWith('INSERT INTO AUDIT_LOGS')) {
      return [{ insertId: Date.now(), affectedRows: 1 }];
    }

    return [[]];
  }

  static async first(sql, params = []) {
    const [rows] = await this.query(sql, params);
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  }

  static _normalizeSharedState(candidate) {
    const value = candidate && typeof candidate === 'object' ? candidate : {};
    const arrayValue = key => Array.isArray(value[key]) ? value[key] : [];
    const counters = value.ticketCounters && typeof value.ticketCounters === 'object' && !Array.isArray(value.ticketCounters)
      ? value.ticketCounters
      : {};

    return {
      areas: arrayValue('areas'),
      fields: arrayValue('fields'),
      tickets: arrayValue('tickets'),
      visits: arrayValue('visits'),
      ingressLog: arrayValue('ingressLog'),
      auditLogs: arrayValue('auditLogs'),
      deletions: arrayValue('deletions'),
      ticketCounters: counters
    };
  }

  static _recordTime(record) {
    if (!record || typeof record !== 'object') return 0;
    const value = record.deletedAt || record.updatedAt || record.exitTime || record.printedAt || record.timestamp || record.entryTime;
    const parsed = Date.parse(value || '');
    return Number.isFinite(parsed) ? parsed : 0;
  }

  static _mergeRecords(serverRecords, clientRecords) {
    const records = new Map();
    const keyFor = (record, index) => {
      if (record && record.id !== undefined && record.id !== null) return String(record.id);
      // Los registros nuevos siempre tienen id. Este respaldo evita perder
      // datos históricos de instalaciones anteriores que no lo tenían.
      return `legacy-${index}-${JSON.stringify(record)}`;
    };

    (Array.isArray(serverRecords) ? serverRecords : []).forEach((record, index) => {
      if (record && typeof record === 'object') records.set(keyFor(record, index), record);
    });

    (Array.isArray(clientRecords) ? clientRecords : []).forEach((record, index) => {
      if (!record || typeof record !== 'object') return;
      const key = keyFor(record, index);
      const stored = records.get(key);
      // Cuando no hay fecha se conserva la versión que ya está en el servidor;
      // para ingresos/salidas se toma la más reciente (exitTime/updatedAt).
      if (!stored || this._recordTime(record) > this._recordTime(stored)) {
        records.set(key, record);
      }
    });

    return [...records.values()];
  }

  static _mergeDeletions(serverDeletions, clientDeletions) {
    const deletions = new Map();
    const add = deletion => {
      if (!deletion?.collection || deletion.id === undefined || deletion.id === null) return;
      const key = `${deletion.collection}:${String(deletion.id)}`;
      const current = deletions.get(key);
      if (!current || this._recordTime(deletion) >= this._recordTime(current)) {
        deletions.set(key, deletion);
      }
    };
    (Array.isArray(serverDeletions) ? serverDeletions : []).forEach(add);
    (Array.isArray(clientDeletions) ? clientDeletions : []).forEach(add);
    return [...deletions.values()];
  }

  static _removeDeletedRecords(collection, records, deletions) {
    const deletedAt = new Map(
      deletions
        .filter(deletion => deletion?.collection === collection)
        .map(deletion => [String(deletion.id), this._recordTime(deletion)])
    );
    return records.filter(record => {
      const timestamp = deletedAt.get(String(record?.id));
      return timestamp === undefined || this._recordTime(record) > timestamp;
    });
  }

  static _mergeSharedState(serverState, clientState) {
    const server = this._normalizeSharedState(serverState);
    const client = this._normalizeSharedState(clientState);
    const ticketCounters = { ...server.ticketCounters };

    Object.entries(client.ticketCounters).forEach(([code, value]) => {
      const current = Number(ticketCounters[code]) || 0;
      const next = Number(value) || 0;
      ticketCounters[code] = Math.max(current, next);
    });

    const deletions = this._mergeDeletions(server.deletions, client.deletions);
    return {
      areas: this._removeDeletedRecords('areas', this._mergeRecords(server.areas, client.areas), deletions),
      fields: this._removeDeletedRecords('fields', this._mergeRecords(server.fields, client.fields), deletions),
      tickets: this._removeDeletedRecords('tickets', this._mergeRecords(server.tickets, client.tickets), deletions),
      visits: this._removeDeletedRecords('visits', this._mergeRecords(server.visits, client.visits), deletions),
      ingressLog: this._removeDeletedRecords('ingressLog', this._mergeRecords(server.ingressLog, client.ingressLog), deletions),
      auditLogs: this._removeDeletedRecords('auditLogs', this._mergeRecords(server.auditLogs, client.auditLogs), deletions),
      deletions,
      ticketCounters
    };
  }

  static async getSharedState() {
    if (this.pool && !this.isUsingLocalDb) {
      const [rows] = await this.pool.execute(
        'SELECT payload, revision, updatedAt FROM shared_state WHERE id = 1 LIMIT 1'
      );
      const record = rows[0];
      if (!record) return { state: null, revision: 0, updatedAt: null };

      let payload = record.payload;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          payload = null;
        }
      }
      return {
        state: payload ? this._normalizeSharedState(payload) : null,
        revision: Number(record.revision) || 0,
        updatedAt: record.updatedAt ? new Date(record.updatedAt).toISOString() : null
      };
    }

    const record = this.localData.shared_state;
    if (!record || typeof record !== 'object') return { state: null, revision: 0, updatedAt: null };
    return {
      state: record.state ? this._normalizeSharedState(record.state) : null,
      revision: Number(record.revision) || 0,
      updatedAt: record.updatedAt || null
    };
  }

  static async saveSharedState(clientState) {
    const operation = this.sharedStateWriteChain.then(() => this._saveSharedState(clientState));
    // Mantener viva la cola incluso si una escritura falla.
    this.sharedStateWriteChain = operation.catch(() => undefined);
    return operation;
  }

  static async _saveSharedState(clientState) {
    const current = await this.getSharedState();
    const state = this._mergeSharedState(current.state, clientState);
    return this._persistSharedState(state, current.revision);
  }

  // Guarda una versión ya calculada del estado. La usan tanto la fusión de
  // cambios de los clientes como las tareas internas que se ejecutan dentro de
  // sharedStateWriteChain.
  static async _persistSharedState(state, currentRevision = 0) {
    const normalizedState = this._normalizeSharedState(state);
    const revision = (Number(currentRevision) || 0) + 1;
    const updatedAt = new Date().toISOString();

    if (this.pool && !this.isUsingLocalDb) {
      // MySQL DATETIME no acepta el sufijo UTC (Z) de ISO 8601. Se conserva la
      // fecha ISO para la API y el archivo local, pero se entrega a MySQL en
      // el formato que su columna DATETIME requiere.
      const mysqlUpdatedAt = updatedAt.slice(0, 19).replace('T', ' ');
      await this.pool.execute(
        `INSERT INTO shared_state (id, payload, revision, updatedAt)
         VALUES (1, ?, ?, ?)
         ON DUPLICATE KEY UPDATE payload = VALUES(payload), revision = VALUES(revision), updatedAt = VALUES(updatedAt)`,
        [JSON.stringify(normalizedState), revision, mysqlUpdatedAt]
      );
    } else {
      this.localData.shared_state = { state: normalizedState, revision, updatedAt };
      this._saveLocalDb();
    }

    return { state: normalizedState, revision, updatedAt };
  }

  /**
   * Ejecuta los egresos cuya fecha programada ya llegó.
   *
   * Se encola junto con saveSharedState para que primero se apliquen los
   * cambios pendientes de recepción y luego se evalúe el estado más reciente.
   * No persiste nada si no encuentra egresos vencidos, por lo que puede
   * llamarse periódicamente sin generar revisiones o auditorías duplicadas.
   */
  static async processDueScheduledDischarges(now = new Date()) {
    const executionDate = now instanceof Date ? new Date(now.getTime()) : new Date(now);
    if (Number.isNaN(executionDate.getTime())) {
      throw new TypeError('La fecha usada para procesar egresos programados no es válida.');
    }

    const operation = this.sharedStateWriteChain.then(() =>
      this._processDueScheduledDischarges(executionDate)
    );
    // Si una ejecución falla, las siguientes revisiones deben poder continuar.
    this.sharedStateWriteChain = operation.catch(() => undefined);
    return operation;
  }

  static async _processDueScheduledDischarges(executionDate) {
    const current = await this.getSharedState();
    const state = this._normalizeSharedState(current.state);
    const executionTime = executionDate.getTime();
    const executedAt = executionDate.toISOString();
    const dischargedPatients = [];

    const tickets = state.tickets.map(ticket => {
      if (!ticket || typeof ticket !== 'object' || ticket.type !== 'patient') return ticket;
      if (ticket.admissionStatus !== 'admitted' || ticket.scheduledDischargeStatus !== 'scheduled') return ticket;

      const scheduledAt = Date.parse(ticket.scheduledDischargeAt || '');
      if (!Number.isFinite(scheduledAt) || scheduledAt > executionTime) return ticket;

      const patient = {
        ...ticket,
        admissionStatus: 'discharged',
        dischargedAt: executedAt,
        dischargedBy: 'Sistema (egreso programado)',
        dischargeMethod: 'scheduled',
        dischargeNote: ticket.scheduledDischargeNote || ticket.dischargeNote || '',
        scheduledDischargeStatus: 'completed',
        scheduledDischargeCompletedAt: executedAt,
        updatedAt: executedAt
      };
      dischargedPatients.push({
        id: patient.id,
        code: patient.code,
        patientName: patient.patientName,
        scheduledDischargeAt: patient.scheduledDischargeAt
      });
      return patient;
    });

    if (dischargedPatients.length === 0) {
      return {
        processed: 0,
        patients: [],
        state: current.state,
        revision: Number(current.revision) || 0,
        updatedAt: current.updatedAt || null
      };
    }

    const auditLogs = [
      ...dischargedPatients.map((patient, index) => ({
        id: `scheduled-discharge-${String(patient.id)}-${executionDate.getTime()}-${index}`,
        user: 'Sistema',
        timestamp: executedAt,
        action: `Egreso programado ejecutado: ${patient.patientName || patient.code || patient.id}`,
        module: 'paciente',
        operation: 'Egreso programado',
        detail: `Código ${patient.code || 'sin código'}; programado para ${patient.scheduledDischargeAt}`,
        ip: 'Servidor'
      })),
      ...state.auditLogs
    ];

    const saved = await this._persistSharedState({ ...state, tickets, auditLogs }, current.revision);
    return {
      processed: dischargedPatients.length,
      patients: dischargedPatients,
      ...saved
    };
  }

  static async saveQrToken({ token, encryptedPayload, ticketId, expiresAt }) {
    if (!token || !encryptedPayload || !ticketId || !expiresAt) {
      throw new Error('Datos incompletos para guardar el QR');
    }

    if (this.pool && !this.isUsingLocalDb) {
      await this.pool.execute(
        `INSERT INTO qr_tokens (token, encryptedPayload, ticketId, expiresAt, createdAt)
         VALUES (?, ?, ?, ?, NOW())`,
        [token, encryptedPayload, String(ticketId), new Date(expiresAt)]
      );
      return;
    }

    const record = {
      token,
      encryptedPayload,
      ticketId: String(ticketId),
      expiresAt: new Date(expiresAt).toISOString(),
      createdAt: new Date().toISOString()
    };
    this.localData.qr_tokens = this.localData.qr_tokens.filter(item => item.token !== token);
    this.localData.qr_tokens.push(record);
    this._saveLocalDb();
  }

  static async getQrToken(token) {
    if (!token) return null;

    if (this.pool && !this.isUsingLocalDb) {
      const [rows] = await this.pool.execute(
        `SELECT token, encryptedPayload, ticketId, expiresAt, createdAt
         FROM qr_tokens WHERE token = ? LIMIT 1`,
        [token]
      );
      return rows[0] || null;
    }

    const record = this.localData.qr_tokens.find(item => item.token === token);
    return record ? { ...record } : null;
  }
}

export default DatabaseService;
