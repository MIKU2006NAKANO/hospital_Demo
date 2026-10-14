import { promises as fs } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const LOG_DIR = resolve(__dirname, '../Registros');
const LOG_FILE = resolve(LOG_DIR, 'audit.jsonl');

async function ensureLogDirectory() {
  try {
    await fs.mkdir(LOG_DIR, { recursive: true });
  } catch (error) {
    // No interrumpir por problemas al crear directorio
  }
}

class AuditService {
  static async logEvent(event) {
    await ensureLogDirectory();

    const record = {
      timestamp: new Date().toISOString(),
      user: event.user || 'Sistema',
      role: event.role || 'desconocido',
      action: event.action || 'desconocido',
      path: event.path || 'desconocido',
      method: event.method || 'N/A',
      status: event.status || 0,
      result: event.result || 'unknown',
      reason: event.reason || '',
      ip: event.ip || 'N/A',
      userAgent: event.userAgent || 'N/A',
      equipment: event.equipment || 'N/A',
      duration: event.duration || null,
      details: event.details || ''
    };

    try {
      await fs.appendFile(LOG_FILE, JSON.stringify(record) + '\n', 'utf8');
    } catch (error) {
      console.error('Error guardando registro de auditoría:', error.message);
    }
  }
}

export default AuditService;
