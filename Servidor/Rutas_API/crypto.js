/**
 * RUTAS DE API PARA CIFRADO/DESCIFRADO
 * ====================================
 *
 * Endpoints:
 * - POST /api/encrypt             - Cifrar datos
 * - POST /api/decrypt             - Descifrar datos
 * - POST /api/verify-qr           - Verificar y descifrar QR
 * - POST /api/generate-qr         - Generar QR cifrado (con validación de límites)
 * - POST /api/validate-registration - Validar límites de pacientes/visitantes
 * - GET  /api/crypto/info         - Información de versión de claves
 */

import express from 'express';
import { encryptLimiter, validateToken, requireRole } from '../Seguridad/security.js';
import AuditService from '../Servicios/AuditService.js';
import QRStateService from '../Servicios/QRStateService.js';
import QRTokenService from '../Servicios/QRTokenService.js';

const router = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/encrypt
// Cifra datos para generar un QR
// ─────────────────────────────────────────────────────────────────────────────
router.post('/encrypt', encryptLimiter, validateToken, requireRole(['admin', 'recepcion', 'empleado']), (req, res) => {
  try {
    const { data, keyVersion } = req.body;
    const cryptoService = req.app.get('cryptoService');

    if (!data) {
      return res.status(400).json({
        error: 'Datos a cifrar no proporcionados',
        field: 'data'
      });
    }

    const encrypted = cryptoService.encrypt(data, keyVersion);

    res.json({
      success: true,
      encrypted,
      size: JSON.stringify(encrypted).length,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(400).json({ error: error.message, status: 400 });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/decrypt
// Descifra datos de un QR
// ─────────────────────────────────────────────────────────────────────────────
router.post('/decrypt', encryptLimiter, validateToken, requireRole(['admin', 'recepcion', 'empleado']), (req, res) => {
  try {
    const encryptedData = req.body;
    const cryptoService = req.app.get('cryptoService');

    if (!encryptedData.encrypted || !encryptedData.iv || !encryptedData.authTag) {
      return res.status(400).json({
        error: 'Datos cifrados incompletos',
        required: ['encrypted', 'iv', 'authTag', 'keyVersion']
      });
    }

    const decrypted = cryptoService.decrypt(encryptedData);

    res.json({
      success: true,
      data: decrypted,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(400).json({ error: error.message, status: 400 });
  }
});

function validateReceptionVisit(data) {
  const payload = data?.data && typeof data.data === 'object'
    ? { ...data, ...data.data }
    : data;
  const dpi = String(payload?.dpi || payload?.visitorDPI || '').trim();

  if (
    !payload ||
    payload.type !== 'visitor' ||
    payload.id === undefined ||
    !String(payload.code || '').trim() ||
    !String(payload.visitorName || '').trim() ||
    !/^\d{13}$/.test(dpi) ||
    !String(payload.targetPatientName || '').trim() ||
    !String(payload.areaName || '').trim()
  ) {
    const error = new Error('QR inválido: faltan datos obligatorios de la visita.');
    error.code = 'INVALID_VISIT_QR';
    throw error;
  }

  return payload;
}

async function resolveQrData(cryptoService, qrString) {
  return QRTokenService.resolve(cryptoService, qrString)
    ?? cryptoService.verifyAndDecryptQR(qrString);
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/reception/scan
// Registra entrada/salida de manera centralizada y bloquea reusos posteriores.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/reception/scan', encryptLimiter, validateToken, requireRole(['recepcion', 'admin']), async (req, res) => {
  try {
    const { qrString } = req.body;
    if (!qrString) {
      return res.status(400).json({ error: 'QR string no proporcionado', field: 'qrString' });
    }

    const cryptoService = req.app.get('cryptoService');
    const data = await resolveQrData(cryptoService, qrString);
    const visit = validateReceptionVisit(data);
    const scan = await QRStateService.registerVisitScan(String(visit.id), {
      scannedBy: req.user.username,
      role: req.user.role,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    await AuditService.logEvent({
      user: req.user.username,
      role: req.user.role,
      action: `reception-${scan.action}`,
      path: req.path,
      method: req.method,
      status: 200,
      result: 'success',
      ip: req.ip,
      userAgent: req.get('user-agent'),
      details: `${scan.action === 'entry' ? 'Entrada' : 'Salida'} registrada para QR ${visit.id}`
    });

    return res.json({ success: true, data, scan });
  } catch (error) {
    const status = error?.code === 'QR_ALREADY_USED' ? 409
      : error?.message === 'QR expirado' ? 410
        : 400;

    await AuditService.logEvent({
      user: req.user?.username || 'unknown',
      role: req.user?.role || 'unknown',
      action: 'reception-scan',
      path: req.path,
      method: req.method,
      status,
      result: 'failure',
      reason: error.message,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    return res.status(status).json({ error: error.message, code: error.code, valid: false, status });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/verify-qr
// Verifica integridad y desencripta un QR sin cambiar el estado de la visita.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/verify-qr', encryptLimiter, validateToken, requireRole(['recepcion', 'admin', 'empleado']), async (req, res) => {
  try {
    const { qrString, consume = false } = req.body;
    const cryptoService = req.app.get('cryptoService');

    if (!qrString) {
      return res.status(400).json({
        error: 'QR string no proporcionado',
        field: 'qrString'
      });
    }

    // Los QR HQR3_ contienen una referencia aleatoria corta. El detalle sigue
    // cifrado en el servidor; los QR históricos HQ2_ continúan funcionando.
    const data = await resolveQrData(cryptoService, qrString);

    if (!data || !data.id) {
      throw new Error('QR inválido o incompleto');
    }

    if (consume) {
      if (await QRStateService.isConsumed(data.id)) {
        return res.status(409).json({ error: 'Este QR ya fue utilizado', valid: false, status: 409 });
      }
      await QRStateService.markConsumed(data.id, {
        user: req.user.username,
        role: req.user.role,
        ip: req.ip,
        userAgent: req.get('user-agent')
      });
    }

    await AuditService.logEvent({
      user: req.user.username,
      role: req.user.role,
      action: 'verify-qr',
      path: req.path,
      method: req.method,
      status: 200,
      result: 'success',
      ip: req.ip,
      userAgent: req.get('user-agent'),
      details: `QR ${data.id} verificado con éxito`
    });

    res.json({
      success: true,
      data,
      valid: true,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    await AuditService.logEvent({
      user: req.user?.username || 'unknown',
      role: req.user?.role || 'unknown',
      action: 'verify-qr',
      path: req.path,
      method: req.method,
      status: 400,
      result: 'failure',
      reason: error.message,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(400).json({
      error: error.message,
      valid: false,
      status: 400
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/generate-qr
// Genera QR cifrado con validación estricta de límites:
//   - máx 2 visitantes por paciente (VISITOR_LIMIT_REACHED)
//   - máx 2 pacientes por registro  (PATIENT_LIMIT_REACHED)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/generate-qr', encryptLimiter, validateToken, requireRole(['admin', 'recepcion', 'empleado']), async (req, res) => {
  try {
    const ticketData = req.body;
    const cryptoService = req.app.get('cryptoService');

    // Validación de límite de visitantes (máximo 2 por paciente)
    if (ticketData.visitorCount !== undefined) {
      const vc = Number(ticketData.visitorCount);
      if (!Number.isInteger(vc) || vc < 1 || vc > 2) {
        return res.status(400).json({
          success: false,
          code: 'VISITOR_LIMIT_REACHED',
          error: 'Cada paciente puede tener un máximo de 2 visitantes.',
          message: 'Cada paciente puede tener un máximo de 2 visitantes.'
        });
      }
    }

    // Validación de límite de pacientes nuevos (máximo 2 por operación de registro)
    // NOTA: Solo se aplica si el ticket es de tipo 'patient' (admisión de nuevo paciente)
    // NO se aplica a tickets de tipo 'visitor' (visitas a pacientes existentes)
    if (ticketData.type === 'patient' && ticketData.patientCount !== undefined) {
      const pc = Number(ticketData.patientCount);
      if (!Number.isInteger(pc) || pc < 1 || pc > 2) {
        return res.status(400).json({
          success: false,
          code: 'PATIENT_LIMIT_REACHED',
          error: 'Máximo 2 pacientes por registro.',
          message: 'Máximo 2 pacientes por registro.'
        });
      }
    }

    if (!ticketData.code) {
      return res.status(400).json({
        error: 'Código de ticket no proporcionado',
        field: 'code'
      });
    }

    if (!ticketData.id) {
      ticketData.id = `ticket-${Date.now()}`;
    }

    ticketData.generatedBy = req.user.username;
    ticketData.generatedRole = req.user.role;

    const qrData = await QRTokenService.create(cryptoService, ticketData);

    await AuditService.logEvent({
      user: req.user.username,
      role: req.user.role,
      action: 'generate-qr',
      path: req.path,
      method: req.method,
      status: 200,
      result: 'success',
      ip: req.ip,
      userAgent: req.get('user-agent'),
      details: `QR generado para ticket ${ticketData.code}`
    });

    res.json({
      success: true,
      qrData,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    await AuditService.logEvent({
      user: req.user?.username || 'unknown',
      role: req.user?.role || 'unknown',
      action: 'generate-qr',
      path: req.path,
      method: req.method,
      status: 400,
      result: 'failure',
      reason: error.message,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(400).json({ error: error.message, status: 400 });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/validate-registration
// Valida preventivamente los límites de registro (sin generar QR)
// Body: { "type": "patient"|"visitor", "count": Number }
// ─────────────────────────────────────────────────────────────────────────────
router.post('/validate-registration', validateToken, (req, res) => {
  const { type, count } = req.body;
  const n = Number(count);

  if (type === 'patient') {
    if (!Number.isInteger(n) || n < 1 || n > 2) {
      return res.status(400).json({
        success: false,
        code: 'PATIENT_LIMIT_REACHED',
        error: 'Máximo 2 pacientes por registro.',
        message: 'Máximo 2 pacientes por registro.'
      });
    }
  } else if (type === 'visitor') {
    if (!Number.isInteger(n) || n < 1 || n > 2) {
      return res.status(400).json({
        success: false,
        code: 'VISITOR_LIMIT_REACHED',
        error: 'Cada paciente puede tener un máximo de 2 visitantes.',
        message: 'Cada paciente puede tener un máximo de 2 visitantes.'
      });
    }
  } else {
    return res.status(400).json({
      success: false,
      code: 'INVALID_TYPE',
      error: 'El campo "type" debe ser "patient" o "visitor".'
    });
  }

  res.json({ success: true, valid: true, type, count: n });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/crypto/info
// Información sobre la versión de claves activa
// ─────────────────────────────────────────────────────────────────────────────
router.get('/crypto/info', (req, res) => {
  try {
    const cryptoService = req.app.get('cryptoService');
    const keyInfo = cryptoService.getKeyInfo();

    res.json({
      success: true,
      keyInfo,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(400).json({ error: error.message, status: 400 });
  }
});

export default router;
