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
import fs from 'fs';
import https from 'https';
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
} from './Seguridad/security.js';

// Importar servicios
import CryptoService from './Servicios/CryptoService.js';
import DatabaseService from './Servicios/DatabaseService.js';
import BackupService from './Servicios/BackupService.js';

// Importar rutas
import authRoutes from './Rutas_API/auth.js';
import cryptoRoutes from './Rutas_API/crypto.js';
import twoFaRoutes from './Rutas_API/twofa.js';
import sharedStateRoutes from './Rutas_API/sharedState.js';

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
const USE_HTTPS = process.env.USE_HTTPS === 'true';
const TLS_CERT_PATH = process.env.TLS_CERT_PATH;
const TLS_KEY_PATH = process.env.TLS_KEY_PATH;
const SERVER_PROTOCOL = USE_HTTPS ? 'https' : 'http';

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
    `${SERVER_PROTOCOL}://${address}:${PORT}`,
    `${SERVER_PROTOCOL}://${address}:8080`
  ]);

const configuredOrigins = new Set([
  ...(process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:8080,http://127.0.0.1:8080,https://localhost:3000,https://127.0.0.1:3000')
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

// Respuestas de autenticación, QR y registros clínicos no deben quedar en la
// caché HTTP de un navegador o proxy compartido.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, private');
  res.set('Pragma', 'no-cache');
  next();
});

// 2.5. HTTPS obligatorio en producción
if (USE_HTTPS) {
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

// Los egresos programados se resuelven en el servidor para que sigan
// funcionando aunque no haya una pantalla del sistema abierta.
const SCHEDULED_DISCHARGE_INTERVAL_MS = 15 * 1000;
let scheduledDischargeRunInProgress = false;
async function runScheduledDischarges() {
  if (scheduledDischargeRunInProgress) return;
  scheduledDischargeRunInProgress = true;
  try {
    const result = await DatabaseService.processDueScheduledDischarges();
    if (result.processed > 0) {
      console.log(`✓ Egresos programados ejecutados: ${result.processed}`);
    }
  } catch (error) {
    // El fallo de una revisión no debe interrumpir admisiones, visitas ni el
    // siguiente intento programado.
    console.error(`No se pudieron procesar los egresos programados: ${error.message}`);
  } finally {
    scheduledDischargeRunInProgress = false;
  }
}

await runScheduledDischarges();
const scheduledDischargeTimer = setInterval(() => {
  void runScheduledDischarges();
}, SCHEDULED_DISCHARGE_INTERVAL_MS);
scheduledDischargeTimer.unref();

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
    mobileUrls: getLocalNetworkAddresses().map(address => `${SERVER_PROTOCOL}://${address}:${PORT}/`),
    storage: DatabaseService.getStorageInfo(),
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
const pwaFileOptions = {
  dotfiles: 'deny',
  headers: { 'Cache-Control': 'no-store, private' }
};
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store, private');
  res.sendFile(resolve(frontendRoot, 'index.html'));
});
// La PWA no conserva una copia offline de la interfaz ni datos operativos:
// manifest y service worker se sirven sin caché para que los cambios de
// seguridad entren en vigor al reiniciar o recargar el navegador.
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json');
  res.sendFile(resolve(frontendRoot, 'manifest.webmanifest'), pwaFileOptions);
});
app.get('/service-worker.js', (req, res) => {
  res.set('Service-Worker-Allowed', '/');
  res.type('application/javascript');
  res.sendFile(resolve(frontendRoot, 'service-worker.js'), pwaFileOptions);
});
// Recursos de la interfaz organizados con nombres claros en español.
// Las rutas públicas coinciden con las usadas por index.html.
app.use('/Estilos', express.static(resolve(frontendRoot, 'Estilos'), staticOptions));
app.use('/Interfaz', express.static(resolve(frontendRoot, 'Interfaz'), staticOptions));
app.use('/Imagenes', express.static(resolve(frontendRoot, 'Imagenes'), staticOptions));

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
function startServer() {
  if (!USE_HTTPS) return app.listen(PORT, '0.0.0.0', onServerReady);
  if (!TLS_CERT_PATH || !TLS_KEY_PATH) {
    throw new Error('USE_HTTPS=true requiere TLS_CERT_PATH y TLS_KEY_PATH con un certificado confiable.');
  }

  const certificatePath = resolve(__dirname, TLS_CERT_PATH);
  const keyPath = resolve(__dirname, TLS_KEY_PATH);
  return https.createServer({
    cert: fs.readFileSync(certificatePath),
    key: fs.readFileSync(keyPath)
  }, app).listen(PORT, '0.0.0.0', onServerReady);
}

function onServerReady() {
  console.log(`
╔══════════════════════════════════════════════════════════════╗
║                                                              ║
║   🏥 Hospital Regional - Backend Seguro de Códigos QR       ║
║                                                              ║
║   ✓ Servidor iniciado en ${SERVER_PROTOCOL}://localhost:${PORT}${' '.repeat(19 - PORT.toString().length - SERVER_PROTOCOL.length)}║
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
}

const server = startServer();

// ============================================
// MANEJO DE EXCEPCIONES NO CAPTURADAS
// ============================================
process.on('unhandledRejection', (reason, promise) => {
  console.error('Rechazo no manejado en:', promise, 'razón:', reason);
});

let shuttingDown = false;
async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Cierre controlado del servidor (${signal})…`);
  clearInterval(backupTimer);
  clearInterval(scheduledDischargeTimer);

  const forceExit = setTimeout(() => process.exit(exitCode || 1), 10000);
  forceExit.unref();
  server.close(async () => {
    try {
      await DatabaseService.close();
      process.exit(exitCode);
    } catch (error) {
      console.error('Error cerrando la base de datos:', error.message);
      process.exit(1);
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', error => {
  console.error('Excepción no capturada:', error);
  shutdown('uncaughtException', 1);
});

export default app;
