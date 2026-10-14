/**
 * MIDDLEWARE DE SEGURIDAD
 * =======================
 * 
 * Implementa medidas de seguridad:
 * - Validación de entrada
 * - Rate limiting
 * - CORS
 * - Headers de seguridad
 * - Logging de auditoría
 */

import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import AuthService from '../Servicios/AuthService.js';
import AuditService from '../Servicios/AuditService.js';

// Rate limiter general
export const generalLimiter = rateLimit({
  windowMs: (process.env.RATE_LIMIT_WINDOW || 15) * 60 * 1000, // 15 minutos
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || 300, 10),
  // Los recursos de la interfaz, las sondas del iniciador y la sincronización
  // autenticada no deben agotar el límite general. La sincronización se hace
  // cada 5 segundos por equipo; contarla podía terminar bloqueando un login.
  // /api/auth ya usa authLimiter, que aplica un límite específico a intentos
  // de contraseña y conserva la protección ante fuerza bruta.
  skip: req => req.method === 'OPTIONS'
    || req.path === '/health'
    || req.path === '/api/status'
    || req.path === '/api/shared-state'
    || req.path.startsWith('/api/auth/')
    || !req.path.startsWith('/api/'),
  message: { error: 'Demasiadas solicitudes desde esta IP. Intente de nuevo en unos minutos.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Protección de contraseña: tolera errores normales de escritura sin dejar de
// frenar intentos reiterados de fuerza bruta.
export const authLimiter = rateLimit({
  windowMs: (process.env.AUTH_RATE_LIMIT_WINDOW || 5) * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX_ATTEMPTS || 12, 10),
  message: { error: 'Demasiados intentos de inicio de sesión. Espere unos minutos antes de volver a intentarlo.' },
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false
});

// Rate limiter para API de cifrado
export const encryptLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minuto
  max: 30, // 30 requests por minuto
  message: 'Límite de cifrado excedido'
});

/**
 * MIDDLEWARE: Aplicar Headers de Seguridad
 */
export const securityHeaders = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        'https://cdn.jsdelivr.net',
        'https://npmcdn.com',
        'https://cdnjs.cloudflare.com'
      ],
      styleSrc: [
        "'self'",
        "'unsafe-inline'",
        'https://fonts.googleapis.com',
        'https://cdn.jsdelivr.net',
        'https://npmcdn.com',
        'https://cdnjs.cloudflare.com'
      ],
      // La lectura desde la cámara crea una URL temporal blob: en el propio
      // navegador. Sin esta fuente permitida, la foto del QR no puede abrirse
      // en el canvas para ser analizada.
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'", 'http://localhost:3000', 'https://localhost:3000'],
      fontSrc: [
        "'self'",
        'https://fonts.gstatic.com',
        'https://cdn.jsdelivr.net',
        'https://cdnjs.cloudflare.com'
      ],
      // En la red local el sistema se sirve por HTTP. Helmet activa esta
      // directiva por defecto y convertía CSS, imágenes y JS a HTTPS, que no
      // existe en el equipo local; se conserva al habilitar HTTPS real.
      upgradeInsecureRequests: process.env.USE_HTTPS === 'true' ? [] : null,
      frameSrc: ["'none'"],
      objectSrc: ["'none'"]
    }
  },
  hsts: {
    maxAge: 31536000, // 1 año
    includeSubDomains: true,
    preload: true
  },
  noSniff: true,
  xssFilter: true,
  referrerPolicy: { policy: 'no-referrer' }
});

/**
 * MIDDLEWARE: Validar Entrada
 */
export const validateInput = (req, res, next) => {
  try {
    // Limpiar body de caracteres especiales peligrosos
    if (req.body) {
      req.body = _sanitizeObject(req.body);
    }
    next();
  } catch (error) {
    res.status(400).json({
      error: 'Entrada inválida',
      message: error.message
    });
  }
};

/**
 * MIDDLEWARE: Validación de Token/Autenticación
 */
export const validateToken = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];

    if (!token) {
      await AuditService.logEvent({
        user: 'unknown',
        action: 'validate-token',
        path: req.path,
        method: req.method,
        status: 401,
        result: 'failure',
        reason: 'Token no proporcionado',
        ip: req.ip,
        userAgent: req.get('user-agent')
      });

      return res.status(401).json({
        error: 'Token no proporcionado',
        requiresAuth: true
      });
    }

    const payload = AuthService.verifyToken(token);

    if (!payload || !payload.username || !payload.active) {
      await AuditService.logEvent({
        user: payload?.username || 'unknown',
        role: payload?.role || 'unknown',
        action: 'validate-token',
        path: req.path,
        method: req.method,
        status: 401,
        result: 'failure',
        reason: 'Token inválido o usuario inactivo',
        ip: req.ip,
        userAgent: req.get('user-agent')
      });

      return res.status(401).json({
        error: 'Token inválido o usuario inactivo'
      });
    }

    const user = await AuthService.getActiveUser(payload.username);
    if (!user || user.role !== payload.role) {
      return res.status(401).json({ error: 'La sesión ya no es válida' });
    }
    req.user = { ...payload, id: user.id };
    req.token = token;
    next();
  } catch (error) {
    await AuditService.logEvent({
      user: 'unknown',
      action: 'validate-token',
      path: req.path,
      method: req.method,
      status: 401,
      result: 'failure',
      reason: error.message,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    res.status(401).json({
      error: 'Token inválido',
      message: 'Autenticación no válida'
    });
  }
};

export const requireRole = (roles = []) => async (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    await AuditService.logEvent({
      user: req.user?.username || 'unknown',
      role: req.user?.role || 'unknown',
      action: 'require-role',
      path: req.path,
      method: req.method,
      status: 403,
      result: 'failure',
      reason: 'Permisos insuficientes',
      ip: req.ip,
      userAgent: req.get('user-agent')
    });

    return res.status(403).json({
      error: 'Permisos insuficientes',
      message: 'Tu cuenta no tiene autorización para esta operación'
    });
  }

  next();
};

/**
 * MIDDLEWARE: Validar API Key (futuro)
 */
export const validateAPIKey = (req, res, next) => {
  const apiKey = req.headers['x-api-key'];

  if (!apiKey) {
    return res.status(401).json({
      error: 'API Key no proporcionada',
      header: 'X-API-Key'
    });
  }

  // Aquí iría la validación real
  req.apiKey = apiKey;
  next();
};

/**
 * MIDDLEWARE: Auditoría - Registrar actividades
 */
export const auditLog = (req, res, next) => {
  const startTime = Date.now();

  // Capturar respuesta original
  const originalSend = res.send;
  res.send = function (data) {
    const duration = Date.now() - startTime;

    console.log(JSON.stringify({
      timestamp: new Date().toISOString(),
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration: `${duration}ms`,
      ip: req.ip,
      userAgent: req.get('user-agent')?.substring(0, 100)
    }));

    // Llamar al send original
    res.send = originalSend;
    res.send(data);
  };

  next();
};

/**
 * MIDDLEWARE: Manejo de Errores Global
 */
export const errorHandler = (err, req, res, next) => {
  console.error('Error:', {
    message: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method
  });

  const responseError = err.status && err.message ? err.message : 'Error interno del servidor';

  res.status(err.status || 500).json({
    error: responseError,
    status: err.status || 500,
    timestamp: new Date().toISOString()
  });
};

/**
 * MIDDLEWARE: 404
 */
export const notFoundHandler = (req, res) => {
  res.status(404).json({
    error: 'Ruta no encontrada',
    path: req.path,
    method: req.method
  });
};

function _sanitizeObject(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(item => _sanitizeObject(item));
  }

  const sanitized = {};
  const bypassKeys = ['password', 'regPassword', 'qrString', 'token', 'secret', 'encrypted', 'iv', 'authTag', 'signature', 'backupCodes', 'data'];

  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string') {
      if (bypassKeys.includes(key)) {
        sanitized[key] = value;
      } else {
        // Remover tags html peligrosos sin corromper comillas ni JSON
        sanitized[key] = value
          .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
          .substring(0, 10000);
      }
    } else if (typeof value === 'object' && value !== null) {
      sanitized[key] = _sanitizeObject(value);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

export default {
  generalLimiter,
  authLimiter,
  encryptLimiter,
  securityHeaders,
  validateInput,
  validateToken,
  validateAPIKey,
  auditLog,
  errorHandler,
  notFoundHandler
};
