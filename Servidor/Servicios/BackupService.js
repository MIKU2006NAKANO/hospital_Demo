import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../Datos');
const DB_FILE = path.resolve(DATA_DIR, 'db.json');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const BACKUP_INTERVAL_MS = Math.max(60 * 60 * 1000, Number(process.env.LOCAL_BACKUP_INTERVAL_HOURS || 6) * 60 * 60 * 1000);
const MAX_BACKUPS = Math.max(1, Number(process.env.LOCAL_BACKUP_RETENTION || 30));

class BackupService {
  static lastBackupAt = 0;

  static async createIfDue(isUsingLocalDb) {
    if (!isUsingLocalDb || !fs.existsSync(DB_FILE)) {
      return { created: false, reason: 'not-local-db' };
    }

    const now = Date.now();
    if (now - this.lastBackupAt < BACKUP_INTERVAL_MS) {
      return { created: false, reason: 'interval' };
    }

    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const latest = this._listBackups()[0];
    if (latest && now - latest.mtimeMs < BACKUP_INTERVAL_MS) {
      this.lastBackupAt = latest.mtimeMs;
      return { created: false, reason: 'recent-backup' };
    }

    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const target = path.join(BACKUP_DIR, `hospital-db-${stamp}.json`);
    fs.copyFileSync(DB_FILE, target, fs.constants.COPYFILE_EXCL);
    this.lastBackupAt = now;
    this._pruneBackups();
    return { created: true, path: target };
  }

  static _listBackups() {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^hospital-db-.*\.json$/i.test(entry.name))
      .map(entry => {
        const filePath = path.join(BACKUP_DIR, entry.name);
        return { path: filePath, mtimeMs: fs.statSync(filePath).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  static _pruneBackups() {
    // Solo se eliminan las copias antiguas creadas por este servicio, nunca la
    // base activa ni archivos ajenos. La retención evita llenar el disco.
    this._listBackups().slice(MAX_BACKUPS).forEach(backup => {
      try {
        fs.unlinkSync(backup.path);
      } catch (error) {
        console.warn(`No se pudo depurar el respaldo ${backup.path}: ${error.message}`);
      }
    });
  }
}

export default BackupService;
