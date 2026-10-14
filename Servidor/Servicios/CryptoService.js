/**
 * SERVICIO DE CRIPTOGRAFÍA SEGURA
 * ==============================
 * 
 * Maneja todo el cifrado/descifrado con validación de integridad
 * usando AES-256-GCM (más seguro que ECB o CBC)
 * 
 * Características:
 * - AES-256-GCM para máxima seguridad
 * - HMAC-SHA256 para validación de integridad
 * - IV aleatorio para cada cifrado
 * - Soporte para rotación de claves
 * - Manejo robusto de errores
 */

import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

class CryptoService {
  constructor(primaryKey, secondaryKey = null, keyVersion = 1, legacyKey = null, signingKey = null, expirationMinutes = 120, allowLegacyQr = false) {
    // Validar que las claves tengan longitud correcta
    if (!primaryKey || primaryKey.length < 32) {
      throw new Error('PRIMARY_ENCRYPTION_KEY debe tener al menos 32 caracteres');
    }

    // Normalizar claves a Buffer de 32 bytes para AES-256
    this.primaryKey = this._normalizeKey(primaryKey);
    this.secondaryKey = secondaryKey ? this._normalizeKey(secondaryKey) : this.primaryKey;
    this.signingKey = signingKey ? this._normalizeKey(signingKey) : this.primaryKey;
    this.keyVersion = keyVersion;
    this.legacyKeyRaw = legacyKey || null;
    this.signatureVersion = 1;
    this.expirationMinutes = Number(expirationMinutes) || 120;
    this.allowLegacyQr = Boolean(allowLegacyQr);

    // Almacenar claves antiguas para descifrado de datos históricos
    this.keyHistory = {
      [keyVersion]: this.primaryKey,
      [keyVersion - 1]: this.secondaryKey
    };
  }

  _resolveKeyForVersion(keyVersion) {
    const parsedKeyVersion = Number(keyVersion);
    if (!Number.isInteger(parsedKeyVersion)) {
      throw new Error('Versión de clave inválida');
    }

    if (parsedKeyVersion === this.keyVersion) return this.primaryKey;
    if (parsedKeyVersion === this.keyVersion - 1) return this.secondaryKey;
    if (this.keyHistory[parsedKeyVersion]) return this.keyHistory[parsedKeyVersion];

    throw new Error(`Versión de clave no disponible: ${keyVersion}`);
  }

  _validateExpiry(expiresAt, label = 'QR') {
    if (!expiresAt) return;
    const expiryTime = new Date(expiresAt).getTime();
    if (Number.isNaN(expiryTime)) return;
    if (Date.now() > expiryTime) {
      throw new Error(`${label} expirado`);
    }
  }

  /**
   * Normaliza una clave a un Buffer de 32 bytes
   * @private
   */
  _normalizeKey(key) {
    if (Buffer.isBuffer(key)) {
      return key.length === 32 ? key : crypto.createHash('sha256').update(key).digest();
    }
    // Si es string, convertir a Buffer de 32 bytes
    return crypto.createHash('sha256').update(String(key)).digest();
  }

  /**
   * CIFRAR DATOS CON AES-256-GCM
   * 
   * @param {Object} data - Datos a cifrar (se convierte a JSON)
   * @param {Number} keyVersion - Versión de clave a usar (por defecto: actual)
   * @returns {Object} {
   *   encrypted: "base64_encoded_ciphertext",
   *   iv: "base64_encoded_iv",
   *   authTag: "base64_encoded_auth_tag",
   *   keyVersion: 1,
   *   timestamp: "ISO_timestamp"
   * }
   */
  encrypt(data, keyVersion = this.keyVersion) {
    try {
      // Generar IV aleatorio (16 bytes = 128 bits)
      const iv = crypto.randomBytes(16);

      // Convertir datos a JSON
      const plaintext = JSON.stringify(data);

      // Obtener clave correcta
      const key = keyVersion === this.keyVersion
        ? this.primaryKey
        : this.secondaryKey;

      // Crear cipher con AES-256-GCM
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

      // Cifrar datos
      let encrypted = cipher.update(plaintext, 'utf8', 'hex');
      encrypted += cipher.final('hex');

      // Obtener auth tag (verificación de integridad)
      const authTag = cipher.getAuthTag();

      // Retornar objeto con todos los datos necesarios para descifrar
      return {
        encrypted: Buffer.from(encrypted, 'hex').toString('base64'),
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64'),
        keyVersion,
        timestamp: new Date().toISOString(),
        dataHash: this._generateHash(plaintext)
      };
    } catch (error) {
      throw new Error(`Error al cifrar datos: ${error.message}`);
    }
  }

  /**
   * DESCIFRAR DATOS CON AES-256-GCM
   * 
   * @param {Object} encryptedData - Objeto con datos cifrados
   * @param {String} encryptedData.encrypted - Texto cifrado en Base64
   * @param {String} encryptedData.iv - IV en Base64
   * @param {String} encryptedData.authTag - Auth tag en Base64
   * @param {Number} encryptedData.keyVersion - Versión de clave usada
   * @returns {Object} Datos originales descifrados
   */
  decrypt(encryptedData) {
    try {
      if (!encryptedData || typeof encryptedData !== 'object') {
        throw new Error('Datos cifrados inválidos');
      }

      const { encrypted, iv: ivB64, authTag: authTagB64, keyVersion } = encryptedData;

      if (!encrypted || !ivB64 || !authTagB64) {
        throw new Error('Datos cifrados incompletos');
      }

      // Convertir de Base64
      if (![encrypted, ivB64, authTagB64].every(value => typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value))) {
        throw new Error('Codificación cifrada inválida');
      }
      const encryptedBuffer = Buffer.from(encrypted, 'base64');
      const iv = Buffer.from(ivB64, 'base64');
      const authTag = Buffer.from(authTagB64, 'base64');
      if (!encryptedBuffer.length || iv.length !== 16 || authTag.length !== 16) {
        throw new Error('Parámetros criptográficos inválidos');
      }

      // Obtener clave correcta según versión
      const key = this._resolveKeyForVersion(keyVersion);

      // Crear decipher
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);

      // Establecer auth tag
      decipher.setAuthTag(authTag);

      // Descifrar
      let decrypted = decipher.update(encryptedBuffer.toString('hex'), 'hex', 'utf8');
      decrypted += decipher.final('utf8');

      // Parsear JSON
      const plaintext = JSON.parse(decrypted);

      // Validar hash si está disponible
      if (encryptedData.dataHash) {
        const currentHash = this._generateHash(decrypted);
        if (currentHash !== encryptedData.dataHash) {
          throw new Error('Validación de integridad fallida - datos modificados');
        }
      }

      return plaintext;
    } catch (error) {
      throw new Error(`Error al descifrar datos: ${error.message}`);
    }
  }

  /**
   * COMPRIMIR PAYLOAD DE TICKET
   * Reduces property names and timestamps to minimize byte size
   * @private
   */
  _compressTicketData(ticketData, now, expiresAt) {
    const id = ticketData.id || uuidv4();
    const code = ticketData.code || '';
    const type = ticketData.type || 'ticket';

    const compact = {
      i: id,
      c: code,
      t: type === 'visitor' ? 'v' : (type === 'patient' ? 'p' : type),
      ca: Math.floor(now.getTime() / 1000),
      e: Math.floor(expiresAt.getTime() / 1000)
    };

    const details = {};
    const src = (ticketData.data && typeof ticketData.data === 'object') ? { ...ticketData, ...ticketData.data } : ticketData;

    if (src.targetPatientName) details.tp = src.targetPatientName;
    if (src.areaName) details.an = src.areaName;
    if (src.visitorName) details.vn = src.visitorName;
    else if (src.patientName && (type === 'visitor' || src.type === 'visitor')) details.vn = src.patientName;
    if (src.dpi || src.visitorDPI) details.dpi = src.dpi || src.visitorDPI;
    if (src.visitReason) details.vr = src.visitReason;
    if (src.visitorCount !== undefined) details.vc = src.visitorCount;
    if (src.generatedBy) details.gb = src.generatedBy;

    if (Object.keys(details).length > 0) {
      compact.d = details;
    }
    return compact;
  }

  /**
   * EXPANDIR PAYLOAD COMPACTO
   * Reconstructs full standard ticket object for backwards compatibility
   * @private
   */
  _expandTicketData(compact) {
    const id = compact.i !== undefined ? compact.i : compact.id;
    const code = compact.c !== undefined ? compact.c : compact.code;
    let type = compact.t !== undefined ? compact.t : (compact.type || 'ticket');
    if (type === 'v') type = 'visitor';
    if (type === 'p') type = 'patient';

    const createdAt = compact.ca ? new Date(compact.ca * 1000).toISOString() : (compact.createdAt || new Date().toISOString());
    const expiresAt = compact.e ? new Date(compact.e * 1000).toISOString() : (compact.expiresAt || null);

    const details = compact.d || compact.data || {};
    const fullData = {
      id,
      code,
      type,
      targetPatientName: details.tp || details.targetPatientName || null,
      areaName: details.an || details.areaName || null,
      visitorName: details.vn || details.visitorName || null,
      dpi: details.dpi || details.visitorDPI || null,
      visitorDPI: details.dpi || details.visitorDPI || null,
      visitReason: details.vr || details.visitReason || null,
      visitorCount: details.vc !== undefined ? details.vc : (details.visitorCount !== undefined ? details.visitorCount : 1),
      generatedBy: details.gb || details.generatedBy || null
    };

    return {
      id,
      code,
      type,
      createdAt,
      expiresAt,
      data: fullData
    };
  }

  /**
   * GENERAR QR CIFRADO (Formato Optimizado HQ2_)
   * Crea una cadena ultracompacta Base64URL protegida con AES-256-GCM
   * 
   * @param {Object} ticketData - Datos del ticket
   * @returns {Object} Datos listos para generar QR
   */
  generateEncryptedQRData(ticketData) {
    try {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + this.expirationMinutes * 60 * 1000);

      const compactPayload = this._compressTicketData(ticketData, now, expiresAt);
      const plaintext = Buffer.from(JSON.stringify(compactPayload), 'utf8');

      // AES-256-GCM con IV de 12 bytes (96 bits - estándar NIST SP 800-38D)
      const iv = crypto.randomBytes(12);
      const key = this.primaryKey;
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();

      // Formato empaquetado binario v2:
      // [1B formatVer (2)][1B keyVersion][12B IV][16B AuthTag][N B ciphertext]
      const header = Buffer.from([2, Number(this.keyVersion) & 0xFF]);
      const packed = Buffer.concat([header, iv, authTag, ciphertext]);
      const qrString = 'HQ2_' + packed.toString('base64url');

      return {
        qrString,
        version: 2,
        keyVersion: this.keyVersion,
        size: qrString.length,
        expiresAt: expiresAt.toISOString()
      };
    } catch (error) {
      throw new Error(`Error generando QR cifrado: ${error.message}`);
    }
  }

  /**
   * VERIFICAR Y DESCIFRAR QR
   * Soporta tanto el nuevo formato optimizado HQ2_ como formatos JSON anteriores
   * 
   * @param {String} qrString - String del QR
   * @returns {Object} Datos descifrados si es válido
   */
  verifyAndDecryptQR(qrString) {
    try {
      if (typeof qrString !== 'string' || !qrString.trim()) {
        throw new Error('QR string inválido o vacío');
      }

      // NUEVO FORMATO OPTIMIZADO V2 (HQ2_...)
      if (qrString.startsWith('HQ2_')) {
        const rawB64 = qrString.slice(4);
        let packed;
        try {
          packed = Buffer.from(rawB64, 'base64url');
        } catch (e) {
          throw new Error('Codificación de QR inválida');
        }

        if (packed.length < 30) { // 1 (ver) + 1 (keyVer) + 12 (iv) + 16 (tag) = 30 bytes mín
          throw new Error('QR optimizado incompleto o corrupto');
        }

        const formatVer = packed[0];
        if (formatVer !== 2) {
          throw new Error('Versión de formato QR no soportada');
        }

        const keyVersion = packed[1];
        const iv = packed.subarray(2, 14);
        const authTag = packed.subarray(14, 30);
        const ciphertext = packed.subarray(30);

        const key = this._resolveKeyForVersion(keyVersion);

        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(authTag);
        let decryptedBuffer;
        try {
          decryptedBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch (authErr) {
          throw new Error('Firma digital inválida o QR alterado');
        }

        let compact;
        try {
          compact = JSON.parse(decryptedBuffer.toString('utf8'));
        } catch (e) {
          throw new Error('Firma digital inválida o QR alterado');
        }

        const result = this._expandTicketData(compact);

        this._validateExpiry(result.expiresAt, 'QR');

        return result;
      }

      // FORMATO ANTERIOR DE RESPALDO (JSON v1)
      let parsed = null;
      try {
        parsed = JSON.parse(qrString);
      } catch (error) {
        parsed = null;
      }

      if (parsed && typeof parsed === 'object') {
        if (parsed.encrypted && parsed.signature && parsed.signatureVersion) {
          const encryptedString = JSON.stringify(parsed.encrypted);
          if (!this._verifySignature(encryptedString, parsed.signature, parsed.signatureVersion)) {
            throw new Error('Firma digital inválida o QR alterado');
          }

          const plaintext = this.decrypt(parsed.encrypted);

          this._validateExpiry(plaintext.expiresAt, 'QR');

          return plaintext;
        }

        if (parsed.encrypted && parsed.iv && parsed.authTag) {
          const plaintext = this.decrypt(parsed);
          this._validateExpiry(plaintext.expiresAt, 'QR');
          return plaintext;
        }

        if (this.allowLegacyQr && (parsed.id || parsed.code)) {
          return parsed;
        }
      }

      if (this.allowLegacyQr && this.legacyKeyRaw) {
        try {
          const legacyPlaintext = this._decryptLegacyCryptoJS(qrString, this.legacyKeyRaw);
          return legacyPlaintext;
        } catch (legacyErr) {
          // Continuar al error general
        }
      }

      throw new Error('Estructura de QR inválida o formato no soportado');
    } catch (error) {
      throw new Error(`Error verificando QR: ${error.message}`);
    }
  }

  /**
   * GENERAR HASH DE DATOS
   * Usado para validar integridad
   * @private
   */
  _generateHash(data) {
    return crypto
      .createHash('sha256')
      .update(String(data))
      .digest('hex');
  }

  _signPayload(payload) {
    const payloadString = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return crypto
      .createHmac('sha256', this.signingKey)
      .update(payloadString)
      .digest('base64');
  }

  _verifySignature(payload, signature, version) {
    if (!payload || !signature || version !== this.signatureVersion) {
      return false;
    }
    const expected = Buffer.from(this._signPayload(payload), 'base64');
    const provided = Buffer.from(signature, 'base64');
    return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
  }

  /**
   * ROTAR CLAVES
   * Marca la clave secundaria como nueva principal
   */
  rotateKeys(newKey) {
    if (!newKey || newKey.length < 32) {
      throw new Error('Nueva clave debe tener al menos 32 caracteres');
    }

    // Guardar clave anterior en historial
    const oldVersion = this.keyVersion;
    this.keyHistory[oldVersion] = this.primaryKey;

    // Cambiar claves
    this.secondaryKey = this.primaryKey;
    this.primaryKey = this._normalizeKey(newKey);
    this.keyVersion++;

    return {
      success: true,
      previousVersion: oldVersion,
      newVersion: this.keyVersion,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * DERRYP KDF compatible con OpenSSL/CryptoJS
   * @private
   */
  _evpKDF(password, salt, keyLen = 32, ivLen = 16) {
    const data = [];
    let prev = Buffer.alloc(0);

    while (Buffer.concat(data).length < keyLen + ivLen) {
      const hash = crypto.createHash('md5');
      hash.update(prev);
      hash.update(Buffer.from(password, 'utf8'));
      hash.update(salt);
      prev = hash.digest();
      data.push(prev);
    }

    const derived = Buffer.concat(data);
    return {
      key: derived.slice(0, keyLen),
      iv: derived.slice(keyLen, keyLen + ivLen)
    };
  }

  /**
   * DESENCRIPTAR FORMATO LEGADO DE CryptoJS/OpenSSL
   * @private
   */
  _decryptLegacyCryptoJS(cipherText, legacyKey) {
    if (!legacyKey) {
      throw new Error('Clave legacy no configurada');
    }

    const cipherBuffer = Buffer.from(cipherText, 'base64');
    const magic = cipherBuffer.slice(0, 8).toString('ascii');
    if (magic !== 'Salted__') {
      throw new Error('Formato de QR legacy no reconocido');
    }

    const salt = cipherBuffer.slice(8, 16);
    const encryptedBytes = cipherBuffer.slice(16);
    const { key, iv } = this._evpKDF(legacyKey, salt, 32, 16);

    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(encryptedBytes), decipher.final()]);

    return JSON.parse(decrypted.toString('utf8'));
  }

  /**
   * INFORMACIÓN DE VERSIÓN DE CLAVES
   */
  getKeyInfo() {
    return {
      currentVersion: this.keyVersion,
      supportedVersions: Object.keys(this.keyHistory),
      timestamp: new Date().toISOString()
    };
  }
}

export default CryptoService;
