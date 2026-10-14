/**
 * RUTAS DE 2FA (Autenticación de Dos Factores)
 * ============================================
 * 
 * Endpoints:
 * - POST /api/2fa/setup - Generar secreto 2FA
 * - POST /api/2fa/verify - Verificar código TOTP
 * - POST /api/2fa/verify-backup - Verificar código de respaldo
 */

import express from 'express';
import TwoFactorService from '../Servicios/TwoFactorService.js';
import UserService from '../Servicios/UserService.js';
import { authLimiter, validateToken } from '../Seguridad/security.js';

const router = express.Router();

function parseBackupCodes(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * POST /api/2fa/setup
 * Genera secreto 2FA para un usuario
 * 
 * Body:
 * {
 *   "username": "user@hospital.com"
 * }
 * 
 * Response:
 * {
 *   "secret": "base32_secret",
 *   "qrCode": "data:image/png;base64,...",
 *   "backupCodes": ["CODE1", "CODE2", ...]
 * }
 */
router.post('/setup', validateToken, async (req, res) => {
  try {
    const secret = await TwoFactorService.generateSecret(req.user.username);
    await UserService.setTwoFactor(req.user.id, false, secret.secret, secret.backupCodes);

    res.json({
      success: true,
      secret,
      timestamp: new Date().toISOString(),
      instructions: {
        step1: 'Escanea el código QR con Google Authenticator o similar',
        step2: 'Guarda los códigos de respaldo en un lugar seguro',
        step3: 'Verifica el 2FA en la siguiente pantalla'
      }
    });
  } catch (error) {
    res.status(500).json({
      error: error.message,
      status: 500
    });
  }
});

/**
 * POST /api/2fa/verify
 * Verifica un código TOTP
 * 
 * Body:
 * {
 *   "secret": "base32_secret",
 *   "token": "123456"
 * }
 * 
 * Response:
 * {
 *   "valid": true,
 *   "message": "Código válido"
 * }
 */
router.post('/verify', authLimiter, validateToken, async (req, res) => {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({
        error: 'Token no proporcionado',
        required: ['token']
      });
    }

    const user = await UserService.findByUsername(req.user.username);
    const isValid = user?.twoFactorSecret && TwoFactorService.verifyToken(user.twoFactorSecret, token);

    if (!isValid) {
      return res.status(401).json({
        valid: false,
        message: 'Código TOTP inválido o expirado',
        timestamp: new Date().toISOString()
      });
    }

    await UserService.setTwoFactor(user.id, true, user.twoFactorSecret, parseBackupCodes(user.backupCodes));

    res.json({
      valid: true,
      message: 'Código TOTP válido',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(400).json({
      error: error.message,
      status: 400
    });
  }
});

/**
 * POST /api/2fa/verify-backup
 * Verifica un código de respaldo
 * 
 * Body:
 * {
 *   "code": "BACKUP_CODE",
 *   "backupCodes": [...]
 * }
 */
router.post('/verify-backup', authLimiter, validateToken, async (req, res) => {
  try {
    const { code } = req.body;

    if (!code) {
      return res.status(400).json({
        error: 'Code no proporcionado',
        required: ['code']
      });
    }

    const user = await UserService.findByUsername(req.user.username);
    const backupCodes = parseBackupCodes(user?.backupCodes);
    const result = TwoFactorService.validateBackupCode(code, backupCodes);
    if (result.valid) {
      await UserService.setTwoFactor(user.id, Boolean(user.twoFactorEnabled), user.twoFactorSecret, result.backupCodes);
    }

    res.json({
      valid: result.valid,
      message: result.message,
      backupCodes: result.backupCodes,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(400).json({
      error: error.message,
      status: 400
    });
  }
});

export default router;
