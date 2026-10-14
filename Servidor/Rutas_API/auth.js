import express from 'express';
import AuthService from '../Servicios/AuthService.js';
import UserService from '../Servicios/UserService.js';
import AuditService from '../Servicios/AuditService.js';
import { authLimiter, validateToken, requireRole } from '../Seguridad/security.js';
import TwoFactorService from '../Servicios/TwoFactorService.js';

const router = express.Router();

const TWO_FACTOR_MODE = process.env.TWO_FACTOR_MODE || 'admin';

function shouldRequireTwoFactor(user) {
  if (!user) return false;
  // Solo exigir 2FA si el usuario lo tiene explícitamente activado y con secreto generado
  if (Boolean(user.twoFactorEnabled) && user.twoFactorSecret) {
    return true;
  }
  return false;
}

router.post('/login', authLimiter, async (req, res) => {
  try {
    const { username, password, totp, backupCode } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        error: 'Usuario y contraseña son obligatorios',
        required: ['username', 'password']
      });
    }

    const user = await AuthService.authenticate(username, password);

    if (!user) {
      await AuditService.logEvent({
        user: username,
        action: 'login',
        path: req.path,
        method: req.method,
        status: 401,
        result: 'failure',
        reason: 'Credenciales inválidas o usuario inactivo',
        ip: req.ip,
        userAgent: req.get('user-agent')
      });

      return res.status(401).json({
        error: 'Credenciales inválidas o usuario inactivo'
      });
    }

    const requires2fa = shouldRequireTwoFactor(user);
    if (requires2fa) {
      const validTotp = Boolean(totp) && TwoFactorService.verifyToken(user.twoFactorSecret, totp, Number(process.env.TOTP_WINDOW || 1));
      const validBackupCode = !validTotp && Boolean(backupCode) && await UserService.consumeBackupCode(user.username, backupCode);
      if (!validTotp && !validBackupCode) {
        await AuditService.logEvent({
          user: user.username,
          role: user.role,
          action: 'login-2fa',
          path: req.path,
          method: req.method,
          status: 401,
          result: 'failure',
          reason: 'Código TOTP inválido o no proporcionado',
          ip: req.ip,
          userAgent: req.get('user-agent')
        });

        return res.status(401).json({
          error: 'Código 2FA, TOTP o de respaldo requerido o inválido',
          requires2fa: true
        });
      }
    }

    const token = AuthService.generateToken(user);

    await AuditService.logEvent({
      user: user.username,
      role: user.role,
      action: 'login',
      path: req.path,
      method: req.method,
      status: 200,
      result: 'success',
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({
      success: true,
      token,
      expiresIn: process.env.JWT_EXPIRATION || '2h',
      user: {
        username: user.username,
        role: user.role,
        active: user.active,
        twoFactorEnabled: Boolean(user.twoFactorEnabled)
      },
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    await AuditService.logEvent({
      user: req.body?.username || 'unknown',
      action: 'login',
      path: req.path,
      method: req.method,
      status: 500,
      result: 'failure',
      reason: error.message,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(500).json({
      error: 'Error interno al iniciar sesión'
    });
  }
});

router.post('/register', authLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        error: 'Usuario y contraseña son obligatorios',
        required: ['username', 'password']
      });
    }

    const createdUser = await UserService.createUser({
      username,
      password,
      role: 'empleado'
    });

    await AuditService.logEvent({
      user: createdUser.username,
      role: createdUser.role,
      action: 'register',
      path: req.path,
      method: req.method,
      status: 201,
      result: 'success',
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(201).json({
      success: true,
      message: 'Usuario registrado correctamente',
      user: createdUser,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    await AuditService.logEvent({
      user: req.body?.username || 'unknown',
      action: 'register',
      path: req.path,
      method: req.method,
      status: 400,
      result: 'failure',
      reason: error.message,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(400).json({
      error: error.message
    });
  }
});

router.post('/users', validateToken, requireRole(['admin']), async (req, res) => {
  try {
    const { username, password, role } = req.body;
    const createdUser = await UserService.createUser({ username, password, role });
    res.status(201).json({ success: true, user: createdUser, timestamp: new Date().toISOString() });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.get('/me', validateToken, (req, res) => {
  res.json({
    success: true,
    user: { username: req.user.username, role: req.user.role, active: true },
    timestamp: new Date().toISOString()
  });
});

router.get('/users', validateToken, requireRole(['admin']), async (req, res) => {
  try {
    const users = await UserService.getAllUsers();
    res.json({ success: true, users, timestamp: new Date().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/users/:id', validateToken, requireRole(['admin']), async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const { role, active } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'ID de usuario inválido' });
    }

    if (userId === req.user.id) {
      return res.status(400).json({ error: 'No puede modificar su propia cuenta desde esta ruta' });
    }
    await UserService.updateUserRole(userId, role, active);

    await AuditService.logEvent({
      user: req.user.username,
      role: req.user.role,
      action: 'update-user',
      path: req.path,
      method: req.method,
      status: 200,
      result: 'success',
      details: `Usuario ${userId} actualizado`,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: 'Usuario actualizado correctamente' });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.delete('/users/:id', validateToken, requireRole(['admin']), async (req, res) => {
  try {
    const userId = Number(req.params.id);

    if (!userId) {
      return res.status(400).json({ error: 'ID de usuario inválido' });
    }
    if (userId === req.user.id) {
      return res.status(400).json({ error: 'No puede eliminar su propia cuenta' });
    }

    await UserService.deleteUser(userId);

    await AuditService.logEvent({
      user: req.user.username,
      role: req.user.role,
      action: 'delete-user',
      path: req.path,
      method: req.method,
      status: 200,
      result: 'success',
      details: `Usuario ${userId} eliminado`,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: 'Usuario eliminado correctamente' });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

export default router;
