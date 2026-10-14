import express from 'express';
import DatabaseService from '../services/DatabaseService.js';
import { validateToken, requireRole } from '../middleware/security.js';

const router = express.Router();
const ALLOWED_ROLES = ['admin', 'recepcion', 'empleado'];
const COLLECTIONS = ['areas', 'fields', 'tickets', 'visits', 'ingressLog', 'auditLogs', 'deletions'];
const MAX_RECORDS_PER_COLLECTION = 10000;

function validSharedState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;

  return COLLECTIONS.every(key =>
    Array.isArray(state[key] || []) && (state[key] || []).length <= MAX_RECORDS_PER_COLLECTION
  ) &&
    (!state.ticketCounters || (typeof state.ticketCounters === 'object' && !Array.isArray(state.ticketCounters)));
}

// Todas las pantallas usan estos endpoints como fuente común de pacientes,
// visitantes y bitácora. El token evita que equipos ajenos a la sesión local
// puedan leer o modificar información clínica.
router.get('/', validateToken, requireRole(ALLOWED_ROLES), async (req, res, next) => {
  try {
    const shared = await DatabaseService.getSharedState();
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, ...shared, timestamp: new Date().toISOString() });
  } catch (error) {
    next(error);
  }
});

router.put('/', validateToken, requireRole(ALLOWED_ROLES), async (req, res, next) => {
  try {
    const { state } = req.body || {};
    if (!validSharedState(state)) {
      return res.status(400).json({ error: 'El estado compartido no tiene un formato válido.' });
    }

    const shared = await DatabaseService.saveSharedState(state);
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, ...shared, timestamp: new Date().toISOString() });
  } catch (error) {
    return next(error);
  }
});

export default router;
