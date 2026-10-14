/**
 * SERVIDOR PRINCIPAL - BACKEND SEGURO
 * ==================================
 * 
 * Hospital Regional - Sistema de Cifrado de Códigos QR
 * 
 * Características:
 * - Cifrado AES-256-GCM para QR
 * - Autenticación 2FA (TOTP)
 * - Rate limiting
 * - Auditoría completa
 * - CORS y Headers de seguridad
 * - Manejo de errores robusto
 */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import os from 'os';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

// Importar middleware
import {
  generalLimiter,
  securityHeaders,
  validateInput,
  auditLog,
  errorHandler,
  notFoundHandler
} from './middleware/security.js';

// Importar servicios
import CryptoService from './services/CryptoService.js';
import DatabaseService from './services/DatabaseService.js';
import BackupService from './services/BackupService.js';

// Importar rutas
import authRoutes from './routes/auth.js';
import cryptoRoutes from './routes/crypto.js';
import twoFaRoutes from './routes/twofa.js';
import sharedStateRoutes from './routes/sharedState.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const frontendRoot = resolve(__dirname, '..');

dotenv.config({ path: resolve(__dirname, '.env') });

const app = express();

// ============================================
// CONFIGURACIÓN DE VARIABLES DE ENTORNO
// ============================================
const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const PRIMARY_KEY = process.env.PRIMARY_ENCRYPTION_KEY;
const SECONDARY_KEY = process.env.SECONDARY_ENCRYPTION_KEY;
const KEY_VERSION = parseInt(process.env.ENCRYPTION_KEY_VERSION || 1, 10);
const LEGACY_KEY = process.env.LEGACY_ENCRYPTION_KEY || null;
const SIGNING_KEY = process.env.QR_SIGNING_KEY || PRIMARY_KEY;
// Los pases de visita solo son válidos durante dos horas desde su emisión.
const QR_EXPIRATION_MINUTES = parseInt(process.env.QR_EXPIRATION_MINUTES || 120, 10);
const ALLOW_FILE_ORIGIN = process.env.ALLOW_FILE_ORIGIN === 'true';

// Validar claves requeridas
if (!PRIMARY_KEY) {
  console.error('ERROR: PRIMARY_ENCRYPTION_KEY no configurada en .env');
  process.exit(1);
}

// ============================================
// CONFIGURACIÓN DE CORS OPTIMIZADA
// ============================================
// Precalcular orígenes permitidos una sola vez
const getLocalNetworkAddresses = () => {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(addr => addr && addr.family === 'IPv4' && !addr.internal)
    .map(addr => addr.address);
};

// El sistema puede abrirse desde un teléfono usando la misma IP local y el
// puerto del servidor.  Mantener también el puerto 8080 por compatibilidad con
// instalaciones antiguas que servían únicamente los archivos estáticos allí.
const getLocalNetworkOrigins = () => getLocalNetworkAddresses()
  .flatMap(address => [
    `http://${address}:${PORT}`,
    `http://${address}:8080`
  ]);

const configuredOrigins = new Set([
  ...(process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:8080,http://127.0.0.1:8080')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean),
]);

const getAllowedOrigins = () => new Set([
  ...configuredOrigins,
  // La interfaz puede cambiar de IP al reconectarse al Wi‑Fi. Calcular las
  // direcciones en cada validación permite que el mismo servidor siga siendo
  // accesible desde teléfono sin abrir CORS para orígenes arbitrarios.
  ...getLocalNetworkOrigins()
]);

// ============================================
// MIDDLEWARE GLOBAL
// ============================================

// 1. CORS
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || getAllowedOrigins().has(origin) || (origin === 'null' && ALLOW_FILE_ORIGIN)) {
      return callback(null, true);
    }
    return callback(new Error('Origen no permitido por CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key']
};
app.use(cors(corsOptions));

// 2. Headers de seguridad
app.use(securityHeaders);

// 2.5. HTTPS obligatorio en producción
if (process.env.USE_HTTPS === 'true') {
  app.enable('trust proxy');
  app.use((req, res, next) => {
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      return next();
    }
    res.redirect(`https://${req.get('host')}${req.originalUrl}`);
  });
}

// 3. Body parsers
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// 4. Rate limiting general
app.use(generalLimiter);

// 5. Validación de entrada
app.use(validateInput);

// 6. Auditoría
app.use(auditLog);

// ============================================
// INICIALIZAR SERVICIOS
// ============================================
console.log('Inicializando servicios...');
await DatabaseService.init();
try {
  const backup = await BackupService.createIfDue(DatabaseService.isUsingLocalDb);
  if (backup.created) console.log(`✓ Respaldo local creado: ${backup.path}`);
} catch (error) {
  // Un respaldo no debe impedir que recepción siga operando; queda registrado
  // para revisión técnica en el log del servidor.
  console.error(`No se pudo crear el respaldo local inicial: ${error.message}`);
}

const backupTimer = setInterval(() => {
  BackupService.createIfDue(DatabaseService.isUsingLocalDb)
    .catch(error => console.error(`No se pudo crear el respaldo local programado: ${error.message}`));
}, 60 * 60 * 1000);
backupTimer.unref();

const cryptoService = new CryptoService(PRIMARY_KEY, SECONDARY_KEY, KEY_VERSION, LEGACY_KEY, SIGNING_KEY, QR_EXPIRATION_MINUTES, process.env.ALLOW_LEGACY_QR === 'true');
app.set('cryptoService', cryptoService);
console.log(`✓ Servicio de criptografía listo (versión de clave: ${KEY_VERSION})`);

// ============================================
// RUTAS DE SALUD
// ============================================

/**
 * GET /health
 * Verificar que el servidor está en línea
 */
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    environment: NODE_ENV,
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

/**
 * GET /api/status
 * Estado completo del sistema
 */
app.get('/api/status', (req, res) => {
  res.json({
    status: 'online',
    version: '1.0.0',
    environment: NODE_ENV,
    features: {
      encryption: 'AES-256-GCM',
      authentication: '2FA-TOTP',
      rateLimiting: true,
      audit: true,
      https: process.env.USE_HTTPS === 'true'
    },
    mobileUrls: getLocalNetworkAddresses().map(address => `http://${address}:${PORT}/`),
    keyInfo: cryptoService.getKeyInfo(),
    timestamp: new Date().toISOString()
  });
});

// ============================================
// RUTAS DE API
// ============================================

// Rutas de autenticación
app.use('/api/auth', authRoutes);

// Rutas de cifrado
app.use('/api', cryptoRoutes);

// Rutas de 2FA
app.use('/api/2fa', twoFaRoutes);

// Datos operativos que deben verse igual en el teléfono y la computadora.
app.use('/api/shared-state', sharedStateRoutes);

// Interfaz web: se sirve desde el mismo backend para que un teléfono de la
// misma red abra http://IP-DEL-EQUIPO:3000 y use la cámara con la API correcta.
const staticOptions = { index: false, dotfiles: 'deny', maxAge: 0 };
app.get('/', (req, res) => res.sendFile(resolve(frontendRoot, 'index.html')));
app.use('/css', express.static(resolve(frontendRoot, 'css'), staticOptions));
app.use('/js', express.static(resolve(frontendRoot, 'js'), staticOptions));
app.use('/img', express.static(resolve(frontendRoot, 'img'), staticOptions));

// ============================================
// MANEJO DE ERRORES
// ============================================

// 404 - Ruta no encontrada
app.use(notFoundHandler);

// Error handler global
app.use(errorHandler);

// ============================================
// INICIAR SERVIDOR
// ============================================
// Escuchar explícitamente en IPv4 para que teléfonos de la red Wi‑Fi puedan
// cargar tanto la interfaz como sus estilos, imágenes y scripts.
app.listen(PORT, '0.0.0.0', () => {
  console.log(`
╔══════════════════════════════════════════════════════════════╗
║                                                              ║
║   🏥 Hospital Regional - Backend Seguro de Códigos QR       ║
║                                                              ║
║   ✓ Servidor iniciado en http://localhost:${PORT}${' '.repeat(20 - PORT.toString().length)}║
║   ✓ Ambiente: ${NODE_ENV}${' '.repeat(41 - NODE_ENV.length)}║
║   ✓ Cifrado: AES-256-GCM                                    ║
║   ✓ 2FA: TOTP (Google Authenticator)                        ║
║   ✓ Rate Limiting: Habilitado                               ║
║   ✓ Auditoría: Completa                                     ║
║                                                              ║
║   Endpoints:                                                 ║
║   • GET  /health              → Estado del servidor         ║
║   • GET  /api/status          → Información completa        ║
║   • POST /api/encrypt         → Cifrar datos                ║
║   • POST /api/decrypt         → Descifrar datos             ║
║   • POST /api/verify-qr       → Verificar QR                ║
║   • POST /api/generate-qr     → Generar QR cifrado          ║
║   • POST /api/2fa/setup       → Configurar 2FA              ║
║   • POST /api/2fa/verify      → Verificar TOTP              ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝
  `);

  // Log de información de seguridad
  console.log('Configuración de Seguridad:');
  console.log(`├─ Versión de Clave: ${KEY_VERSION}`);
  console.log(`├─ Rotación Disponible: SÍ`);
  const corsDisplay = [...getAllowedOrigins()].join(', ');
  console.log(`├─ CORS Permitidos: ${corsDisplay}`);
  console.log(`├─ Rate Limit: ${process.env.RATE_LIMIT_MAX_REQUESTS || 300} requests/${process.env.RATE_LIMIT_WINDOW || 15} min`);
  console.log(`└─ Logs de Auditoría: Habilitados`);
  console.log('');
});

// ============================================
// MANEJO DE EXCEPCIONES NO CAPTURADAS
// ============================================
process.on('unhandledRejection', (reason, promise) => {
  console.error('Rechazo no manejado en:', promise, 'razón:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('Excepción no capturada:', error);
  process.exit(1);
});

export default app;
