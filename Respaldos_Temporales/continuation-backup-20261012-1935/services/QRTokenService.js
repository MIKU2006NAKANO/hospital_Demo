import crypto from 'crypto';
import DatabaseService from './DatabaseService.js';

const TOKEN_PREFIX = 'HQR3_';

/**
 * Mantiene el contenido sensible cifrado en el servidor y entrega al QR solo
 * una referencia aleatoria. El resultado mide 21 caracteres, en vez de
 * cientos, por lo que las cámaras de los teléfonos lo detectan con facilidad.
 */
class QRTokenService {
  static async create(cryptoService, ticketData) {
    const encrypted = cryptoService.generateEncryptedQRData(ticketData);
    const token = crypto.randomBytes(12).toString('base64url');

    await DatabaseService.saveQrToken({
      token,
      encryptedPayload: encrypted.qrString,
      ticketId: String(ticketData.id),
      expiresAt: encrypted.expiresAt
    });

    return {
      qrString: `${TOKEN_PREFIX}${token}`,
      version: 3,
      keyVersion: encrypted.keyVersion,
      size: TOKEN_PREFIX.length + token.length,
      expiresAt: encrypted.expiresAt
    };
  }

  static async resolve(cryptoService, qrString) {
    if (typeof qrString !== 'string' || !qrString.startsWith(TOKEN_PREFIX)) {
      return null;
    }

    const token = qrString.slice(TOKEN_PREFIX.length);
    if (!/^[A-Za-z0-9_-]{16}$/.test(token)) {
      throw new Error('Referencia QR inválida');
    }

    const record = await DatabaseService.getQrToken(token);
    if (!record) {
      throw new Error('QR no encontrado o no pertenece a este sistema');
    }

    if (record.expiresAt && Date.now() > new Date(record.expiresAt).getTime()) {
      throw new Error('QR expirado');
    }

    return cryptoService.verifyAndDecryptQR(record.encryptedPayload);
  }
}

export default QRTokenService;
