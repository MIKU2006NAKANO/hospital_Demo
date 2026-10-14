/**
 * SERVICIO DE 2FA (Autenticación de Dos Factores)
 * ===============================================
 * 
 * Implementa TOTP (Time-based One-Time Password)
 * Compatible con Google Authenticator, Microsoft Authenticator, Authy, etc.
 * 
 * Características:
 * - Generación de claves secretas
 * - Validación de códigos TOTP
 * - QR para facilitar configuración
 * - Backup codes
 */

import speakeasy from 'speakeasy';
import QRCode from 'qrcode';

class TwoFactorService {
  /**
   * GENERAR SECRETO 2FA PARA UN USUARIO
   * 
   * @param {String} username - Nombre de usuario
   * @param {String} appName - Nombre de la aplicación
   * @returns {Object} {
   *   secret: "base32_secret",
   *   qrCode: "url_data_image",
   *   backupCodes: ["code1", "code2", ...]
   * }
   */
  static async generateSecret(username, appName = 'Hospital Regional') {
    try {
      // Generar secreto
      const secret = speakeasy.generateSecret({
        name: `${appName} (${username})`,
        issuer: appName,
        length: 32 // 256 bits
      });

      // Generar códigos de respaldo
      const backupCodes = this._generateBackupCodes(10);

      // Generar QR
      const qrCode = await QRCode.toDataURL(secret.otpauth_url);

      return {
        secret: secret.base32,
        otpauthUrl: secret.otpauth_url,
        qrCode,
        backupCodes: backupCodes.map(code => ({ code, used: false })),
        createdAt: new Date().toISOString()
      };
    } catch (error) {
      throw new Error(`Error generando secreto 2FA: ${error.message}`);
    }
  }

  /**
   * VALIDAR CÓDIGO TOTP
   * 
   * @param {String} secret - Secreto Base32 del usuario
   * @param {String} token - Código TOTP de 6 dígitos
   * @param {Number} window - Ventana de tiempo (códigos válidos ±window períodos)
   * @returns {Boolean} true si el código es válido
   */
  static verifyToken(secret, token, window = 1) {
    try {
      if (!secret || !token) {
        return false;
      }

      // Verificar token con ventana de tiempo
      const isValid = speakeasy.totp.verify({
        secret: secret,
        encoding: 'base32',
        token: token,
        window: window
      });

      return isValid;
    } catch (error) {
      console.error('Error validando token TOTP:', error.message);
      return false;
    }
  }

  /**
   * VALIDAR CÓDIGO DE RESPALDO
   * 
   * @param {String} code - Código de respaldo a validar
   * @param {Array} backupCodes - Array de códigos de respaldo
   * @returns {Object} { valid: boolean, backupCodes: updated_array }
   */
  static validateBackupCode(code, backupCodes) {
    try {
      const found = backupCodes.find(bc => bc.code === code && !bc.used);

      if (!found) {
        return {
          valid: false,
          backupCodes,
          message: 'Código de respaldo no válido o ya usado'
        };
      }

      // Marcar código como usado
      const updatedCodes = backupCodes.map(bc =>
        bc.code === code ? { ...bc, used: true } : bc
      );

      return {
        valid: true,
        backupCodes: updatedCodes,
        message: 'Código de respaldo válido'
      };
    } catch (error) {
      return {
        valid: false,
        backupCodes,
        message: error.message
      };
    }
  }

  /**
   * GENERAR CÓDIGOS DE RESPALDO
   * @private
   */
  static _generateBackupCodes(count = 10) {
    const codes = [];
    for (let i = 0; i < count; i++) {
      // Generar código de 8 caracteres alfanuméricos
      const code = Math.random().toString(36).substring(2, 10).toUpperCase();
      codes.push(code);
    }
    return codes;
  }

  /**
   * OBTENER CÓDIGO TOTP ACTUAL (para testing)
   * @private
   */
  static getCurrentToken(secret) {
    try {
      return speakeasy.totp({
        secret: secret,
        encoding: 'base32'
      });
    } catch (error) {
      throw new Error(`Error generando token actual: ${error.message}`);
    }
  }
}

export default TwoFactorService;
