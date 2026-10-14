import DatabaseService from './DatabaseService.js';

class QRStateService {
  static async isConsumed(qrId) {
    if (!qrId) return false;
    const sql = 'SELECT qrId FROM qr_consumed WHERE qrId = ? LIMIT 1;';
    const [rows] = await DatabaseService.query(sql, [qrId]);
    return rows.length > 0;
  }

  static async markConsumed(qrId, metadata = {}) {
    if (!qrId) {
      throw new Error('qrId requerido para marcar QR como consumido');
    }

    const sql = 'INSERT INTO qr_consumed (qrId, consumedAt, metadata) VALUES (?, NOW(), ?);';
    await DatabaseService.query(sql, [qrId, JSON.stringify(metadata)]);
    return {
      qrId,
      consumedAt: new Date().toISOString(),
      metadata
    };
  }

  static async getConsumedRecord(qrId) {
    const sql = 'SELECT qrId, consumedAt, metadata FROM qr_consumed WHERE qrId = ? LIMIT 1;';
    const [rows] = await DatabaseService.query(sql, [qrId]);
    return rows.length > 0 ? rows[0] : null;
  }

  static _readMetadata(record) {
    if (!record?.metadata) return {};
    if (typeof record.metadata === 'object') return record.metadata;
    try {
      return JSON.parse(record.metadata);
    } catch {
      return {};
    }
  }

  static async updateMetadata(qrId, metadata) {
    const sql = 'UPDATE qr_consumed SET metadata = ? WHERE qrId = ?;';
    const [result] = await DatabaseService.query(sql, [JSON.stringify(metadata), qrId]);
    if (!result?.affectedRows) {
      throw new Error('No se pudo actualizar el estado de la visita');
    }
  }

  /**
   * Registra una visita de forma centralizada. El primer escaneo marca entrada,
   * el segundo marca salida y cualquier intento posterior queda bloqueado, aun
   * si se realiza desde otro teléfono o navegador.
   */
  static async registerVisitScan(qrId, metadata = {}) {
    if (!qrId) throw new Error('Identificador QR requerido');

    const now = new Date().toISOString();
    const existing = await this.getConsumedRecord(qrId);

    if (!existing) {
      const entry = {
        ...metadata,
        visitStatus: 'inside',
        entryAt: now,
        exitAt: null
      };

      try {
        await this.markConsumed(qrId, entry);
        return { action: 'entry', entryAt: now, exitAt: null };
      } catch (error) {
        // Si dos dispositivos leen el mismo QR al mismo tiempo, uno registra
        // la entrada y el otro vuelve a consultar el estado ya persistido.
        if (error?.code === 'ER_DUP_ENTRY') {
          return this.registerVisitScan(qrId, metadata);
        }
        throw error;
      }
    }

    const previous = this._readMetadata(existing);
    if (previous.visitStatus === 'inside') {
      const exitAt = now;
      const updated = {
        ...previous,
        exitAt,
        exitBy: metadata.scannedBy || previous.scannedBy || 'recepcion',
        exitIp: metadata.ip || previous.ip || null,
        visitStatus: 'completed'
      };
      await this.updateMetadata(qrId, updated);
      return {
        action: 'exit',
        entryAt: previous.entryAt || existing.consumedAt,
        exitAt
      };
    }

    const error = new Error('Esta visita ya fue finalizada y este QR no puede volver a utilizarse.');
    error.code = 'QR_ALREADY_USED';
    throw error;
  }
}

export default QRStateService;
