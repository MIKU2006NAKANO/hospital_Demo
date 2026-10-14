/**
 * INTERFAZ PRINCIPAL DEL SISTEMA HOSPITALARIO
 *
 * Organización de este archivo:
 * 1. Comunicación con el servidor y almacenamiento local.
 * 2. Estado compartido y sincronización entre dispositivos.
 * 3. Inicio de sesión, permisos y navegación.
 * 4. Registro de pacientes, visitantes, egresos y reportes.
 * 5. Lectura de QR y bitácora de ingresos.
 *
 * Las funciones que se usan desde botones creados dinámicamente se exponen en
 * `window`. El resto permanece privado para evitar dependencias innecesarias.
 */

// ========== CLIENTE DE API ==========
const defaultApiHost = window.location.hostname || 'localhost';
// La interfaz es entregada por el mismo backend. Usar su origen actual evita
// contenido mixto (HTTPS -> HTTP) que Safari, Firefox y los navegadores móviles
// bloquean de forma distinta. El valor configurable solo se conserva para una
// instalación explícita que sirva el frontend por separado.
const defaultApiOrigin = /^https?:$/.test(window.location.protocol)
    ? window.location.origin
    : `http://${defaultApiHost}:3000`;
const API_BASE_URL = window.HospitalConfig?.apiBaseUrl || `${defaultApiOrigin}/api`;
const LOCAL_SESSION_KEY = 'h_auth_session';
const LOCAL_SYSTEM_URL = 'http://127.0.0.1:3000/';
const IS_DIRECT_FILE_LAUNCH = window.location.protocol === 'file:';
const LOCAL_SERVICE_RETRY_MS = 1000;

function wait(milliseconds) {
    return new Promise(resolve => window.setTimeout(resolve, milliseconds));
}

async function localServiceIsReachable() {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 1500);
    try {
        // no-cors solo comprueba que el servicio local responda; la interfaz
        // no lee datos desde file:// y se carga después desde localhost.
        await fetch(`${LOCAL_SYSTEM_URL}health`, {
            mode: 'no-cors',
            cache: 'no-store',
            signal: controller.signal
        });
        return true;
    } catch {
        return false;
    } finally {
        window.clearTimeout(timeoutId);
    }
}

// Al abrir index.html directamente, redirigir en cuanto el servicio que inicia
// Windows esté disponible. La comprobación ocurre en segundo plano: la pantalla
// de acceso no muestra avisos de sincronización ni exige ninguna acción.
async function redirectFileLaunchToLocalSystem() {
    if (!IS_DIRECT_FILE_LAUNCH) return;

    if (document.readyState === 'loading') {
        await new Promise(resolve => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
    }

    while (IS_DIRECT_FILE_LAUNCH) {
        if (await localServiceIsReachable()) {
            window.location.replace(LOCAL_SYSTEM_URL);
            return;
        }
        await wait(LOCAL_SERVICE_RETRY_MS);
    }
}

redirectFileLaunchToLocalSystem();

async function apiRequest(path, options = {}) {
    const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    if (state?.authToken) headers.Authorization = `Bearer ${state.authToken}`;
    
    let response;
    try {
        response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
    } catch (networkError) {
        console.error('Error de red al conectar con el backend:', networkError);
        const err = new Error('El servidor backend no está disponible en http://localhost:3000. Verifique que el servicio esté iniciado.');
        err.code = 'BACKEND_UNAVAILABLE';
        throw err;
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        const errorMessage = payload.error || payload.message ||
            (response.status === 429
                ? 'Demasiadas solicitudes. Espere unos minutos antes de volver a intentarlo.'
                : `Error HTTP ${response.status}`);
        const err = new Error(errorMessage);
        err.status = response.status;
        err.code = payload.code || (response.status === 401 ? 'INVALID_CREDENTIALS' : response.status === 404 ? 'ENDPOINT_NOT_FOUND' : 'BACKEND_ERROR');
        throw err;
    }
    return payload;
}

async function refreshUsers() {
    if (state.currentUser?.role !== 'admin') return;
    const response = await apiRequest('/auth/users');
    state.users = response.users;
    renderRolesTable();
}

async function encryptQRData(data) {
    if (!state.currentUser) {
        throw new Error('Debe iniciar sesión antes de generar un QR.');
    }
    const response = await apiRequest('/generate-qr', {
        method: 'POST',
        body: JSON.stringify({ ...data, id: String(data.id) })
    });
    return response.qrData.qrString;
}

// ========== FIN DEL SISTEMA DE CIFRADO ==========

function loadFromStorage(key, defaultValue) {
    try {
        const item = localStorage.getItem(key);
        if (!item) return defaultValue;

        // Los tokens se almacenan como texto sin JSON.stringify. Intentar
        // analizarlos como JSON hace que JSON.parse lance un error y provoca
        // que la sesión se borre al recargar la página.
        if (typeof defaultValue === 'string') return item;

        const parsed = JSON.parse(item);
        
        // Type validation - return default if type mismatch
        if (parsed === null) return defaultValue;
        const expectedType = Array.isArray(defaultValue) ? 'array' : typeof defaultValue;
        const actualType = Array.isArray(parsed) ? 'array' : typeof parsed;
        
        return expectedType === actualType ? parsed : defaultValue;
    } catch {
        return defaultValue;
    }
}

function saveToStorage(key, value) {
    try {
        localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
        return true;
    } catch (error) {
        console.error(`No se pudo guardar "${key}" en localStorage:`, error);
        return false;
    }
}

function removeFromStorage(key) {
    try {
        localStorage.removeItem(key);
    } catch (error) {
        console.error(`No se pudo eliminar "${key}" de localStorage:`, error);
    }
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[char]));
}

function getVisitorPhone(record) {
    const directPhone = record?.visitorPhone || record?.phone || record?.telefono;
    if (directPhone) return String(directPhone).trim();

    const contactField = record?.dynamicData?.flatMap(group => group?.items || [])
        .find(item => /tel[eé]fono/i.test(String(item.name || item.label || '')));
    return contactField?.extra ? String(contactField.extra).trim() : '';
}

function getIngressPhone(entry) {
    const phone = getVisitorPhone(entry);
    if (phone) return phone;

    const ticket = state.tickets.find(candidate =>
        String(candidate.id) === String(entry.ticketId) ||
        (entry.code && candidate.code === entry.code)
    );
    return getVisitorPhone(ticket);
}

function attachStrictNumericValidation(input, maxLength) {
    if (!input) return;
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('maxlength', String(maxLength));

    const sanitize = (str) => str.replace(/[^0-9]/g, '').slice(0, maxLength);
    
    const handleInput = () => {
        if (input.value.includes('|') || /[a-zA-ZáéíóúÁÉÍÓÚñÑ]/.test(input.value)) return;
        input.value = sanitize(input.value);
    };

    input.addEventListener('input', handleInput);
    input.addEventListener('blur', handleInput);

    input.addEventListener('paste', (event) => {
        const pasted = event.clipboardData?.getData('text') || '';
        if (pasted.includes('|') || /[a-zA-Z]/.test(pasted)) return;
        
        const digits = sanitize(pasted);
        if (!digits) {
            event.preventDefault();
            return;
        }

        event.preventDefault();
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        const before = input.value.slice(0, start);
        const after = input.value.slice(end);
        input.value = sanitize(before + digits + after);
    });
}

// ============================================================
// ESTADO GLOBAL DE LA APLICACIÓN
// ============================================================
// Este objeto centraliza la información compartida por toda la UI:
// - sesión autenticada
// - usuarios del sistema
// - áreas hospitalarias
// - tickets generados
// - visitas y bitácora de ingreso
// - auditoría
// La idea es que todas las pantallas lean y actualicen el mismo estado,
// en lugar de depender de variables aisladas por pestaña.
let state = {
    authToken: loadFromStorage('h_auth_token', '') || '',
    currentUser: loadFromStorage('h_current_user', null) || null,
    // Los usuarios se consultan exclusivamente desde el backend. Nunca se
    // almacenan credenciales ni hashes de usuario en el navegador.
    users: [],
    areas: loadFromStorage('h_areas', [
        { id: 1, name: 'Cirugía de Hombres', code: 'CH', allowedSex: 'male' },
        { id: 2, name: 'Cirugía de Mujeres', code: 'CM', allowedSex: 'female' },
        { id: 3, name: 'Medicina de Hombres', code: 'MED', allowedSex: 'male' },
        { id: 4, name: 'Pediatría', code: 'PED', allowedSex: 'any' },
        { id: 5, name: 'Intensivo', code: 'INT', allowedSex: 'any' },
        { id: 6, name: 'Cirugía', code: 'CIR', allowedSex: 'any' }
    ]) || [],
    fields: loadFromStorage('h_fields', [
        { id: 1, label: 'Documentos Traídos', options: ['DPI', 'Carnet', 'Orden Médica'] }
    ]) || [],
    tickets: loadFromStorage('h_tickets', []),
    visits: loadFromStorage('h_visits', []),
    ingressLog: loadFromStorage('h_ingress', []),
    ticketCounters: loadFromStorage('h_counters', {}),
    auditLogs: loadFromStorage('h_audit', []),
    // Marcas persistentes para que un dispositivo desconectado no vuelva a
    // publicar registros que otro equipo ya anuló.
    deletions: loadFromStorage('h_deletions', [])
};

// Migración segura de instalaciones antiguas: esta clave contenía usuarios y
// contraseñas en texto plano. La autenticación siempre fue de backend, por lo
// que eliminarla no cambia cuentas ni credenciales reales.
removeFromStorage('h_users');

// ========== SINCRONIZACIÓN ENTRE DISPOSITIVOS ==========
// localStorage se conserva como caché para que la pantalla responda de
// inmediato, pero el servidor es la fuente compartida para teléfonos y PCs.
const SHARED_STATE_SYNC_INTERVAL_MS = 5000;
let sharedStateRevision = 0;
let sharedStateSyncTimer = null;
let sharedStateSyncInProgress = false;
let sharedStateDirty = false;
let sharedStateStarted = false;

function sharedStateSnapshot() {
    return {
        areas: state.areas,
        fields: state.fields,
        tickets: state.tickets,
        visits: state.visits,
        ingressLog: state.ingressLog,
        ticketCounters: state.ticketCounters,
        auditLogs: state.auditLogs,
        deletions: state.deletions
    };
}

function getSharedRecordTime(record) {
    const value = record?.deletedAt || record?.updatedAt || record?.exitTime || record?.printedAt || record?.timestamp || record?.entryTime;
    const timestamp = Date.parse(value || '');
    return Number.isFinite(timestamp) ? timestamp : 0;
}

// Une datos de una caché local con los del servidor por id. En caso de que un
// registro haya cambiado (por ejemplo, una salida), gana su versión más nueva.
function mergeSharedCollection(localRecords, serverRecords) {
    const records = new Map();
    const keyFor = (record, index) => record?.id !== undefined && record?.id !== null
        ? String(record.id)
        : `legacy-${index}-${JSON.stringify(record)}`;

    (Array.isArray(localRecords) ? localRecords : []).forEach((record, index) => {
        if (record && typeof record === 'object') records.set(keyFor(record, index), record);
    });
    (Array.isArray(serverRecords) ? serverRecords : []).forEach((record, index) => {
        if (!record || typeof record !== 'object') return;
        const key = keyFor(record, index);
        const local = records.get(key);
        // Ante empate el servidor ya tiene la versión que compartieron los
        // demás equipos; así una caché vieja no revierte una actualización.
        if (!local || getSharedRecordTime(record) >= getSharedRecordTime(local)) {
            records.set(key, record);
        }
    });
    return [...records.values()];
}

function mergeSharedDeletions(localRecords, serverRecords) {
    const records = new Map();
    const add = deletion => {
        if (!deletion?.collection || deletion.id === undefined || deletion.id === null) return;
        const key = `${deletion.collection}:${String(deletion.id)}`;
        const current = records.get(key);
        if (!current || getSharedRecordTime(deletion) >= getSharedRecordTime(current)) {
            records.set(key, deletion);
        }
    };
    (Array.isArray(localRecords) ? localRecords : []).forEach(add);
    (Array.isArray(serverRecords) ? serverRecords : []).forEach(add);
    return [...records.values()];
}

function removeDeletedRecords(collection, records, deletions) {
    const deletionTimes = new Map(
        deletions
            .filter(deletion => deletion?.collection === collection)
            .map(deletion => [String(deletion.id), getSharedRecordTime(deletion)])
    );
    return records.filter(record => {
        const deletedAt = deletionTimes.get(String(record?.id));
        return deletedAt === undefined || getSharedRecordTime(record) > deletedAt;
    });
}

function registerSharedDeletions(collection, records) {
    const deletedAt = new Date().toISOString();
    const additions = (Array.isArray(records) ? records : [records])
        .filter(record => record && record.id !== undefined && record.id !== null)
        .map(record => ({ collection, id: record.id, deletedAt }));
    state.deletions = mergeSharedDeletions(state.deletions, additions);
}

function mergeSharedState(serverState) {
    if (!serverState || typeof serverState !== 'object') return false;
    const before = JSON.stringify(sharedStateSnapshot());
    const remoteCounters = serverState.ticketCounters && typeof serverState.ticketCounters === 'object'
        ? serverState.ticketCounters
        : {};
    const ticketCounters = { ...state.ticketCounters };
    Object.entries(remoteCounters).forEach(([code, value]) => {
        ticketCounters[code] = Math.max(Number(ticketCounters[code]) || 0, Number(value) || 0);
    });

    state.deletions = mergeSharedDeletions(state.deletions, serverState.deletions);
    state.areas = removeDeletedRecords('areas', mergeSharedCollection(state.areas, serverState.areas), state.deletions);
    state.fields = removeDeletedRecords('fields', mergeSharedCollection(state.fields, serverState.fields), state.deletions);
    state.tickets = removeDeletedRecords('tickets', mergeSharedCollection(state.tickets, serverState.tickets), state.deletions);
    state.visits = removeDeletedRecords('visits', mergeSharedCollection(state.visits, serverState.visits), state.deletions);
    state.ingressLog = removeDeletedRecords('ingressLog', mergeSharedCollection(state.ingressLog, serverState.ingressLog), state.deletions);
    state.auditLogs = removeDeletedRecords('auditLogs', mergeSharedCollection(state.auditLogs, serverState.auditLogs), state.deletions);
    state.ticketCounters = ticketCounters;

    return before !== JSON.stringify(sharedStateSnapshot());
}

function persistSharedStateLocally() {
    saveToStorage('h_areas', state.areas);
    saveToStorage('h_fields', state.fields);
    saveToStorage('h_tickets', state.tickets);
    saveToStorage('h_visits', state.visits);
    saveToStorage('h_ingress', state.ingressLog);
    saveToStorage('h_counters', state.ticketCounters);
    saveToStorage('h_audit', state.auditLogs);
    saveToStorage('h_deletions', state.deletions);
}

function setSharedStateStatus(status, message) {
    document.querySelectorAll('[data-sync-status]').forEach(element => {
        element.dataset.syncStatus = status;
        const label = element.querySelector('span');
        if (label) label.textContent = message;
    });
}

function renderSharedState() {
    renderAreasTable();
    renderAreasSelect();
    renderHistoryTable();
    renderVisitsHistory();
    renderPatientsDirectory();
    renderReportStats();
    renderAuditTable();
    renderBitacoraTable();
    updatePatientList();
    refreshOpenPatientDischargeModal();
}

async function pullSharedState({ initial = false } = {}) {
    if (!state.authToken || !state.currentUser) return false;
    setSharedStateStatus('syncing', 'Actualizando…');
    try {
        const response = await apiRequest('/shared-state');
        const remoteRevision = Number(response.revision) || 0;
        // Una respuesta lenta no debe aplicar un estado anterior después de que
        // este mismo navegador ya recibió una revisión más nueva.
        if (remoteRevision < sharedStateRevision) {
            setSharedStateStatus('synced', 'Sincronizado');
            return true;
        }
        sharedStateRevision = remoteRevision;

        if (response.state) {
            const changed = mergeSharedState(response.state);
            persistSharedStateLocally();
            if (changed) renderSharedState();
        }

        // En la primera conexión se marca el estado local para una publicación
        // inmediata. Así una PC que ya tiene registros no deja al teléfono con
        // datos en cero mientras espera el temporizador de sincronización.
        if (initial) sharedStateDirty = true;
        else if (!response.state) scheduleSharedStateSync();
        setSharedStateStatus('synced', 'Sincronizado');
        return true;
    } catch (error) {
        setSharedStateStatus(navigator.onLine ? 'error' : 'offline', navigator.onLine ? 'Sin conexión al servidor' : 'Sin internet');
        throw error;
    }
}

async function pushSharedState({ force = false } = {}) {
    if (sharedStateSyncInProgress || (!sharedStateDirty && !force) || !state.authToken || !state.currentUser) return false;
    sharedStateSyncInProgress = true;
    sharedStateDirty = false;
    setSharedStateStatus('syncing', 'Guardando…');

    try {
        const response = await apiRequest('/shared-state', {
            method: 'PUT',
            body: JSON.stringify({ state: sharedStateSnapshot() })
        });
        sharedStateRevision = Math.max(sharedStateRevision, Number(response.revision) || 0);
        const changed = mergeSharedState(response.state);
        persistSharedStateLocally();
        if (changed) renderSharedState();
        setSharedStateStatus('synced', 'Sincronizado');
        return true;
    } catch (error) {
        // Los cambios permanecen en la caché local y se reintentan cuando el
        // servidor vuelva a estar disponible; no se interrumpe el trabajo.
        sharedStateDirty = true;
        setSharedStateStatus(navigator.onLine ? 'error' : 'offline', navigator.onLine ? 'Sin conexión al servidor' : 'Sin internet');
        console.warn('No se pudo sincronizar el estado compartido:', error.message);
        return false;
    } finally {
        sharedStateSyncInProgress = false;
        if (sharedStateDirty) scheduleSharedStateSync();
    }
}

function scheduleSharedStateSync() {
    if (!state.authToken || !state.currentUser) return;
    sharedStateDirty = true;
    setSharedStateStatus('syncing', 'Pendiente de sincronizar');
    if (sharedStateSyncTimer) return;
    sharedStateSyncTimer = window.setTimeout(() => {
        sharedStateSyncTimer = null;
        pushSharedState();
    }, 0);
}

// Un temporizador corto puede ser limitado por el navegador cuando la pestaña
// pasa a segundo plano. Esta función central garantiza que el siguiente ciclo
// normal siempre envíe primero los cambios pendientes, en vez de limitarse a
// descargar el estado remoto y dejar el aviso amarillo indefinidamente.
function synchronizeSharedState() {
    return sharedStateDirty ? pushSharedState() : pullSharedState();
}

function startSharedStateSync() {
    if (sharedStateStarted) return;
    sharedStateStarted = true;
    setSharedStateStatus(navigator.onLine ? 'connecting' : 'offline', navigator.onLine ? 'Conectando…' : 'Sin internet');
    window.setInterval(() => {
        synchronizeSharedState().catch(error => console.warn('No se pudo sincronizar con el servidor:', error.message));
    }, SHARED_STATE_SYNC_INTERVAL_MS);
    window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            synchronizeSharedState().catch(error => console.warn('No se pudo sincronizar al recuperar foco:', error.message));
        }
    });
    window.addEventListener('online', () => {
        setSharedStateStatus('connecting', 'Reconectando…');
        synchronizeSharedState().catch(error => console.warn('No se pudo reconectar con el servidor:', error.message));
    });
    window.addEventListener('offline', () => setSharedStateStatus('offline', 'Sin internet'));
}

function stopSharedStateSync() {
    sharedStateDirty = false;
    if (sharedStateSyncTimer) {
        window.clearTimeout(sharedStateSyncTimer);
        sharedStateSyncTimer = null;
    }
}

// --- APLICACIÓN INSTALABLE (PWA) ---
// El service worker no almacena la API, la sesión ni datos de pacientes. Su
// finalidad es permitir que el navegador trate la interfaz como aplicación
// instalable y reciba las versiones nuevas en cuanto estén disponibles.
let deferredInstallPrompt = null;

function isStandalonePwa() {
    return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function showPwaInstallCard(show) {
    const card = document.getElementById('pwa-install-card');
    if (card) card.classList.toggle('hidden', !show);
}

function setPwaInstallHelp(message = '') {
    const help = document.getElementById('pwa-install-help');
    if (!help) return;
    help.textContent = message;
    help.classList.toggle('hidden', !message);
}

function isAppleMobileDevice() {
    return /iPad|iPhone|iPod/.test(window.navigator.userAgent)
        || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
}

function getPwaInstallButtons() {
    return [...document.querySelectorAll('[data-pwa-install-button]')];
}

function showPwaInstallControls(show) {
    showPwaInstallCard(show);
    const mobileButton = document.getElementById('btn-install-app-mobile');
    if (mobileButton) mobileButton.hidden = !show;
}

function setPwaInstallButtonLabel(label) {
    getPwaInstallButtons().forEach(button => {
        const text = button.querySelector('span');
        if (text) text.textContent = label;
        button.setAttribute('aria-label', label);
    });
}

function initInstallableApp() {
    const installButtons = getPwaInstallButtons();
    if (!installButtons.length || isStandalonePwa()) return;

    // Un teléfono conectado por HTTP a una IP local no cumple el requisito de
    // instalación PWA de Android. Chrome sí permite crear el acceso directo
    // desde su menú, por lo que se muestra esa indicación exacta al usuario.
    if (!window.isSecureContext) {
        const message = 'En Android, toque ⋮ del navegador y elija «Instalar y crear acceso directo».';
        showPwaInstallControls(true);
        setPwaInstallButtonLabel('Crear acceso directo');
        setPwaInstallHelp(message);
        installButtons.forEach(button => button.addEventListener('click', () => {
            showPwaInstallControls(true);
            setPwaInstallHelp(message);
            showToast('Abra el menú ⋮ del navegador y elija «Instalar y crear acceso directo».', 'info');
        }));
        return;
    }

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/service-worker.js', { scope: '/' })
            .catch(error => console.warn('No se pudo preparar la aplicación instalable:', error.message));
    }

    window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        deferredInstallPrompt = event;
        setPwaInstallHelp('');
        showPwaInstallControls(true);
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        setPwaInstallHelp('');
        showPwaInstallControls(false);
        showToast('La aplicación se instaló correctamente.', 'success');
    });

    if (isAppleMobileDevice()) {
        showPwaInstallControls(true);
        setPwaInstallButtonLabel('Añadir a pantalla de inicio');
    }

    installButtons.forEach(installButton => installButton.addEventListener('click', async () => {
        if (deferredInstallPrompt) {
            const prompt = deferredInstallPrompt;
            deferredInstallPrompt = null;
            prompt.prompt();
            const choice = await prompt.userChoice;
            if (choice.outcome !== 'accepted') showPwaInstallControls(true);
            return;
        }

        if (isAppleMobileDevice()) {
            setPwaInstallHelp('En Safari, toque Compartir y elija «Añadir a pantalla de inicio».');
        }
    }));
}

// --- VARIABLES GLOBALES DE CONTROL DE TICKETS E IMPRESIÓN ---
let activeDetailTicket = null;
let pendingVisitRegistration = null;
let activePatientDischargeId = null;
let patientDischargeReturnFocus = null;

function formatTicketDate(isoStr) {
    try {
        const d = new Date(isoStr);
        const dateFormatter = new Intl.DateTimeFormat('es-GT', { dateStyle: 'short', timeStyle: 'short' });
        return dateFormatter.format(d);
    } catch (e) {
        return new Date().toLocaleString();
    }
}

// Prepara el área de impresión física (#print-area) con cada ticket individual y su código QR
async function preparePrintArea(tickets) {
    const printArea = document.getElementById('print-area');
    if (!printArea) return;
    printArea.innerHTML = '';

    for (let i = 0; i < tickets.length; i++) {
        const ticket = tickets[i];
        const ticketDiv = document.createElement('div');
        ticketDiv.className = 'thermal-ticket';

        const isVisitor = ticket.type === 'visitor';
        const titleType = isVisitor ? 'Pase de Visita' : 'Pase de Admisión';
        const areaLabel = isVisitor ? `VISITA - ${ticket.areaName}` : ticket.areaName;
        const formattedDate = formatTicketDate(ticket.timestamp);

        let infoHtml = `
            <div class="ticket-info">
                <strong>${isVisitor ? 'Visitante' : 'Paciente'}:</strong>
                <span>${escapeHtml(ticket.patientName)}</span>
            </div>
        `;

        if (isVisitor && ticket.targetPatientName) {
            infoHtml += `
                <div class="ticket-info">
                    <strong>Paciente:</strong>
                    <span>${escapeHtml(ticket.targetPatientName)}</span>
                </div>
            `;
        }

        if (ticket.visitorDPI) {
            infoHtml += `
                <div class="ticket-info">
                    <strong>DPI:</strong>
                    <span>${escapeHtml(ticket.visitorDPI)}</span>
                </div>
            `;
        }

        if (ticket.visitorPhone) {
            infoHtml += `
                <div class="ticket-info">
                    <strong>Teléfono:</strong>
                    <span>${escapeHtml(ticket.visitorPhone)}</span>
                </div>
            `;
        }

        infoHtml += `
            <div class="ticket-info">
                <strong>Fecha:</strong>
                <span>${formattedDate}</span>
            </div>
        `;

        if (ticket.visitReason) {
            infoHtml += `
                <div class="ticket-info">
                    <strong>Nota:</strong>
                    <span>${escapeHtml(ticket.visitReason)}</span>
                </div>
            `;
        }

        ticketDiv.innerHTML = `
            <div class="ticket-header">
                <img src="Imagenes/logo.png" class="ticket-logo-img" alt="Logo">
                <h4>HOSPITAL REGIONAL DE COBÁN</h4>
                <p>${titleType}</p>
            </div>
            <div class="ticket-body">
                <div class="ticket-code">${escapeHtml(ticket.code)}</div>
                <div class="ticket-area">${escapeHtml(areaLabel)}</div>
                <div class="ticket-divider"></div>
                ${infoHtml}
                <div class="ticket-divider"></div>
                <div class="ticket-qr" id="print-qr-${ticket.id}-${i}"></div>
                <p class="ticket-note">Conserve este ticket durante su visita.</p>
            </div>
        `;

        printArea.appendChild(ticketDiv);

        // Generar código QR para el ticket de impresión
        const qrContainer = ticketDiv.querySelector(`#print-qr-${ticket.id}-${i}`);
        if (qrContainer && window.QRCode) {
            try {
                let qrData = ticket.qrString;
                if (!qrData) {
                    const qrPayload = {
                        id: ticket.id,
                        code: ticket.code,
                        type: ticket.type,
                        targetPatientName: ticket.targetPatientName || null,
                        areaName: ticket.areaName,
                        generatedBy: ticket.generatedBy || (state.currentUser?.username || null),
                        visitorName: ticket.patientName,
                        visitorDPI: ticket.visitorDPI || null,
                        visitReason: ticket.visitReason || null,
                        visitorCount: 1
                    };
                    qrData = await encryptQRData(qrPayload);
                }
                if (qrData) {
                    new QRCode(qrContainer, {
                        text: qrData,
                        width: 220,
                        height: 220,
                        colorDark: "#000000",
                        colorLight: "#ffffff",
                        correctLevel: QRCode.CorrectLevel.H
                    });
                } else {
                    qrContainer.textContent = ticket.code;
                }
            } catch (qrErr) {
                console.warn('Error generando QR para impresión:', qrErr);
                qrContainer.textContent = ticket.code;
            }
        }
    }
}

function enablePrintTicketMode() {
    document.body.classList.add('print-ticket-mode');
    document.body.style.overflow = 'visible';
    document.documentElement.style.overflow = 'visible';
    const mainContent = document.querySelector('.main-content');
    if (mainContent) {
        mainContent.style.overflow = 'visible';
    }
}

function disablePrintTicketMode() {
    document.body.classList.remove('print-ticket-mode');
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    const mainContent = document.querySelector('.main-content');
    if (mainContent) {
        mainContent.style.overflow = '';
    }
}

// El navegador no informa si el trabajo llegó a la impresora. Solo informa
// que el diálogo terminó; por eso se solicita una confirmación explícita.
async function printTickets(tickets) {
    if (!tickets || tickets.length === 0) {
        showToast("No hay tickets para imprimir.", "warning");
        return false;
    }

    try {
        await preparePrintArea(tickets);
        enablePrintTicketMode();

        return await new Promise((resolve, reject) => {
            const handleAfterPrint = () => {
                window.removeEventListener('afterprint', handleAfterPrint);
                disablePrintTicketMode();

                const confirmed = window.confirm(
                    'El diálogo de impresión se cerró. ¿La impresión se completó correctamente?'
                );
                resolve(confirmed);
            };

            window.addEventListener('afterprint', handleAfterPrint, { once: true });

            setTimeout(() => {
                try {
                    window.print();
                } catch (printError) {
                    window.removeEventListener('afterprint', handleAfterPrint);
                    disablePrintTicketMode();
                    reject(printError);
                }
            }, 150);
        });
    } catch (err) {
        console.error("Error al preparar la impresión:", err);
        disablePrintTicketMode();
        showToast("Ocurrió un error al preparar la impresión.", "error");
        return false;
    }
}

window.addEventListener('afterprint', () => {
    disablePrintTicketMode();
});

function countTodayVisits(patientTicketId) {
    const todayStr = new Date().toDateString();
    return state.visits.filter(visit =>
        String(visit.patientTicketId) === String(patientTicketId) &&
        new Date(visit.timestamp).toDateString() === todayStr
    ).length;
}

function commitPendingVisitRegistration() {
    const pending = pendingVisitRegistration;
    if (!pending || pending.committed) return false;

    const currentCount = countTodayVisits(pending.visits[0].patientTicketId);
    if (currentCount + pending.visits.length > MAX_VISITORS_PER_PATIENT) {
        showToast(
            `El paciente ya alcanzó el límite de ${MAX_VISITORS_PER_PATIENT} visitantes.`,
            'warning'
        );
        return false;
    }

    const existingTicketIds = new Set(state.tickets.map(ticket => String(ticket.id)));
    if (pending.tickets.some(ticket => existingTicketIds.has(String(ticket.id)))) {
        pending.committed = true;
        pendingVisitRegistration = null;
        return false;
    }

    pending.committed = true;
    const printedAt = new Date().toISOString();
    pending.tickets.forEach(ticket => {
        ticket.processed = true;
        ticket.printedAt = printedAt;
    });
    state.tickets.push(...pending.tickets);
    state.visits.push(...pending.visits);
    state.ticketCounters[pending.areaCode] =
        pending.baseCounter + pending.tickets.length;

    saveState();
    updatePatientList();
    renderHistoryTable();
    renderVisitsHistory();
    renderReportStats();

    const firstCode = pending.tickets[0]?.code || '';
    const lastCode = pending.tickets[pending.tickets.length - 1]?.code || '';
    const codesSummary = pending.tickets.length === 1
        ? firstCode
        : `${firstCode} a ${lastCode}`;
    addAuditEntry(
        state.currentUser?.username,
        `Tickets impresos: ${codesSummary}`,
        'visita',
        'Registrar',
        `Paciente: ${pending.patientName}, Visitantes: ${pending.visits.length}`
    );

    pendingVisitRegistration = null;
    return true;
}

async function printPendingVisit() {
    while (pendingVisitRegistration) {
        const printedSuccessfully = await printTickets(pendingVisitRegistration.tickets);

        if (printedSuccessfully) {
            return commitPendingVisitRegistration();
        }

        showToast('Impresión cancelada. El visitante no fue registrado.', 'warning');
        if (!window.confirm('La impresión fue cancelada. ¿Desea volver a intentarlo?')) {
            return false;
        }
    }

    return false;
}

/**
 * Controlador único del inicio de sesión. Se registra en fase de captura para
 * impedir que el navegador ejecute el submit nativo (que recarga index.html)
 * incluso si una inicialización posterior de la interfaz fallara.
 */
function showLoginError(message) {
    const errorBox = document.getElementById('login-error');
    const errorMessage = document.getElementById('login-error-message');
    if (!errorBox || !errorMessage) return;
    errorMessage.textContent = message;
    errorBox.classList.remove('hidden');
}

function clearLoginError() {
    const errorBox = document.getElementById('login-error');
    const errorMessage = document.getElementById('login-error-message');
    if (!errorBox || !errorMessage) return;
    errorMessage.textContent = '';
    errorBox.classList.add('hidden');
}

function setLoginLoading(isLoading, submitButton) {
    const normalContent = document.getElementById('login-submit-content');
    const loadingContent = document.getElementById('login-submit-loading');
    if (submitButton) submitButton.disabled = isLoading;
    normalContent?.classList.toggle('hidden', isLoading);
    loadingContent?.classList.toggle('hidden', !isLoading);
}

async function handleLocalLoginSubmit(event) {
    if (event.target?.id !== 'login-form') return;

    event.preventDefault();
    event.stopImmediatePropagation();

    const username = document.getElementById('username')?.value?.trim().toLowerCase() || '';
    const password = document.getElementById('password')?.value || '';
    const submitButton = event.target.querySelector('button[type="submit"]');

    if (!username || !password) {
        showLoginError('Por favor, ingresa tu usuario y contraseña.');
        return;
    }

    clearLoginError();
    setLoginLoading(true, submitButton);

    try {
        const response = await apiRequest('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
        const user = response.user;
        const role = user.role || 'empleado';
        setAuthSession({ username: user.username, role }, response.token);

        // El cambio visual ocurre antes de cualquier operación secundaria.
        showAuthenticatedApplication(role);
        if (role === 'admin') await refreshUsers();
        try {
            await pullSharedState({ initial: true });
            await pushSharedState({ force: true });
            startSharedStateSync();
        } catch (syncError) {
            // Un backend anterior o una caída temporal no debe impedir iniciar
            // sesión; el contenido local queda disponible y se reintentará.
            console.warn('La sincronización entre dispositivos no está disponible:', syncError.message);
            startSharedStateSync();
        }

        try {
            addAuditEntry(user.username, 'Inicio de sesión', 'sistema', 'Iniciar sesión', `Rol: ${getRoleLabel(role)}`);
        } catch (auditError) {
            console.error('No se pudo registrar la auditoría de inicio de sesión:', auditError);
        }

        event.target.reset();
        showToast('Sesión iniciada correctamente', 'success');
    } catch (error) {
        console.error('Error al iniciar la sesión:', error);
        let userMessage = error.message;
        if (error.code === 'BACKEND_UNAVAILABLE') {
            userMessage = 'Abra “Abrir Sistema Hospital.bat” o “Hospital Demo.exe” para iniciar el servicio. Luego index.html se conectará automáticamente.';
        } else if (error.code === 'INVALID_CREDENTIALS') {
            userMessage = 'Credenciales incorrectas o usuario inactivo. Verifique su usuario y contraseña.';
        } else if (error.code === 'ENDPOINT_NOT_FOUND') {
            userMessage = 'Endpoint de autenticación no encontrado en el servidor backend.';
        } else if (error.code === 'BACKEND_ERROR') {
            userMessage = error.message || 'Error interno del servidor backend.';
        }
        showLoginError(userMessage);
    } finally {
        setLoginLoading(false, submitButton);
    }
}

document.addEventListener('submit', handleLocalLoginSubmit, true);

// Guardar estado
function saveState() {
    saveToStorage('h_auth_token', state.authToken);
    saveToStorage('h_current_user', state.currentUser);
    saveToStorage('h_areas', state.areas);
    saveToStorage('h_fields', state.fields);
    saveToStorage('h_tickets', state.tickets);
    saveToStorage('h_visits', state.visits);
    saveToStorage('h_ingress', state.ingressLog);
    saveToStorage('h_counters', state.ticketCounters);
    saveToStorage('h_audit', state.auditLogs);
    saveToStorage('h_deletions', state.deletions);
    scheduleSharedStateSync();
}

function setAuthSession(user, token) {
    if (!user || !token) {
        console.error('[ERROR setAuthSession] Usuario o token vacíos');
        throw new Error('Usuario o token no válidos');
    }
    
    state.authToken = token;
    state.currentUser = user;

    const tokenSaved = saveToStorage('h_auth_token', state.authToken);
    const userSaved = saveToStorage('h_current_user', state.currentUser);
    const sessionSaved = saveToStorage(LOCAL_SESSION_KEY, {
        username: user.username,
        token,
        createdAt: new Date().toISOString()
    });
    if (!tokenSaved || !userSaved || !sessionSaved) {
        console.warn('La sesión solo estará disponible hasta recargar la página porque localStorage no está disponible.');
    }
}

function clearAuthSession() {
    stopSharedStateSync();
    state.authToken = '';
    state.currentUser = null;
    removeFromStorage('h_auth_token');
    removeFromStorage('h_current_user');
    removeFromStorage(LOCAL_SESSION_KEY);
}

function showAuthenticatedApplication(role) {
    const loginScreen = document.getElementById('login-screen');
    const appScreen = document.getElementById('app-screen');
    const isMobile = window.matchMedia('(max-width: 768px)').matches;

    if (!loginScreen || !appScreen) {
        throw new Error('No se encontraron las pantallas de autenticación y aplicación');
    }

    document.body.classList.add('user-authenticated');
    document.body.classList.remove('login-view');
    // En escritorio el panel mantiene su propio desplazamiento. En teléfono
    // el documento debe poder desplazarse con el gesto táctil.
    document.body.style.overflow = isMobile ? 'auto' : 'hidden';
    document.documentElement.style.overflow = isMobile ? 'auto' : 'hidden';
    window.scrollTo(0, 0);

    loginScreen.classList.remove('active');
    loginScreen.style.display = 'none';
    loginScreen.setAttribute('aria-hidden', 'true');

    appScreen.classList.add('active');
    appScreen.style.display = isMobile ? 'block' : 'flex';
    appScreen.setAttribute('aria-hidden', 'false');

    applyRolePermissions(role);
}

function showLoginApplication() {
    const loginScreen = document.getElementById('login-screen');
    const appScreen = document.getElementById('app-screen');

    document.body.classList.remove('user-authenticated');
    document.body.classList.add('login-view');
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
    window.scrollTo(0, 0);

    if (loginScreen) {
        loginScreen.classList.add('active');
        loginScreen.style.display = 'flex';
        loginScreen.setAttribute('aria-hidden', 'false');
    }

    if (appScreen) {
        appScreen.classList.remove('active');
        appScreen.style.display = 'none';
        appScreen.setAttribute('aria-hidden', 'true');
    }
}

function applyRolePermissions(role) {
    const roleSettings = {
        admin: { label: 'Administrador', showAdmin: true, showReception: false, showReceptionHidden: true, receptionView: false, tab: 'tab-generar' },
        recepcion: { label: 'Validación', showAdmin: false, showReception: true, showReceptionHidden: false, receptionView: true, tab: 'tab-bitacora' },
        empleado: { label: 'Registro', showAdmin: false, showReception: false, showReceptionHidden: true, receptionView: false, tab: 'tab-generar' }
    };
    const settings = roleSettings[role] || roleSettings.empleado;
    const roleElem = document.getElementById('current-user-role');

    if (roleElem) {
        roleElem.textContent = settings.label;
    } else {
        console.warn('[WARN applyRolePermissions] No se encontró elemento current-user-role');
    }

    const adminElements = document.querySelectorAll('.admin-only');
    const receptionElements = document.querySelectorAll('.reception-only');
    const receptionHiddenElements = document.querySelectorAll('.reception-hidden');
    const setVisible = (elements, visible, visibleDisplay) => elements.forEach(element => {
        element.style.display = visible ? (visibleDisplay || (element.tagName === 'BUTTON' ? 'inline-flex' : 'flex')) : 'none';
    });

    setVisible(adminElements, settings.showAdmin);
    setVisible(receptionElements, settings.showReception);
    setVisible(receptionHiddenElements, settings.showReceptionHidden, 'inline-flex');
    setReceptionLabels(settings.receptionView);
    setReceptionMenuOrder(settings.receptionView);
    switchTab(settings.tab);
}

function getRoleLabel(role) {
    const labels = {
        admin: 'Administrador',
        recepcion: 'Validación',
        empleado: 'Registro'
    };
    return labels[role] || labels.empleado;
}

async function restoreAuthSession() {
    const session = loadFromStorage(LOCAL_SESSION_KEY, null);
    const username = state.currentUser?.username?.toLowerCase();

    if (!state.authToken || !state.currentUser || !session ||
        session.token !== state.authToken || String(session.username || '').toLowerCase() !== username) {
        clearAuthSession();
        return;
    }

    try {
        const response = await apiRequest('/auth/me');
        const role = response.user.role || 'empleado';
        state.currentUser = response.user;
        showAuthenticatedApplication(role);
        if (role === 'admin') await refreshUsers();
        try {
            await pullSharedState({ initial: true });
            await pushSharedState({ force: true });
        } catch (syncError) {
            console.warn('No se pudo restaurar la sincronización entre dispositivos:', syncError.message);
        }
        startSharedStateSync();
    } catch (error) {
        console.error('No se pudo restaurar una sesión válida:', error);
        clearAuthSession();
    }
}

function addAuditEntry(user, action, module, operation, detail = '') {
    const entry = {
        id: Date.now(),
        user: user || 'Sistema',
        timestamp: new Date().toISOString(),
        action,
        module,
        operation,
        detail,
        ip: 'N/A'
    };
    state.auditLogs.unshift(entry);
    saveState();
    renderAuditTable();
}

function formatAuditDate(timestamp) {
    return new Date(timestamp).toLocaleString('es-GT', {
        dateStyle: 'short',
        timeStyle: 'short'
    });
}

function renderAuditTable() {
    const tbody = document.getElementById('audit-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    const auditFilterType = document.getElementById('audit-filter-type');
    const searchTerm = document.getElementById('audit-search') ? document.getElementById('audit-search').value.toLowerCase().trim() : '';
    const startDate = document.getElementById('audit-date-start') ? document.getElementById('audit-date-start').value : '';
    const endDate = document.getElementById('audit-date-end') ? document.getElementById('audit-date-end').value : '';
    const type = auditFilterType ? auditFilterType.value : 'all';

    let entries = [...state.auditLogs];

    if (type !== 'all') {
        entries = entries.filter(e => e.module === type || e.operation === type);
    }
    if (searchTerm) {
        entries = entries.filter(e =>
            e.user.toLowerCase().includes(searchTerm) ||
            e.action.toLowerCase().includes(searchTerm) ||
            e.detail.toLowerCase().includes(searchTerm) ||
            e.module.toLowerCase().includes(searchTerm) ||
            e.operation.toLowerCase().includes(searchTerm)
        );
    }
    if (startDate) {
        const start = new Date(startDate + 'T00:00:00');
        entries = entries.filter(e => new Date(e.timestamp) >= start);
    }
    if (endDate) {
        const end = new Date(endDate + 'T23:59:59');
        entries = entries.filter(e => new Date(e.timestamp) <= end);
    }

    entries.forEach(entry => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${formatAuditDate(entry.timestamp)}</td>
            <td><strong>${escapeHtml(entry.user)}</strong></td>
            <td>${escapeHtml(entry.operation)}</td>
            <td>${escapeHtml(entry.action)}</td>
            <td>${escapeHtml(entry.detail || '-')}</td>
        `;
        tbody.appendChild(tr);
    });
}

function initAuditFilters() {
    const auditFilterType = document.getElementById('audit-filter-type');
    const auditDateStart = document.getElementById('audit-date-start');
    const auditDateEnd = document.getElementById('audit-date-end');
    const auditSearch = document.getElementById('audit-search');

    [auditFilterType, auditDateStart, auditDateEnd, auditSearch].forEach(el => {
        if (el) el.addEventListener('input', renderAuditTable);
    });
}

// Inicialización
document.addEventListener('DOMContentLoaded', async () => {
    initAuth();
    initInstallableApp();
    initNavigation();

    // Los eventos del menú no dependen de la red. Registrarlos antes de
    // restaurar la sesión impide que una respuesta lenta del servidor deje
    // las pestañas sin acción.
    await restoreAuthSession();
    initForms();
    initPatientDischargeModal();
    renderAreasTable();
    renderRolesTable();
    renderAreasSelect();
    renderHistoryTable();
    renderVisitsHistory();
    renderPatientsDirectory();
    renderReportStats();
    renderAuditTable();
    initAuditFilters();

    // Filtros de historial globales
    const globalDateSelect = document.getElementById('global-date-mode');
    const customDateContainer = document.getElementById('custom-date-container');
    const specificMonthContainer = document.getElementById('specific-month-container');
    const globalMonthSelect = document.getElementById('global-month-select');
    const globalDateStart = document.getElementById('global-date-start');
    const globalDateEnd = document.getElementById('global-date-end');

    const updateFilters = () => {
        renderHistoryTable();
        renderVisitsHistory();
    };

    if (globalDateSelect) {
        globalDateSelect.addEventListener('change', (e) => {
            if (e.target.value === 'custom') {
                if (customDateContainer) {
                    customDateContainer.classList.remove('hidden');
                    customDateContainer.classList.add('visible');
                    customDateContainer.style.setProperty('display', 'flex', 'important');
                }
            } else {
                if (customDateContainer) {
                    customDateContainer.classList.remove('visible');
                    customDateContainer.style.removeProperty('display');
                    setTimeout(() => {
                        if (globalDateSelect.value !== 'custom') {
                            customDateContainer.classList.add('hidden');
                        }
                    }, 400);
                    if (globalDateStart) { if (globalDateStart._flatpickr) globalDateStart._flatpickr.clear(); else globalDateStart.value = ''; }
                    if (globalDateEnd) { if (globalDateEnd._flatpickr) globalDateEnd._flatpickr.clear(); else globalDateEnd.value = ''; }
                }
            }

            if (e.target.value === 'month') {
                if (specificMonthContainer) specificMonthContainer.style.display = 'flex';
            } else {
                if (specificMonthContainer) specificMonthContainer.style.display = 'none';
            }
            updateFilters();
        });
    }

    if (globalMonthSelect) globalMonthSelect.addEventListener('change', updateFilters);

    if (globalDateStart) globalDateStart.addEventListener('change', updateFilters);
    if (globalDateEnd) globalDateEnd.addEventListener('change', updateFilters);

    // Búsqueda global
    const searchHistory = document.getElementById('search-history');
    if (searchHistory) {
        searchHistory.addEventListener('input', () => {
            renderHistoryTable();
            renderVisitsHistory();
        });
    }

    // Filtro de historial
    const filterArea = document.getElementById('filter-area');
    if (filterArea) {
        filterArea.addEventListener('change', () => {
            renderHistoryTable();
        });
    }

    // Cerrar modales y dropdowns al hacer clic fuera
    document.addEventListener('click', event => {
        if (!event.target.matches('.dropbtn') && !event.target.matches('.dropbtn *')) {
            closeDropdowns();
        }
    });

    // Modal close listeners
    const closeModalBtns = document.querySelectorAll('[data-modal-close]');
    closeModalBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const modal = btn.closest('.modal');
            if (modal) {
                modal.classList.remove('active');
            }
        });
    });

    // Botón Imprimir Ticket individual en modal de detalles
    const btnPrintSingleTicket = document.getElementById('btn-print-single-ticket');
    if (btnPrintSingleTicket) {
        btnPrintSingleTicket.addEventListener('click', () => {
            if (activeDetailTicket) {
                printTickets([activeDetailTicket]);
            } else {
                showToast("No se ha seleccionado ningún ticket para imprimir.", "warning");
            }
        });
    }

    // Inicializar Flatpickr
    if (typeof flatpickr !== 'undefined') {
        flatpickr('.date-picker', {
            locale: 'es',
            dateFormat: 'Y-m-d',
            altInput: true,
            altFormat: "j \\de F, Y",
            allowInput: false
        });
    }
});

function setReceptionLabels(isReception) {
    const tabLabel = document.getElementById('reception-tab-label');
    const tabTitle = document.getElementById('reception-tab-title');
    if (tabLabel) tabLabel.textContent = isReception ? 'Ingreso' : 'Bitácora';
    if (tabTitle) tabTitle.textContent = isReception ? 'Ingreso de Visitantes' : 'Bitácora de Ingresos';
}

function setReceptionMenuOrder(isReception) {
    const nav = document.querySelector('.nav-links');
    const receptionTab = nav?.querySelector('[data-tab="tab-bitacora"]');
    const auditTab = nav?.querySelector('[data-tab="tab-auditoria"]');
    if (!nav || !receptionTab) return;

    if (isReception) {
        nav.prepend(receptionTab);
    } else if (auditTab) {
        nav.insertBefore(receptionTab, auditTab);
    }
}

// ============================================================
// AUTENTICACIÓN Y SESIÓN
// ============================================================
// Este bloque se encarga de:
// 1) mostrar/ocultar login vs aplicación principal
// 2) validar credenciales con el backend
// 3) guardar el token y el usuario actual en localStorage
// 4) restaurar la sesión al recargar la página
// 5) aplicar permisos según el rol del usuario
let authInitialized = false;

function initPasswordVisibilityToggles() {
    document.querySelectorAll('[data-password-toggle]').forEach(toggle => {
        if (toggle.dataset.initialized === 'true') return;
        toggle.dataset.initialized = 'true';

        toggle.addEventListener('click', () => {
            const passwordInput = document.getElementById(toggle.getAttribute('aria-controls'));
            if (!passwordInput) return;

            const isVisible = passwordInput.type === 'password';
            passwordInput.type = isVisible ? 'text' : 'password';
            toggle.classList.toggle('is-password-visible', isVisible);
            toggle.setAttribute('aria-pressed', String(isVisible));

            const label = isVisible ? 'Ocultar contraseña' : 'Mostrar contraseña';
            toggle.setAttribute('aria-label', label);
            toggle.setAttribute('title', label);
            passwordInput.focus();
        });
    });
}

function initAuth() {
    if (authInitialized) return;
    authInitialized = true;

    initPasswordVisibilityToggles();

    const btnLogout = document.getElementById('btn-logout');

    // El manejo del envío de login se realiza de forma centralizada y segura
    // en handleLocalLoginSubmit (con autenticación JWT en el backend).

    const logout = () => {
        if (state.currentUser) {
            addAuditEntry(state.currentUser.username, 'Cierre de sesión', 'sistema', 'Cerrar sesión');
        }
        clearAuthSession();
        showLoginApplication();
    };
    if (btnLogout) btnLogout.addEventListener('click', logout);
}

// Los scripts con `defer` pueden ejecutarse cuando el documento ya está
// listo. Registrar aquí el listener evita que el formulario haga un submit
// nativo si se pierde el evento DOMContentLoaded.
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAuth, { once: true });
} else {
    initAuth();
}

// ============================================================
// NAVEGACIÓN DE LA INTERFAZ
// ============================================================
// La navegación no es un router tradicional; convierte principalmente la
// vista de pestañas en la aplicación. Cada item del menú tiene un
// data-tab y aquí se activa la sección correspondiente.
function initNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            if (item.style.display === 'none') return; // Prevents hidden clicks

            // Update active link
            navItems.forEach(nav => nav.classList.remove('active'));
            item.classList.add('active');

            // Switch tab
            const target = item.getAttribute('data-tab');
            switchTab(target);

            // En teléfono el panel lateral se cierra después de elegir una vista.
            if (window.matchMedia('(max-width: 768px)').matches) {
                document.getElementById('app-screen')?.classList.remove('mobile-menu-open');
            }
        });
    });

    // Único botón hamburguesa del sistema
    const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
    const btnMobileMenu = document.getElementById('btn-mobile-menu');
    const mobileMenuBackdrop = document.getElementById('mobile-menu-backdrop');
    const appScreen = document.getElementById('app-screen');
    const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;

    function applySidebarState(isCollapsed) {
        if (!appScreen) return;
        if (isMobileViewport()) {
            appScreen.classList.toggle('mobile-menu-open', !isCollapsed);
            btnMobileMenu?.setAttribute('aria-expanded', String(!isCollapsed));
            return;
        }

        if (isCollapsed) {
            appScreen.classList.add('sidebar-collapsed');
            if (btnToggleSidebar) {
                btnToggleSidebar.setAttribute('aria-label', 'Expandir menú');
                btnToggleSidebar.setAttribute('title', 'Expandir menú');
            }
        } else {
            appScreen.classList.remove('sidebar-collapsed');
            if (btnToggleSidebar) {
                btnToggleSidebar.setAttribute('aria-label', 'Contraer menú');
                btnToggleSidebar.setAttribute('title', 'Contraer menú');
            }
        }
        saveToStorage('h_sidebar_collapsed', isCollapsed);
    }

    if (appScreen && btnToggleSidebar) {
        const savedCollapsed = loadFromStorage('h_sidebar_collapsed', false);
        applySidebarState(isMobileViewport() ? true : savedCollapsed);

        btnToggleSidebar.addEventListener('click', () => {
            if (isMobileViewport()) {
                applySidebarState(true);
                return;
            }
            const currentlyCollapsed = appScreen.classList.contains('sidebar-collapsed');
            applySidebarState(!currentlyCollapsed);
        });

        btnMobileMenu?.addEventListener('click', () => applySidebarState(false));
        mobileMenuBackdrop?.addEventListener('click', () => applySidebarState(true));

        window.addEventListener('resize', () => {
            if (!isMobileViewport()) {
                appScreen.classList.remove('mobile-menu-open');
            }
        });

        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && isMobileViewport()) applySidebarState(true);
        });
    }
}

function switchTab(tabId) {
    const adminTabs = ['tab-auditoria', 'tab-areas', 'tab-campos'];
    const receptionTabs = ['tab-bitacora'];
    const receptionHiddenTabs = ['tab-generar', 'tab-pacientes'];
    const currentRole = state.currentUser ? state.currentUser.role : null;

    if (adminTabs.includes(tabId) && currentRole !== 'admin') {
        tabId = 'tab-generar';
    }
    if (receptionTabs.includes(tabId) && currentRole !== 'recepcion' && currentRole !== 'admin') {
        tabId = 'tab-generar';
    }
    if (receptionHiddenTabs.includes(tabId) && currentRole === 'recepcion') {
        tabId = 'tab-bitacora';
    }

    document.querySelectorAll('.nav-item').forEach(nav => {
        if (nav.dataset.tab === tabId) {
            nav.classList.add('active');
        } else {
            nav.classList.remove('active');
        }
    });

    document.querySelectorAll('.tab-content').forEach(tab => {
        tab.classList.toggle('active', tab.id === tabId);
    });

    if (tabId === 'tab-bitacora') {
        setTimeout(() => document.getElementById('qrScannerInput')?.focus(), 0);
        renderMobileAccessUrl();
    }

    if (tabId === 'tab-reportes') {
        renderReportStats();
        renderHistoryTable();
        renderVisitsHistory();
    }

    if (tabId === 'tab-pacientes') {
        renderPatientsDirectory();
    }

    // Al entrar en una sección, obtener los cambios de otros equipos sin
    // depender de que el navegador móvil mantenga activo su temporizador.
    if (state.authToken && state.currentUser) {
        synchronizeSharedState().catch(error => console.warn('No se pudo actualizar el estado compartido:', error.message));
    }
}

// Muestra una dirección directa para que recepción abra esta misma instancia
// desde un teléfono conectado a la misma red Wi-Fi.
async function renderMobileAccessUrl() {
    const container = document.getElementById('mobile-access-url');
    if (!container) return;

    // Este enlace solo sirve para abrir el sistema desde otro equipo. En un
    // teléfono ya conectado no aporta nada y ocupa espacio en Recepción.
    if (window.matchMedia('(max-width: 768px)').matches) {
        container.classList.add('hidden');
        return;
    }

    try {
        const status = await apiRequest('/status');
        const mobileUrl = status.mobileUrls?.[0];
        if (!mobileUrl) {
            container.classList.add('hidden');
            return;
        }

        container.textContent = `En el teléfono, conectado a la misma red Wi-Fi, abra: ${mobileUrl}`;
        container.classList.remove('hidden');
    } catch (error) {
        // La dirección es una ayuda opcional; no debe bloquear el escáner.
        container.classList.add('hidden');
    }
}

// ============================================================
// LÓGICA PRINCIPAL DE FORMULARIOS Y TICKETS
// ============================================================
// Aquí se enlazan los eventos de los formularios del panel principal:
// - creación de áreas
// - registro de usuarios
// - agregar visitantes
// - generación de tickets QR y validaciones de negocio
// - actualización de listas y render de historia
function initForms() {
    // Formularios de Admin
    const areaForm = document.getElementById('area-form');
    if (areaForm) {
        areaForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const name = document.getElementById('area-name').value.trim();
            const code = document.getElementById('area-code').value.trim().toUpperCase();
            const allowedSex = document.getElementById('area-allowed-sex')?.value || 'any';

            state.areas.push({ id: Date.now(), name, code, allowedSex, updatedAt: new Date().toISOString() });
            saveState();
            addAuditEntry(state.currentUser?.username, `Área creada: ${name}`, 'paciente', 'Crear', `Código ${code}; ${getAreaAllowedSexLabel(allowedSex)}`);
            renderAreasTable();
            renderAreasSelect();
            e.target.reset();
        });
    }

    const createUserForm = document.getElementById('create-user-form');
    if (createUserForm) {
        createUserForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const usernameInput = document.getElementById('new-username');
            const passwordInput = document.getElementById('new-password');
            const roleSelect = document.getElementById('new-user-role');
            const submitBtn = createUserForm.querySelector('button[type="submit"]');
            
            const username = usernameInput?.value?.toLowerCase()?.trim() || '';
            const password = passwordInput?.value || '';
            const role = roleSelect?.value || 'empleado';

            // Validaciones
            if (!username || !password) {
                showToast('Debe completar usuario y contraseña.', 'warning');
                return;
            }

            if (username.length < 3) {
                showToast('El usuario debe tener al menos 3 caracteres.', 'warning');
                return;
            }

            if (password.length < 8) {
                showToast('La contraseña debe tener al menos 8 caracteres.', 'warning');
                return;
            }

            if (state.currentUser?.role !== 'admin') {
                showToast('No tiene permisos para crear usuarios.', 'error');
                return;
            }

            try {
                if (submitBtn) submitBtn.disabled = true;
                await apiRequest('/auth/users', { method: 'POST', body: JSON.stringify({ username, password, role }) });
                showToast('Usuario creado con éxito.', 'success');
                createUserForm.reset();
                await refreshUsers();
            } catch (error) {
                showToast(error.message, 'error');
            } finally {
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }

    // Dynamic Visitors
    const btnAddVisitor = document.getElementById('btn-add-visitor');
    if (btnAddVisitor) {
        btnAddVisitor.addEventListener('click', () => {
            const container = document.getElementById('visitors-container');
            // REGLA ESTRICTA: máximo 2 visitantes por paciente
            if (container.children.length >= 2) {
                showToast("Cada paciente puede tener un máximo de 2 visitantes.", "warning");
                return;
            }
            const entry = document.createElement('div');
            entry.className = 'visitor-entry form-grid';
            entry.style.marginBottom = '1rem';
            entry.style.position = 'relative';
            entry.innerHTML = `
                <div class="input-group">
                    <label>Nombre</label>
                    <div class="input-wrapper">
                        <i class="fa-solid fa-user" aria-hidden="true"></i>
                        <input type="text" class="visitor-name" required placeholder="Ej: Juan" data-qr-field="name">
                    </div>
                </div>
                <div class="input-group">
                    <label>Apellido</label>
                    <div class="input-wrapper">
                        <i class="fa-solid fa-user" aria-hidden="true"></i>
                        <input type="text" class="visitor-lastname" required placeholder="Ej: Pérez" data-qr-field="lastname">
                    </div>
                </div>
                <div class="input-group">
                    <label>Documento DPI <span class="field-scan-hint"><i class="fa-solid fa-qrcode" aria-hidden="true"></i> Escaneable</span></label>
                    <div class="input-wrapper" style="position: relative;">
                        <i class="fa-solid fa-id-card" aria-hidden="true"></i>
                        <input type="text" class="visitor-dpi" required pattern="[0-9]{13}" maxlength="13" inputmode="numeric" placeholder="13 dígitos o escanea tu DPI" data-qr-field="dpi" autocomplete="off" title="Puedes escanear tu DPI directamente aquí">
                        <i class="fa-solid fa-qrcode dpi-scan-mark" aria-hidden="true"></i>
                    </div>
                </div>
                <div class="input-group">
                    <label>Teléfono</label>
                    <div class="input-wrapper">
                        <i class="fa-solid fa-phone" aria-hidden="true"></i>
                        <input type="tel" class="visitor-phone" pattern="[0-9]{8}" maxlength="8" inputmode="numeric" placeholder="8 dígitos numéricos" data-qr-field="phone">
                    </div>
                </div>
                <button type="button" class="remove-visitor-btn" aria-label="Eliminar visitante"><i class="fa-solid fa-xmark"></i></button>
            `;
            container.appendChild(entry);
            
            entry.querySelector('.remove-visitor-btn').addEventListener('click', function() {
                container.removeChild(entry);
            });
            
            // Allow numbers only for inputs
            const newDpi = entry.querySelector('.visitor-dpi');
            const newPhone = entry.querySelector('.visitor-phone');
            attachStrictNumericValidation(newDpi, 13);
            attachStrictNumericValidation(newPhone, 8);
        });
    }

    // Formulario de Ticket
    const ticketForm = document.getElementById('ticket-form');
    if (ticketForm) {
        ticketForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            await generateTicket();
        });
    }

    // Formulario de Añadir Paciente (Nueva Pestaña)
    const tabAddPatientForm = document.getElementById('tab-add-patient-form');
    if (tabAddPatientForm) {
        tabAddPatientForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const nameField = document.getElementById('tab-new-patient-name');
            const nameInput = nameField.value.trim();
            const areaSelect = document.getElementById('tab-new-patient-area');
            const areaId = parseInt(areaSelect.value);
            const bedInput = document.getElementById('tab-new-patient-bed');
            const sexField = document.getElementById('tab-new-patient-sex');
            const patientSex = sexField?.value || '';

            const formError = document.getElementById('tab-patient-form-error');
            const showFormError = (message, field) => {
                if (formError) {
                    formError.textContent = message;
                    formError.classList.remove('hidden');
                }
                if (field) {
                    field.setAttribute('aria-invalid', 'true');
                    field.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    field.focus({ preventScroll: true });
                }
            };
            const clearFormError = () => {
                if (formError) {
                    formError.textContent = '';
                    formError.classList.add('hidden');
                }
                nameField.removeAttribute('aria-invalid');
                areaSelect.removeAttribute('aria-invalid');
                sexField?.removeAttribute('aria-invalid');
            };

            clearFormError();
            if (!nameInput) {
                showFormError('Ingrese el nombre completo del paciente.', nameField);
                return;
            }

            if (!['male', 'female'].includes(patientSex)) {
                showFormError('Seleccione el sexo del paciente para asignar un área.', sexField);
                return;
            }

            const area = state.areas.find(a => a.id === areaId);
            if (!area) {
                showFormError('Seleccione un área válida para el paciente.', areaSelect);
                return;
            }

            if (!canAssignPatientToArea(patientSex, area)) {
                showFormError(`No se puede registrar a un paciente ${getPatientSexLabel({ sex: patientSex }).toLowerCase()} en ${area.name}: esta área permite ${getAreaAllowedSexLabel(area).toLowerCase()}.`, areaSelect);
                return;
            }

            // Incrementar contador para esta área
            if (!state.ticketCounters[area.code]) {
                state.ticketCounters[area.code] = 0;
            }
            state.ticketCounters[area.code]++;

            const count = state.ticketCounters[area.code].toString().padStart(3, '0');
            const patientCode = `PAC-${area.code}-${count}`;
            const now = new Date();

            const newPatient = {
                id: Date.now(),
                code: patientCode,
                patientName: nameInput,
                type: 'patient',
                patientTicketId: null,
                areaId: area.id,
                areaName: area.name,
                bedNumber: bedInput?.value.trim() || '',
                sex: patientSex,
                admissionStatus: 'admitted',
                admittedAt: now.toISOString(),
                dischargedAt: null,
                dischargedBy: null,
                dischargeNote: '',
                dischargeMethod: null,
                scheduledDischargeAt: null,
                scheduledDischargeBy: null,
                scheduledDischargeCreatedAt: null,
                scheduledDischargeNote: '',
                scheduledDischargeStatus: null,
                scheduledDischargeCompletedAt: null,
                dynamicData: [],
                timestamp: now.toISOString(),
                updatedAt: now.toISOString(),
                generatedBy: state.currentUser ? state.currentUser.username : null
            };

            state.tickets.push(newPatient);
            saveState();
            addAuditEntry(state.currentUser?.username, `Paciente registrado: ${nameInput}`, 'paciente', 'Crear', `Área: ${area.name}; Sexo: ${getPatientSexLabel(newPatient)}`);

            showToast("Paciente registrado con éxito.", "success");
            tabAddPatientForm.reset();

            // Refresh UI
            renderHistoryTable();
            renderPatientsDirectory();
            renderReportStats();
            if (typeof updatePatientList === 'function') updatePatientList();

            // Opcional: Cambiar de vuelta a la pestaña de registro
            const tabGenerar = document.querySelector('[data-target=\'tab-generar\']');
            if(tabGenerar) tabGenerar.click();
        });
    }

    // Lógica para Tipo de Ingreso
    const patientAreaSelect = document.getElementById('patient-area');

    if (patientAreaSelect) {
        patientAreaSelect.addEventListener('change', (e) => {
            updatePatientList();
        });
    }

    // Buscador de pacientes en destino
    const searchPatientInput = document.getElementById('search-patient');
    if (searchPatientInput) {
        searchPatientInput.addEventListener('input', () => {
            updatePatientList();
        });
    }

    const patientDirectorySearch = document.getElementById('patient-directory-search');
    if (patientDirectorySearch) {
        patientDirectorySearch.addEventListener('input', renderPatientsDirectory);
    }

    const showDischargedPatients = document.getElementById('show-discharged-patients');
    if (showDischargedPatients) {
        showDischargedPatients.addEventListener('change', updatePatientList);
    }

    // Inputs numericos del primer visitante
    const firstContainer = document.getElementById('visitors-container');
    if (firstContainer) {
        const firstDpi = firstContainer.querySelector('.visitor-dpi');
        const firstPhone = firstContainer.querySelector('.visitor-phone');
        attachStrictNumericValidation(firstDpi, 13);
        attachStrictNumericValidation(firstPhone, 8);
    }
}

function normalizeSearchText(value) {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function getAreaAllowedSex(area) {
    if (['male', 'female', 'any'].includes(area?.allowedSex)) return area.allowedSex;

    // Las instalaciones anteriores no tenían esta configuración. Se
    // conservan las reglas ya implícitas en los nombres y códigos existentes.
    const name = normalizeSearchText(area?.name);
    const code = String(area?.code || '').toUpperCase().trim();
    if (code === 'CH' || code === 'MED' || /hombres|hombre|masculin/.test(name)) return 'male';
    if (code === 'CM' || /mujeres|mujer|femenin/.test(name)) return 'female';
    return 'any';
}

function getAreaAllowedSexLabel(areaOrSex) {
    const allowedSex = typeof areaOrSex === 'string' ? areaOrSex : getAreaAllowedSex(areaOrSex);
    if (allowedSex === 'male') return 'Solo hombres';
    if (allowedSex === 'female') return 'Solo mujeres';
    return 'Hombres y mujeres';
}

function getAreaAllowedSexBadge(area) {
    const allowedSex = getAreaAllowedSex(area);
    const icon = allowedSex === 'male' ? 'fa-mars' : allowedSex === 'female' ? 'fa-venus' : 'fa-venus-mars';
    return `<span class="area-admission-badge is-${allowedSex}"><i class="fa-solid ${icon}" aria-hidden="true"></i>${getAreaAllowedSexLabel(allowedSex)}</span>`;
}

function getPatientSex(patient) {
    return patient?.sex === 'male' || patient?.sex === 'female' ? patient.sex : '';
}

function getPatientSexLabel(patient) {
    if (getPatientSex(patient) === 'male') return 'Hombre';
    if (getPatientSex(patient) === 'female') return 'Mujer';
    return 'Sin registro';
}

function canAssignPatientToArea(patientSex, area) {
    const allowedSex = getAreaAllowedSex(area);
    return allowedSex === 'any' || patientSex === allowedSex;
}

function isPatientDischarged(patient) {
    return patient?.admissionStatus === 'discharged';
}

function getScheduledDischargeDate(patient) {
    if (patient?.scheduledDischargeStatus !== 'scheduled') return null;
    const timestamp = Date.parse(patient.scheduledDischargeAt || '');
    return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function isPatientDischargeScheduled(patient) {
    return !isPatientDischarged(patient) && Boolean(getScheduledDischargeDate(patient));
}

function getPatientStatusLabel(patient) {
    if (isPatientDischarged(patient)) return 'Egresado';
    if (isPatientDischargeScheduled(patient)) return 'Egreso programado';
    return 'Hospitalizado';
}

function getPatientStatusBadge(patient) {
    const isDischarged = isPatientDischarged(patient);
    const isScheduled = isPatientDischargeScheduled(patient);
    const icon = isDischarged
        ? 'fa-person-walking-arrow-right'
        : isScheduled
            ? 'fa-calendar-check'
            : 'fa-bed-pulse';
    const badgeClass = isDischarged ? 'is-discharged' : isScheduled ? 'is-scheduled' : 'is-admitted';
    return `<span class="patient-status-badge ${badgeClass}"><i class="fa-solid ${icon}" aria-hidden="true"></i>${getPatientStatusLabel(patient)}</span>`;
}

function formatPatientDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Sin fecha disponible' : date.toLocaleString('es-GT');
}

function getPatientStatusDetail(patient) {
    if (isPatientDischarged(patient) && patient.dischargedAt) {
        return `<small class="patient-status-detail">${escapeHtml(`Egreso: ${formatPatientDate(patient.dischargedAt)}`)}</small>`;
    }
    const scheduledDate = getScheduledDischargeDate(patient);
    if (scheduledDate) {
        return `<small class="patient-status-detail">${escapeHtml(`Programado: ${formatPatientDate(scheduledDate)}`)}</small>`;
    }
    return '';
}

function renderPatientsDirectory() {
    const tbody = document.getElementById('patient-directory-body');
    if (!tbody) return;

    const searchInput = document.getElementById('patient-directory-search');
    const searchTerm = normalizeSearchText(searchInput?.value);
    const patients = state.tickets
        .filter(ticket => ticket.type === 'patient')
        .filter(ticket => {
            if (!searchTerm) return true;
            const searchable = [ticket.patientName, ticket.code, ticket.areaName, getPatientSexLabel(ticket)]
                .map(normalizeSearchText)
                .join(' ');
            return searchable.includes(searchTerm);
        })
        .reverse();

    tbody.innerHTML = '';
    if (patients.length === 0) {
        const message = searchTerm
            ? 'No se encontraron pacientes con esa búsqueda.'
            : 'Aún no hay pacientes registrados.';
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color: var(--text-muted);">${message}</td></tr>`;
        return;
    }

    patients.forEach(patient => {
        const isDischarged = isPatientDischarged(patient);
        const isScheduled = isPatientDischargeScheduled(patient);
        const statusDetail = getPatientStatusDetail(patient);
        const actionLabel = isDischarged ? 'Reingresar' : isScheduled ? 'Modificar egreso' : 'Gestionar egreso';
        const actionIcon = isDischarged ? 'fa-arrow-rotate-left' : isScheduled ? 'fa-pen-to-square' : 'fa-person-walking-arrow-right';
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${escapeHtml(patient.code || '-')}</strong></td>
            <td>${escapeHtml(patient.patientName || '-')}</td>
            <td>${escapeHtml(getPatientSexLabel(patient))}</td>
            <td>${escapeHtml(patient.areaName || 'Sin área')}</td>
            <td>${getPatientStatusBadge(patient)}${statusDetail}</td>
            <td>${formatPatientDate(patient.timestamp)}</td>
            <td class="align-right">
                <button type="button" class="btn ${isDischarged ? 'btn-outline' : 'btn-danger'} btn-small patient-status-action" onclick="togglePatientDischarge('${patient.id}', this)">
                    <i class="fa-solid ${actionIcon}" aria-hidden="true"></i>
                    ${actionLabel}
                </button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function updatePatientList() {
    const areaSelect = document.getElementById('patient-area');
    const searchPatientInput = document.getElementById('search-patient');
    if (!areaSelect) return;

    const areaId = parseInt(areaSelect.value);
    const patientListDiv = document.getElementById('patient-list');
    const searchTerm = searchPatientInput ? searchPatientInput.value.toLowerCase().trim() : '';
    const showDischarged = Boolean(document.getElementById('show-discharged-patients')?.checked);

    if (!areaId) {
        patientListDiv.innerHTML = '<p style="font-size: 0.85rem; color: var(--text-muted);">Seleccione un área primero para ver los pacientes.</p>';
        if (searchPatientInput) searchPatientInput.value = '';
        return;
    }

    // Los pacientes egresados no son seleccionables para nuevas visitas. Se
    // pueden mostrar a propósito para confirmar su estado antes de atender.
    let patientsInArea = state.tickets.filter(t => t.areaId === areaId && t.type !== 'visitor');
    if (!showDischarged) {
        patientsInArea = patientsInArea.filter(patient => !isPatientDischarged(patient));
    }

    // Aplicar filtro de búsqueda si existe
    if (searchTerm) {
        patientsInArea = patientsInArea.filter(p =>
            p.patientName.toLowerCase().includes(searchTerm) ||
            p.code.toLowerCase().includes(searchTerm)
        );
    }

    if (patientsInArea.length === 0) {
        const message = showDischarged
            ? (searchTerm ? 'No hay pacientes que coincidan con la búsqueda.' : 'No hay pacientes registrados en esta área.')
            : (searchTerm ? 'No hay pacientes hospitalizados que coincidan con la búsqueda.' : 'No hay pacientes hospitalizados en esta área. Active «Mostrar pacientes egresados» para consultarlos.');
        patientListDiv.innerHTML = `<p style="font-size: 0.85rem; color: var(--text-muted);">${message}</p>`;
        return;
    }

    patientListDiv.innerHTML = '';
    const todayStr = new Date().toDateString();
    const MAX_VISITS_DAILY = 2; // REGLA ORIGINAL: máximo 2 visitantes por paciente al día

    patientsInArea.forEach(patient => {
        const isDischarged = isPatientDischarged(patient);
        const patientStatusDetail = getPatientStatusDetail(patient);
        // Contar visitas actuales de este paciente en el día de HOY (comparación segura de IDs)
        const visitorCount = state.visits.filter(v => 
            String(v.patientTicketId) === String(patient.id) && 
            new Date(v.timestamp).toDateString() === todayStr
        ).length;

        const isLimitReached = visitorCount >= MAX_VISITORS_PER_PATIENT;
        const isVisitUnavailable = isLimitReached || isDischarged;
        let badgeClass = 'badge-0';
        let statusClass = 'status-0';
        let visitorsText = '0 visitantes';

        if (visitorCount === 1) {
            badgeClass = 'badge-1';
            statusClass = 'status-1';
            visitorsText = '1 visitante';
        } else if (isLimitReached) {
            badgeClass = 'badge-2';
            statusClass = 'status-2';
            visitorsText = `${visitorCount} visitantes (Límite alcanzado)`;
        }

        const card = document.createElement('div');
        card.className = `patient-card ${statusClass}${isDischarged ? ' patient-discharged' : ''}`;

        // Nunca inventar la cama: los registros antiguos que no la tengan se
        // muestran como pendientes de asignación.
        const bedNum = patient.bedNumber || 'Sin asignar';

        card.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: flex-start; width: 100%;">
                <div style="flex: 1;">
                    <div style="font-weight: 700; color: var(--text-dark);">${escapeHtml(patient.patientName)}</div>
                    <div style="font-size: 0.8rem; color: var(--text-muted); display: flex; gap: 0.5rem; align-items: center;">
                        <span style="background: var(--bg-dark); padding: 2px 6px; border-radius: 4px;">Cama: ${bedNum}</span>
                        <span>•</span>
                        <span>${escapeHtml(getPatientSexLabel(patient))}</span>
                        <span>•</span>
                        <span>${escapeHtml(patient.code)}</span>
                    </div>
                    <div style="margin-top: 0.45rem;">${getPatientStatusBadge(patient)}${patientStatusDetail}</div>
                </div>
                <div class="dropdown" style="margin-left: 0.5rem;">
                    <button class="dropbtn" onclick="event.stopPropagation(); toggleDropdown(this)" style="background: none; border: none; padding: 4px; color: var(--text-muted); cursor: pointer;">
                        <i class="fa-solid fa-ellipsis"></i>
                    </button>
                    <div class="dropdown-content" style="right: 0; left: auto;">
                        ${!isVisitUnavailable ? `<button onclick="event.stopPropagation(); selectPatientForVisit('${patient.id}')"><i class="fa-solid fa-user-plus"></i> Visitante</button>` : ''}
                        <button onclick="event.stopPropagation(); viewTicket(${patient.id})"><i class="fa-solid fa-clock-rotate-left"></i> Historial</button>
                    </div>
                </div>
            </div>
            <div style="margin-top: 0.8rem; display: flex; justify-content: space-between; align-items: center;">
                <div class="visitor-badge ${isDischarged ? 'badge-discharged' : badgeClass}">${isDischarged ? 'No disponible para visita' : visitorsText}</div>
                <input type="radio" name="selected_patient" value="${patient.id}" ${isVisitUnavailable ? 'disabled' : ''} style="accent-color: var(--primary-color);">
            </div>
        `;

        if (!isVisitUnavailable) {
            card.addEventListener('click', () => {
                document.querySelectorAll('.patient-card').forEach(c => c.classList.remove('selected'));
                card.classList.add('selected');
                const radio = card.querySelector('input');
                if (radio) radio.checked = true;
            });
        }

        patientListDiv.appendChild(card);
    });
}

// Constante global de límites (usada también en generateTicket)
const MAX_VISITORS_PER_PATIENT = 2;
const MAX_PATIENTS_PER_REGISTRATION = 2;

// Función global para seleccionar paciente desde el menú
window.selectPatientForVisit = function (patientId) {
    const card = document.querySelector(`.patient-card input[value="${patientId}"]`)?.closest('.patient-card');
    if (card) card.click();
    showToast("Paciente seleccionado para visita");
};

function getPatientForDischarge(patientId = activePatientDischargeId) {
    return state.tickets.find(ticket => ticket.type === 'patient' && String(ticket.id) === String(patientId));
}

function formatDateTimeLocal(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = number => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function clearPatientDischargeSchedule(patient) {
    patient.scheduledDischargeAt = null;
    patient.scheduledDischargeBy = null;
    patient.scheduledDischargeCreatedAt = null;
    patient.scheduledDischargeNote = '';
    patient.scheduledDischargeStatus = null;
    patient.scheduledDischargeCompletedAt = null;
    delete patient.scheduledDischargeCancelledAt;
    delete patient.scheduledDischargeCancelledBy;
}

function renderPatientDischargeSummary(patient) {
    const summary = document.getElementById('patient-discharge-summary');
    if (!summary || !patient) return;

    const values = [
        ['Paciente', patient.patientName || 'Sin nombre'],
        ['Código', patient.code || 'Sin código'],
        ['Área', patient.areaName || 'Sin área'],
        ['Cama', patient.bedNumber || 'Sin asignar'],
        ['Estado actual', getPatientStatusLabel(patient)],
        ['Ingreso', formatPatientDate(patient.admittedAt || patient.timestamp)]
    ];
    summary.innerHTML = values.map(([label, value]) => `
        <div class="discharge-summary-item">
            <span>${escapeHtml(label)}</span>
            <strong>${escapeHtml(value)}</strong>
        </div>
    `).join('');
}

function clearPatientDischargeFormError() {
    const error = document.getElementById('patient-discharge-form-error');
    const scheduleInput = document.getElementById('scheduled-discharge-at');
    const confirmedInput = document.getElementById('patient-discharge-confirmed');
    if (error) {
        error.textContent = '';
        error.classList.add('hidden');
    }
    scheduleInput?.removeAttribute('aria-invalid');
    confirmedInput?.removeAttribute('aria-invalid');
}

function showPatientDischargeFormError(message, field) {
    const error = document.getElementById('patient-discharge-form-error');
    if (error) {
        error.textContent = message;
        error.classList.remove('hidden');
    }
    if (field) {
        field.setAttribute('aria-invalid', 'true');
        field.focus({ preventScroll: true });
    }
}

function updatePatientDischargeModeControls() {
    const modal = document.getElementById('patient-discharge-modal');
    const form = document.getElementById('patient-discharge-form');
    const scheduledFields = document.getElementById('scheduled-discharge-fields');
    const scheduleInput = document.getElementById('scheduled-discharge-at');
    const impact = document.getElementById('patient-discharge-impact');
    const submitButton = document.getElementById('btn-confirm-patient-discharge');
    const cancelScheduledButton = document.getElementById('btn-cancel-scheduled-discharge');
    if (!modal || !form || !scheduledFields || !scheduleInput || !impact || !submitButton) return;

    const mode = form.querySelector('input[name="patient-discharge-mode"]:checked')?.value || 'now';
    const isScheduledMode = mode === 'scheduled';
    const patient = getPatientForDischarge();
    const hasExistingSchedule = isPatientDischargeScheduled(patient);

    scheduledFields.classList.toggle('hidden', !isScheduledMode);
    scheduledFields.setAttribute('aria-hidden', String(!isScheduledMode));
    scheduleInput.required = isScheduledMode;
    if (isScheduledMode) {
        scheduleInput.min = formatDateTimeLocal(new Date(Date.now() + 60 * 1000));
        if (!scheduleInput.value) {
            const proposedDate = getScheduledDischargeDate(patient) || new Date(Date.now() + 15 * 60 * 1000);
            scheduleInput.value = formatDateTimeLocal(proposedDate);
        }
        impact.innerHTML = '<i class="fa-solid fa-circle-info" aria-hidden="true"></i><span>El paciente seguirá disponible para visitas hasta la fecha programada. Al llegar la hora, el servidor registrará el egreso automáticamente.</span>';
        submitButton.classList.remove('btn-danger');
        submitButton.classList.add('btn-primary');
        submitButton.innerHTML = '<i class="fa-solid fa-calendar-check" aria-hidden="true"></i>Programar egreso';
    } else {
        scheduleInput.required = false;
        scheduleInput.removeAttribute('aria-invalid');
        impact.innerHTML = '<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><span>Al confirmar, el paciente quedará egresado de inmediato y ya no podrá seleccionarse para nuevas visitas.</span>';
        submitButton.classList.remove('btn-primary');
        submitButton.classList.add('btn-danger');
        submitButton.innerHTML = '<i class="fa-solid fa-person-walking-arrow-right" aria-hidden="true"></i>Confirmar egreso ahora';
    }

    cancelScheduledButton?.classList.toggle('hidden', !hasExistingSchedule);
}

function openPatientDischargeModal(patient, trigger) {
    const modal = document.getElementById('patient-discharge-modal');
    const dialog = modal?.querySelector('[role="dialog"]');
    const form = document.getElementById('patient-discharge-form');
    const scheduleInput = document.getElementById('scheduled-discharge-at');
    const noteInput = document.getElementById('patient-discharge-note');
    const scheduledMode = document.getElementById('discharge-mode-scheduled');
    const immediateMode = document.getElementById('discharge-mode-now');
    if (!modal || !form || !patient || isPatientDischarged(patient)) return;

    activePatientDischargeId = patient.id;
    patientDischargeReturnFocus = trigger instanceof HTMLElement
        ? trigger
        : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;

    form.reset();
    const scheduledDate = getScheduledDischargeDate(patient);
    if (scheduledDate && scheduledMode) {
        scheduledMode.checked = true;
        if (scheduleInput) scheduleInput.value = formatDateTimeLocal(scheduledDate);
    } else if (immediateMode) {
        immediateMode.checked = true;
        if (scheduleInput) scheduleInput.value = '';
    }
    if (noteInput) noteInput.value = patient.scheduledDischargeNote || '';

    clearPatientDischargeFormError();
    renderPatientDischargeSummary(patient);
    updatePatientDischargeModeControls();
    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    window.setTimeout(() => dialog?.focus(), 0);
}

function closePatientDischargeModal() {
    const modal = document.getElementById('patient-discharge-modal');
    if (!modal) return;

    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
    activePatientDischargeId = null;
    clearPatientDischargeFormError();

    const returnFocus = patientDischargeReturnFocus;
    patientDischargeReturnFocus = null;
    if (returnFocus instanceof HTMLElement && document.contains(returnFocus)) {
        window.setTimeout(() => returnFocus.focus(), 0);
    }
}

function refreshOpenPatientDischargeModal() {
    const modal = document.getElementById('patient-discharge-modal');
    if (!modal?.classList.contains('active') || activePatientDischargeId === null) return;

    const patient = getPatientForDischarge();
    if (!patient || isPatientDischarged(patient)) {
        closePatientDischargeModal();
        return;
    }
    renderPatientDischargeSummary(patient);
}

function hasPatientDischargeConfirmation() {
    const confirmedInput = document.getElementById('patient-discharge-confirmed');
    if (!confirmedInput?.checked) {
        showPatientDischargeFormError('Marque la confirmación antes de guardar esta decisión.', confirmedInput);
        return false;
    }
    confirmedInput.removeAttribute('aria-invalid');
    return true;
}

function refreshPatientDischargeViews() {
    renderPatientsDirectory();
    updatePatientList();
    renderHistoryTable();
    renderReportStats();
}

function cancelScheduledPatientDischarge() {
    const patient = getPatientForDischarge();
    if (!patient || isPatientDischarged(patient) || !isPatientDischargeScheduled(patient)) {
        showPatientDischargeFormError('La programación ya no está disponible. Actualice la lista de pacientes.', null);
        return;
    }
    if (!hasPatientDischargeConfirmation()) return;

    const scheduledFor = getScheduledDischargeDate(patient);
    const now = new Date().toISOString();
    patient.scheduledDischargeStatus = 'cancelled';
    patient.scheduledDischargeCancelledAt = now;
    patient.scheduledDischargeCancelledBy = state.currentUser?.username || 'Sistema';
    patient.updatedAt = now;

    saveState();
    addAuditEntry(
        state.currentUser?.username,
        `Egreso programado cancelado: ${patient.patientName}`,
        'paciente',
        'Cancelar egreso programado',
        `Código ${patient.code || 'sin código'}; fecha prevista: ${scheduledFor ? formatPatientDate(scheduledFor) : 'sin fecha'}`
    );
    refreshPatientDischargeViews();
    closePatientDischargeModal();
    showToast('La programación de egreso fue cancelada. El paciente sigue disponible para visitas.', 'success');
}

function submitPatientDischarge(event) {
    event.preventDefault();
    clearPatientDischargeFormError();

    const patient = getPatientForDischarge();
    const form = document.getElementById('patient-discharge-form');
    const scheduleInput = document.getElementById('scheduled-discharge-at');
    const noteInput = document.getElementById('patient-discharge-note');
    if (!patient || isPatientDischarged(patient)) {
        showPatientDischargeFormError('Este paciente ya fue egresado o no está disponible. Actualice la lista.', null);
        return;
    }
    if (!hasPatientDischargeConfirmation()) return;

    const mode = form?.querySelector('input[name="patient-discharge-mode"]:checked')?.value || 'now';
    const note = noteInput?.value.trim() || '';
    const now = new Date();
    const nowIso = now.toISOString();

    if (mode === 'scheduled') {
        const scheduledAt = new Date(scheduleInput?.value || '');
        if (!scheduleInput?.value || Number.isNaN(scheduledAt.getTime())) {
            showPatientDischargeFormError('Seleccione una fecha y hora válidas para el egreso.', scheduleInput);
            return;
        }
        if (scheduledAt.getTime() <= now.getTime()) {
            showPatientDischargeFormError('La fecha programada debe ser posterior a la hora actual.', scheduleInput);
            return;
        }

        const wasScheduled = isPatientDischargeScheduled(patient);
        patient.scheduledDischargeAt = scheduledAt.toISOString();
        patient.scheduledDischargeBy = state.currentUser?.username || 'Sistema';
        patient.scheduledDischargeCreatedAt = nowIso;
        patient.scheduledDischargeNote = note;
        patient.scheduledDischargeStatus = 'scheduled';
        patient.scheduledDischargeCompletedAt = null;
        delete patient.scheduledDischargeCancelledAt;
        delete patient.scheduledDischargeCancelledBy;
        patient.dischargeNote = '';
        patient.dischargeMethod = null;
        patient.updatedAt = nowIso;

        saveState();
        addAuditEntry(
            state.currentUser?.username,
            `Egreso ${wasScheduled ? 'reprogramado' : 'programado'}: ${patient.patientName}`,
            'paciente',
            wasScheduled ? 'Reprogramar egreso' : 'Programar egreso',
            `Código ${patient.code || 'sin código'}; fecha: ${formatPatientDate(scheduledAt)}${note ? `; observación: ${note}` : ''}`
        );
        refreshPatientDischargeViews();
        closePatientDischargeModal();
        showToast(`Egreso programado para ${formatPatientDate(scheduledAt)}. El paciente seguirá disponible hasta entonces.`, 'success');
        return;
    }

    const hadScheduledDischarge = isPatientDischargeScheduled(patient);
    if (hadScheduledDischarge) {
        patient.scheduledDischargeStatus = 'cancelled';
        patient.scheduledDischargeCancelledAt = nowIso;
        patient.scheduledDischargeCancelledBy = state.currentUser?.username || 'Sistema';
    }
    patient.admissionStatus = 'discharged';
    patient.dischargedAt = nowIso;
    patient.dischargedBy = state.currentUser?.username || 'Sistema';
    patient.dischargeNote = note;
    patient.dischargeMethod = 'immediate';
    patient.updatedAt = nowIso;

    saveState();
    addAuditEntry(
        state.currentUser?.username,
        `Paciente egresado: ${patient.patientName}`,
        'paciente',
        'Egreso',
        `Código ${patient.code || 'sin código'}${hadScheduledDischarge ? '; se reemplazó una programación previa' : ''}${note ? `; observación: ${note}` : ''}`
    );
    refreshPatientDischargeViews();
    closePatientDischargeModal();
    showToast('Egreso registrado. El paciente ya no podrá seleccionarse para visitas.', 'success');
}

function initPatientDischargeModal() {
    const modal = document.getElementById('patient-discharge-modal');
    const form = document.getElementById('patient-discharge-form');
    if (!modal || !form || modal.dataset.initialized === 'true') return;
    modal.dataset.initialized = 'true';

    modal.querySelectorAll('[data-discharge-modal-close]').forEach(button => {
        button.addEventListener('click', closePatientDischargeModal);
    });
    form.querySelectorAll('input[name="patient-discharge-mode"]').forEach(input => {
        input.addEventListener('change', () => {
            clearPatientDischargeFormError();
            updatePatientDischargeModeControls();
        });
    });
    form.addEventListener('submit', submitPatientDischarge);
    document.getElementById('btn-cancel-scheduled-discharge')?.addEventListener('click', cancelScheduledPatientDischarge);
    modal.addEventListener('click', event => {
        if (event.target === modal) closePatientDischargeModal();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && modal.classList.contains('active')) {
            event.preventDefault();
            closePatientDischargeModal();
        }
    });
}

window.togglePatientDischarge = function (patientId, trigger) {
    const patient = getPatientForDischarge(patientId);
    if (!patient) {
        showToast('No se encontró el paciente solicitado.', 'error');
        return;
    }

    if (!isPatientDischarged(patient)) {
        openPatientDischargeModal(patient, trigger);
        return;
    }

    if (!confirm(`¿Confirma el reingreso de ${patient.patientName}? El paciente volverá a estar disponible para visitas.`)) return;

    const now = new Date().toISOString();
    patient.admissionStatus = 'admitted';
    patient.admittedAt = now;
    patient.dischargedAt = null;
    patient.dischargedBy = null;
    patient.dischargeNote = '';
    patient.dischargeMethod = null;
    clearPatientDischargeSchedule(patient);
    patient.updatedAt = now;

    saveState();
    addAuditEntry(
        state.currentUser?.username,
        `Paciente reingresado: ${patient.patientName}`,
        'paciente',
        'Reingreso',
        `Código ${patient.code || 'sin código'}`
    );
    refreshPatientDischargeViews();
    showToast('Paciente reingresado y disponible para visitas.', 'success');
};

// Función helper para checar fechas
function isDateInRange(dateString, mode, startStr, endStr) {
    if (mode === 'all') return true;
    const date = new Date(dateString);
    const now = new Date();

    if (mode === 'day') {
        return date.toDateString() === now.toDateString();
    } else if (mode === 'week') {
        const firstDay = new Date(now.setDate(now.getDate() - now.getDay()));
        firstDay.setHours(0, 0, 0, 0);
        const lastDay = new Date(now.setDate(now.getDate() - now.getDay() + 6));
        lastDay.setHours(23, 59, 59, 999);
        return date >= firstDay && date <= lastDay;
    } else if (mode === 'month') {
        const monthSelect = document.getElementById('global-month-select');
        const m = monthSelect ? parseInt(monthSelect.value) : now.getMonth();
        return date.getMonth() === m && date.getFullYear() === now.getFullYear();
    } else if (mode === 'custom') {
        if (!startStr && !endStr) return true;

        const start = startStr ? new Date(startStr + "T00:00:00") : null;
        const end = endStr ? new Date(endStr + "T23:59:59") : null;

        if (start && end) return date >= start && date <= end;
        if (start) return date >= start;
        if (end) return date <= end;
    }
    return true;
}

function isToday(dateValue) {
    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) return false;
    return date.toDateString() === new Date().toDateString();
}

function renderReportStats() {
    const ticketsToday = state.tickets.filter(ticket => isToday(ticket.timestamp)).length;
    const patients = state.tickets.filter(ticket => ticket.type === 'patient' && !isPatientDischarged(ticket)).length;
    const visitsToday = state.visits.filter(visit => isToday(visit.timestamp)).length;

    const setStat = (id, value) => {
        const element = document.getElementById(id);
        if (element) element.textContent = String(value);
    };

    setStat('stat-tickets-today', ticketsToday);
    setStat('stat-patients-active', patients);
    setStat('stat-visits-today', visitsToday);
}

function renderVisitsHistory() {
    const searchInputEl = document.getElementById('search-history');
    const searchInput = searchInputEl ? searchInputEl.value.toLowerCase() : '';

    const modeSelect = document.getElementById('global-date-mode');
    const dateMode = modeSelect ? modeSelect.value : 'all';

    const startEl = document.getElementById('global-date-start');
    const endEl = document.getElementById('global-date-end');
    const startDate = startEl ? startEl.value : '';
    const endDate = endEl ? endEl.value : '';

    const tbody = document.getElementById('visits-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    let filteredVisits = [...state.visits].reverse();

    // Filtro de Fechas
    filteredVisits = filteredVisits.filter(v => isDateInRange(v.timestamp, dateMode, startDate, endDate));

    if (searchInput) {
        filteredVisits = filteredVisits.filter(v =>
            (v.visitorName && v.visitorName.toLowerCase().includes(searchInput)) ||
            (v.patientName && v.patientName.toLowerCase().includes(searchInput)) ||
            (v.areaName && v.areaName.toLowerCase().includes(searchInput))
        );
    }

    filteredVisits.forEach(visit => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${visit.visitorName}</strong></td>
            <td>${visit.patientName}</td>
            <td>${visit.areaName}</td>
            <td>${new Date(visit.timestamp).toLocaleString()}</td>
        `;
        tbody.appendChild(tr);
    });
}

// ============================================================
// RENDERIZADO DE TABLAS Y VISTAS
// ============================================================
// Cada función de render toma el estado actual (state) y dibuja la
// información en el DOM. Así se mantiene la interfaz sincronizada con los
// datos sin duplicar lógica de negocio en cada pantalla.
function renderAreasTable() {
    const tbody = document.getElementById('areas-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    state.areas.forEach(area => {
        const allowedSex = getAreaAllowedSex(area);
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${escapeHtml(area.name)}</td>
            <td><strong>${escapeHtml(area.code)}</strong></td>
            <td>
                ${getAreaAllowedSexBadge(area)}
                <select class="area-admission-select" aria-label="Regla de admisión para ${escapeHtml(area.name)}" onchange="updateAreaAllowedSex('${area.id}', this.value)">
                    <option value="any" ${allowedSex === 'any' ? 'selected' : ''}>Hombres y mujeres</option>
                    <option value="male" ${allowedSex === 'male' ? 'selected' : ''}>Solo hombres</option>
                    <option value="female" ${allowedSex === 'female' ? 'selected' : ''}>Solo mujeres</option>
                </select>
            </td>
            <td class="align-right"><button class="btn btn-danger btn-small" aria-label="Eliminar ${escapeHtml(area.name)}" onclick="deleteArea(${area.id})"><i class="fa-solid fa-trash" aria-hidden="true"></i></button></td>
        `;
        tbody.appendChild(tr);
    });
}

window.updateAreaAllowedSex = function (areaId, allowedSex) {
    if (!['male', 'female', 'any'].includes(allowedSex)) return;
    const area = state.areas.find(candidate => String(candidate.id) === String(areaId));
    if (!area || getAreaAllowedSex(area) === allowedSex) return;

    area.allowedSex = allowedSex;
    area.updatedAt = new Date().toISOString();
    saveState();
    addAuditEntry(
        state.currentUser?.username,
        `Regla de admisión actualizada: ${area.name}`,
        'paciente',
        'Actualizar área',
        getAreaAllowedSexLabel(allowedSex)
    );
    renderAreasTable();
    renderAreasSelect();
    updatePatientList();
    showToast(`${area.name}: ${getAreaAllowedSexLabel(allowedSex)}.`, 'success');
};

window.deleteArea = function (id) {
    const removedArea = state.areas.find(area => String(area.id) === String(id));
    state.areas = state.areas.filter(a => a.id !== id);
    if (removedArea) registerSharedDeletions('areas', removedArea);
    saveState();
    renderAreasTable();
    renderAreasSelect();
};

function renderRolesTable() {
    const tbody = document.getElementById('roles-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    state.users.forEach(user => {
        if (user.username === 'admin') return;
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${user.username}</strong></td>
            <td>
                <select onchange="updateUserRole(${user.id}, this.value)" style="padding: 0.3rem; border-radius: 4px; border: 1px solid var(--border);">
                    <option value="empleado" ${user.role === 'empleado' ? 'selected' : ''}>Registro</option>
                    <option value="recepcion" ${user.role === 'recepcion' ? 'selected' : ''}>Validación</option>
                    <option value="admin" ${user.role === 'admin' ? 'selected' : ''}>Administrador</option>
                </select>
            </td>
            <td class="align-right">
                <button class="btn btn-danger btn-small" onclick="deleteUser(${user.id})"><i class="fa-solid fa-trash"></i></button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

window.updateUserRole = async function(id, role) {
    if (state.currentUser?.role !== 'admin') {
        showToast('No tiene permisos para actualizar usuarios.', 'error');
        return;
    }
    const user = state.users.find(candidate => Number(candidate.id) === Number(id));
    if (!user) {
        showToast('Usuario no encontrado.', 'error');
        return;
    }
    try {
        await apiRequest(`/auth/users/${id}`, { method: 'PUT', body: JSON.stringify({ role, active: Boolean(user.active) }) });
        await refreshUsers();
        showToast('Rol actualizado exitosamente', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

window.deleteUser = async function (id) {
    if (!confirm('¿Seguro que desea eliminar a este usuario?')) return;
    if (state.currentUser?.role !== 'admin') {
        showToast('No tiene permisos para eliminar usuarios.', 'error');
        return;
    }
    if (state.currentUser.username === state.users.find(user => Number(user.id) === Number(id))?.username) {
        showToast('No puede eliminar su propia cuenta.', 'warning');
        return;
    }
    try {
        await apiRequest(`/auth/users/${id}`, { method: 'DELETE' });
        await refreshUsers();
        showToast('Usuario eliminado correctamente.', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
};

function renderAreasSelect() {
    const select = document.getElementById('patient-area');
    const filterSelect = document.getElementById('filter-area');
    const tabPatientArea = document.getElementById('tab-new-patient-area');

    if (select) {
        select.innerHTML = '<option value="">Seleccione un área...</option>';
        state.areas.forEach(area => {
            const opt = document.createElement('option');
            opt.value = area.id;
            opt.textContent = `${area.name} (${area.code})`;
            select.appendChild(opt);
        });
    }

    if (tabPatientArea) {
        tabPatientArea.innerHTML = '<option value="">Seleccione un área...</option>';
        state.areas.forEach(area => {
            const opt = document.createElement('option');
            opt.value = area.id;
            opt.textContent = `${area.name} (${area.code})`;
            tabPatientArea.appendChild(opt);
        });
    }

    if (filterSelect) {
        filterSelect.innerHTML = '<option value="all">Todas las áreas</option>';
        state.areas.forEach(area => {
            const filterOpt = document.createElement('option');
            filterOpt.value = area.id;
            filterOpt.textContent = area.name;
            filterSelect.appendChild(filterOpt);
        });
    }
}



function renderHistoryTable() {
    const filterAreaEl = document.getElementById('filter-area');
    const searchInputEl = document.getElementById('search-history');

    const filterAreaId = filterAreaEl ? filterAreaEl.value : 'all';
    const searchInput = searchInputEl ? searchInputEl.value.toLowerCase() : '';

    const modeSelect = document.getElementById('global-date-mode');
    const dateMode = modeSelect ? modeSelect.value : 'all';

    const startEl = document.getElementById('global-date-start');
    const endEl = document.getElementById('global-date-end');
    const startDate = startEl ? startEl.value : '';
    const endDate = endEl ? endEl.value : '';

    const tbody = document.getElementById('history-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    // Sort by latest first
    let sorted = [...state.tickets].reverse();

    if (filterAreaId !== 'all') {
        sorted = sorted.filter(t => t.areaId == filterAreaId);
    }

    // Filtro de fechas
    sorted = sorted.filter(t => isDateInRange(t.timestamp, dateMode, startDate, endDate));

    if (searchInput) {
        sorted = sorted.filter(t =>
            (t.code && t.code.toLowerCase().includes(searchInput)) ||
            (t.patientName && t.patientName.toLowerCase().includes(searchInput)) ||
            (t.areaName && t.areaName.toLowerCase().includes(searchInput))
        );
    }

    sorted.forEach(ticket => {
        const tr = document.createElement('tr');
        const typeBadge = ticket.type === 'visitor'
            ? '<span style="background: #fef3c7; color: #d97706; padding: 2px 6px; border-radius: 4px; font-size: 0.8em;">Visitante</span>'
            : '<span style="background: #d1fae5; color: #059669; padding: 2px 6px; border-radius: 4px; font-size: 0.8em;">Paciente</span>';

        tr.innerHTML = `
            <td><strong>${ticket.code}</strong></td>
            <td>${ticket.patientName}</td>
            <td>${typeBadge}</td>
            <td>${ticket.areaName}</td>
            <td>${new Date(ticket.timestamp).toLocaleString()}</td>
            <td style="text-align: right; overflow: visible;">
                <div class="dropdown">
                    <button type="button" class="dropbtn" aria-label="Acciones para ${escapeHtml(ticket.code)}" aria-expanded="false" onclick="toggleDropdown(this)"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
                    <div class="dropdown-content" role="menu">
                        <button type="button" role="menuitem" onclick="viewTicket(${ticket.id})"><i class="fa-solid fa-eye" aria-hidden="true"></i> Ver detalle</button>
                        <button type="button" role="menuitem" onclick="downloadTicketPDF(${ticket.id})"><i class="fa-solid fa-file-pdf" aria-hidden="true"></i> Descargar PDF</button>
                    </div>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

// --- GENERACIÓN DE TICKETS ---
let qrCodeInstance = null;

async function generateTicket() {
    try {
        if (pendingVisitRegistration) {
            await printPendingVisit();
            return;
        }

        let selectedPatientId = null;
        let selectedPatientName = '';

        const selectedRadio = document.querySelector('input[name="selected_patient"]:checked');
        if (!selectedRadio) {
            showToast("Por favor seleccione un paciente a visitar.", "warning");
            return;
        }
        selectedPatientId = selectedRadio.value;
        const patientObj = state.tickets.find(t => String(t.id) === String(selectedPatientId));
        if (!patientObj || patientObj.type !== 'patient') {
            showToast('El paciente seleccionado ya no está disponible. Seleccione otro paciente.', 'warning');
            updatePatientList();
            return;
        }
        if (isPatientDischarged(patientObj)) {
            showToast('No se puede emitir una visita: el paciente seleccionado ya fue egresado.', 'warning');
            updatePatientList();
            return;
        }
        selectedPatientName = patientObj ? patientObj.patientName : '';

        const areaSelect = document.getElementById('patient-area');
        if (!areaSelect) return;
        const areaId = parseInt(areaSelect.value);

        const area = state.areas.find(a => String(a.id) === String(areaSelect.value) || a.id === areaId);
        if (!area) {
            showToast("Por favor seleccione un área válida.", "warning");
            return;
        }

        const visitorsContainer = document.getElementById('visitors-container');
        const visitorEntries = visitorsContainer.querySelectorAll('.visitor-entry');
        if (visitorEntries.length === 0) {
            showToast("Debe añadir al menos un visitante.", "warning");
            return;
        }

        // REGLA ESTRICTA: máximo 2 visitantes por paciente
        if (visitorEntries.length > MAX_VISITORS_PER_PATIENT) {
            showToast(`Cada paciente puede tener un máximo de ${MAX_VISITORS_PER_PATIENT} visitantes.`, "warning");
            return;
        }

        // Comprobar límite diario por paciente (máximo 2 visitas por día)
        const todayStr = new Date().toDateString();
        const currentVisitsToday = state.visits.filter(v => 
            String(v.patientTicketId) === String(selectedPatientId) && 
            new Date(v.timestamp).toDateString() === todayStr
        ).length;

        if (currentVisitsToday + visitorEntries.length > MAX_VISITORS_PER_PATIENT) {
            showToast(`Límite alcanzado. El paciente ya tiene ${currentVisitsToday} visitante(s) hoy (máximo ${MAX_VISITORS_PER_PATIENT}). No se puede añadir ${visitorEntries.length} más.`, "warning");
            return;
        }

        // Validar previamente todas las entradas de visitantes
        const parsedVisitors = [];
        for (let i = 0; i < visitorEntries.length; i++) {
            const entry = visitorEntries[i];
            const firstName = (entry.querySelector('.visitor-name')?.value || '').trim();
            const lastName = (entry.querySelector('.visitor-lastname')?.value || '').trim();
            const dpiInput = (entry.querySelector('.visitor-dpi')?.value || '').trim();
            const phoneInput = (entry.querySelector('.visitor-phone')?.value || '').trim();

            if (!firstName) {
                showToast(`El nombre del visitante ${i + 1} es obligatorio.`, "warning");
                return;
            }

            if (!lastName) {
                showToast(`El apellido del visitante ${i + 1} es obligatorio.`, "warning");
                return;
            }

            if (!dpiInput || !/^[0-9]{13}$/.test(dpiInput)) {
                showToast(`El DPI del visitante ${i + 1} (${firstName}) es obligatorio y debe tener exactamente 13 dígitos numéricos.`, "warning");
                return;
            }

            if (phoneInput && !/^[0-9]{8}$/.test(phoneInput)) {
                showToast(`El teléfono del visitante ${i + 1} debe tener exactamente 8 dígitos numéricos.`, "warning");
                return;
            }

            parsedVisitors.push({
                name: `${firstName} ${lastName}`,
                dpi: dpiInput,
                phone: phoneInput
            });
        }

        const additionalInfoEl = document.getElementById('visitor-additional-info');
        const additionalInfoText = additionalInfoEl ? additionalInfoEl.value.trim() : '';
        const now = new Date();

        // 1. SOLICITAR GENERACIÓN DE CÓDIGOS QR AL BACKEND ANTES DE GUARDAR EN ESTADO
        // Si el backend falla o está desconectado, se detiene el flujo sin crear tickets falsos.
        const preparedTickets = [];
        const baseCounter = state.ticketCounters[area.code] || 0;

        for (let index = 0; index < parsedVisitors.length; index++) {
            const visitor = parsedVisitors[index];
            const currentCountNum = baseCounter + index + 1;
            const countStr = currentCountNum.toString().padStart(3, '0');
            const ticketCode = `${area.code}-${countStr}`;
            const ticketId = Date.now() + index;

            const qrPayload = {
                id: ticketId,
                code: ticketCode,
                type: 'visitor',
                targetPatientName: selectedPatientName,
                areaName: area.name,
                generatedBy: state.currentUser ? state.currentUser.username : null,
                visitorName: visitor.name,
                // El backend lo cifra dentro del token HQR3. Recepción lo usa
                // después para crear automáticamente el registro de ingreso.
                visitorDPI: visitor.dpi,
                visitReason: additionalInfoText || null,
                visitorCount: parsedVisitors.length
            };

            // Llamada al backend para cifrado y firma criptográfica real
            const qrString = await encryptQRData(qrPayload);
            if (!qrString) {
                throw new Error(`No se pudo obtener el código QR cifrado para el visitante ${visitor.name}.`);
            }

            const dynamicData = [];
            if (visitor.phone || visitor.dpi) {
                const items = [];
                if (visitor.dpi) items.push({ name: "DPI", extra: visitor.dpi });
                if (visitor.phone) items.push({ name: "Teléfono", extra: visitor.phone });
                dynamicData.push({ label: "Datos de Contacto", items });
            }
            if (additionalInfoText) {
                dynamicData.push({ label: "Información Adicional", items: [{ name: additionalInfoText, extra: "" }] });
            }

            const newTicket = {
                id: ticketId,
                code: ticketCode,
                patientName: visitor.name,
                type: 'visitor',
                patientTicketId: selectedPatientId,
                targetPatientName: selectedPatientName,
                areaId: area.id,
                areaName: area.name,
                visitReason: additionalInfoText,
                visitorDPI: visitor.dpi,
                visitorPhone: visitor.phone,
                dynamicData: dynamicData,
                timestamp: now.toISOString(),
                generatedBy: state.currentUser ? state.currentUser.username : null,
                qrString: qrString
            };

            const newVisit = {
                id: Date.now() + 100 + index,
                patientTicketId: selectedPatientId,
                patientName: selectedPatientName,
                visitorName: visitor.name,
                areaId: area.id,
                areaName: area.name,
                timestamp: now.toISOString()
            };

            preparedTickets.push({ ticket: newTicket, visit: newVisit });
        }

        // 2. Guardar solo como pendiente: emitir no registra visitantes ni aumenta contadores.
        const newlyGeneratedTickets = preparedTickets.map(item => item.ticket);
        pendingVisitRegistration = {
            tickets: newlyGeneratedTickets,
            visits: preparedTickets.map(item => item.visit),
            areaCode: area.code,
            baseCounter,
            patientName: selectedPatientName,
            committed: false
        };

        // 3. Emitir implica iniciar directamente la impresión.
        // El registro se realiza solo dentro de printPendingVisit().
        if (!(await printPendingVisit())) {
            return;
        }

        // Resetear formulario a 1 visitante vacío
        visitorsContainer.innerHTML = `
            <div class="visitor-entry form-grid" style="margin-bottom: 1rem; position: relative;">
                <div class="input-group">
                    <label>Nombre</label>
                    <div class="input-wrapper">
                        <i class="fa-solid fa-user" aria-hidden="true"></i>
                        <input type="text" class="visitor-name" required placeholder="Ej: Juan" data-qr-field="name">
                    </div>
                </div>
                <div class="input-group">
                    <label>Apellido</label>
                    <div class="input-wrapper">
                        <i class="fa-solid fa-user" aria-hidden="true"></i>
                        <input type="text" class="visitor-lastname" required placeholder="Ej: Pérez" data-qr-field="lastname">
                    </div>
                </div>
                <div class="input-group">
                    <label>Documento DPI / CUI</label>
                    <div class="input-wrapper" style="position: relative;">
                        <i class="fa-solid fa-id-card" aria-hidden="true"></i>
                        <input type="text" class="visitor-dpi" required pattern="[0-9]{13}" maxlength="13" inputmode="numeric" placeholder="13 dígitos numéricos" data-qr-field="dpi" autocomplete="off">
                    </div>
                </div>
                <div class="input-group">
                    <label>Teléfono</label>
                    <div class="input-wrapper">
                        <i class="fa-solid fa-phone" aria-hidden="true"></i>
                        <input type="tel" class="visitor-phone" pattern="[0-9]{8}" maxlength="8" inputmode="numeric" placeholder="8 dígitos numéricos" data-qr-field="phone">
                    </div>
                </div>
            </div>
        `;

        const newDpi = visitorsContainer.querySelector('.visitor-dpi');
        const newPhone = visitorsContainer.querySelector('.visitor-phone');
        attachStrictNumericValidation(newDpi, 13);
        attachStrictNumericValidation(newPhone, 8);

        if (additionalInfoEl) additionalInfoEl.value = '';

        const selectedRadioPost = document.querySelector('input[name="selected_patient"]:checked');
        if (selectedRadioPost) selectedRadioPost.checked = false;
        document.querySelectorAll('.patient-card').forEach(c => c.classList.remove('selected'));

        renderHistoryTable();
        renderVisitsHistory();
        showToast(`${newlyGeneratedTickets.length} ticket(s) generado(s) e impreso(s) con éxito.`, "success");
    } catch (err) {
        console.error('Error al generar ticket:', err);
        const errMsg = err.message || 'Error de conexión con el backend';
        showToast(`No se pudo generar el ticket: ${errMsg}. Revisa la conexión e inténtalo nuevamente.`, 'error');
    }
}

// --- UTILIDADES ---
function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    let icon = 'fa-solid fa-check';
    if (type === 'error') icon = 'fa-solid fa-triangle-exclamation';
    if (type === 'warning') icon = 'fa-solid fa-triangle-exclamation';

    toast.innerHTML = `<i class="${icon}"></i> <span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);

    // Trigger animation
    setTimeout(() => {
        toast.classList.add('show');
    }, 10);

    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => {
            if (toast.parentNode) toast.remove();
        }, 400);
    }, 3000);
}

function closeDropdowns(exceptMenu = null) {
    document.querySelectorAll('.dropdown-content').forEach(menu => {
        if (menu === exceptMenu) return;
        menu.classList.remove('show');
        menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
}

window.toggleDropdown = function (btn) {
    const menu = btn.nextElementSibling;
    if (!menu?.classList.contains('dropdown-content')) return;

    const willOpen = !menu.classList.contains('show');
    closeDropdowns(menu);
    menu.classList.toggle('show', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
};

const btnGeneratePdf = document.getElementById('btn-generate-pdf');
if (btnGeneratePdf) {
    btnGeneratePdf.addEventListener('click', () => {
        generateGeneralPDF();
    });
}

const btnGenerateExcel = document.getElementById('btn-generate-excel');
if (btnGenerateExcel) {
    btnGenerateExcel.addEventListener('click', () => {
        generateGeneralExcel();
    });
}

window.viewTicket = async function (id) {
    const ticket = state.tickets.find(t => t.id === id);
    if (!ticket) return;

    activeDetailTicket = ticket;

    let extraHTML = '';
    if (ticket.dynamicData && ticket.dynamicData.length > 0) {
        extraHTML += '<div style="margin-top:1rem;"><h4>Información Adicional</h4><ul style="padding-left:1.5rem; margin-top:0.5rem; list-style-type: disc;">';
        ticket.dynamicData.forEach(d => {
            const itemStrs = d.items.map(i => i.extra ? `${i.name} (${i.extra})` : i.name);
            extraHTML += `<li style="margin-bottom: 0.3rem;"><strong>${escapeHtml(d.label)}:</strong> ${escapeHtml(itemStrs.join(', '))}</li>`;
        });
        extraHTML += '</ul></div>';
    }

    const typeBadge = ticket.type === 'visitor'
        ? '<span style="background: #fef3c7; color: #d97706; padding: 2px 6px; border-radius: 4px; font-size: 0.8em;">Visitante</span>'
        : '<span style="background: #d1fae5; color: #059669; padding: 2px 6px; border-radius: 4px; font-size: 0.8em;">Paciente</span>';

    const generatedBy = ticket.generatedBy ? ticket.generatedBy : 'sistema';
    const extraContent = extraHTML ? `<hr style="margin: 1rem 0; border-color: var(--border-color);">${extraHTML}` : '';

    document.getElementById('modal-body').innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem;">
            <p><strong>Código:</strong> ${escapeHtml(ticket.code)}</p>
            ${typeBadge}
        </div>
        <p><strong>Nombre:</strong> ${escapeHtml(ticket.patientName)}</p>
        <p><strong>Área:</strong> ${escapeHtml(ticket.areaName)}</p>
        <p><strong>Fecha y Hora:</strong> ${new Date(ticket.timestamp).toLocaleString()}</p>
        <p><strong>Generado por:</strong> <span style="text-transform: capitalize;">${escapeHtml(generatedBy)}</span></p>
        ${extraContent}
        <div id="modal-qr" style="display: flex; justify-content: center; margin-top: 1.5rem; padding: 1rem; background: #f8fafc; border-radius: 8px;"></div>
    `;

    // Generar QR en el modal
    setTimeout(async () => {
        const modalQrContainer = document.getElementById('modal-qr');
        if (modalQrContainer && window.QRCode) {
            const qrData = ticket.qrString || await encryptQRData({
                id: ticket.id,
                code: ticket.code,
                type: ticket.type,
                areaName: ticket.areaName,
                targetPatientName: ticket.targetPatientName,
                generatedBy: ticket.generatedBy || null
            });

            if (qrData) {
                modalQrContainer.innerHTML = '';
                new QRCode(modalQrContainer, {
                    text: qrData,
                    width: 240,
                    height: 240,
                    colorDark: "#000000",
                    colorLight: "#ffffff",
                    correctLevel: QRCode.CorrectLevel.H
                });
            } else {
                modalQrContainer.textContent = ticket.code;
            }
        }
    }, 100);

    const modal = document.getElementById('ticket-modal');
    if (modal) modal.classList.add('active');
};

window.downloadTicketPDF = function (id) {
    if (!window.jspdf) {
        showToast("La librería PDF aún no ha cargado.", "error");
        return;
    }
    const ticket = state.tickets.find(t => t.id === id);
    if (!ticket) return;

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();

    // Header
    doc.setFillColor(0, 119, 182);
    doc.rect(0, 0, 210, 40, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(24);
    doc.setFont("helvetica", "bold");
    doc.text("HOSPITAL REGIONAL", 105, 20, null, null, "center");

    doc.setFontSize(14);
    doc.setFont("helvetica", "normal");
    doc.text("Detalle de Ticket de Admisión", 105, 30, null, null, "center");

    // Content Box
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(12);

    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, 50, 182, 55, 3, 3, 'FD');

    doc.setFont("helvetica", "bold");
    doc.text("Código:", 20, 60);
    doc.setFont("helvetica", "normal");
    doc.text(`${ticket.code}`, 60, 60);

    doc.setFont("helvetica", "bold");
    doc.text("Paciente:", 20, 70);
    doc.setFont("helvetica", "normal");
    doc.text(`${ticket.patientName}`, 60, 70);

    doc.setFont("helvetica", "bold");
    doc.text("Área:", 20, 80);
    doc.setFont("helvetica", "normal");
    doc.text(`${ticket.areaName}`, 60, 80);

    doc.setFont("helvetica", "bold");
    doc.text("Fecha y Hora:", 20, 90);
    doc.setFont("helvetica", "normal");
    doc.text(`${new Date(ticket.timestamp).toLocaleString()}`, 60, 90);

    const pdfGeneratedBy = ticket.generatedBy ? ticket.generatedBy : 'sistema';
    doc.setFont("helvetica", "bold");
    doc.text("Generado por:", 20, 100);
    doc.setFont("helvetica", "normal");
    doc.text(`${pdfGeneratedBy.toUpperCase()}`, 60, 100);

    let y = 120;
    if (ticket.dynamicData && ticket.dynamicData.length > 0) {
        doc.setFontSize(14);
        doc.setFont("helvetica", "bold");
        doc.text("Información Adicional", 14, y);
        y += 10;
        doc.setFontSize(11);

        ticket.dynamicData.forEach(d => {
            doc.setFont("helvetica", "bold");
            doc.text(`${d.label}:`, 14, y);
            doc.setFont("helvetica", "normal");

            const itemStrs = d.items.map(i => i.extra ? `${i.name} (${i.extra})` : i.name);
            doc.text(`${itemStrs.join(', ')}`, 14, y + 6);
            y += 16;
        });
    }

    doc.save(`Ticket_${ticket.code}.pdf`);
};

window.generateGeneralPDF = function () {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        showToast("La librería PDF aún no ha cargado.", "error");
        return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();

    doc.setFillColor(0, 119, 182);
    doc.rect(0, 0, 210, 30, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(20);
    doc.setFont("helvetica", "bold");
    doc.text("HOSPITAL REGIONAL", 105, 18, null, null, "center");

    doc.setTextColor(0, 0, 0);
    doc.setFontSize(14);
    doc.text("Reporte General de Tickets", 14, 45);

    doc.setFontSize(10);
    doc.setFont("helvetica", "normal");
    doc.text(`Generado el: ${new Date().toLocaleString()}`, 14, 52);

    const tableData = state.tickets.map(t => [
        t.code,
        t.patientName,
        t.type === 'visitor' ? 'Visitante' : 'Paciente',
        getVisitorPhone(t) || '-',
        t.areaName,
        new Date(t.timestamp).toLocaleDateString()
    ]);

    doc.autoTable({
        startY: 60,
        head: [['Código', 'Nombre', 'Tipo', 'Teléfono', 'Área', 'Fecha']],
        body: tableData,
        theme: 'striped',
        headStyles: { fillColor: [0, 119, 182] },
        styles: { fontSize: 8 }
    });

    doc.save(`Reporte_General_${Date.now()}.pdf`);
};

window.generateGeneralExcel = function () {
    if (typeof XLSX === 'undefined') {
        showToast("La librería Excel aún no ha cargado.", "error");
        return;
    }

    const tableData = state.tickets.map(t => ({
        'Código': t.code,
        'Nombre': t.patientName,
        'Tipo': t.type === 'visitor' ? 'Visitante' : 'Paciente',
        'Teléfono': getVisitorPhone(t),
        'Área': t.areaName,
        'Fecha': new Date(t.timestamp).toLocaleString()
    }));

    if(tableData.length === 0) {
        showToast("No hay datos para exportar.", "warning");
        return;
    }

    const worksheet = XLSX.utils.json_to_sheet(tableData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Tickets");

    // Ajustar el ancho de las columnas
    worksheet['!cols'] = [
        { wch: 15 }, // Código
        { wch: 30 }, // Nombre
        { wch: 15 }, // Tipo
        { wch: 16 }, // Teléfono
        { wch: 20 }, // Área
        { wch: 25 }  // Fecha
    ];

    XLSX.writeFile(workbook, `Reporte_General_${Date.now()}.xlsx`);
};

// ============================================================
// BITÁCORA Y ESCÁNER QR (MÓDULO DE RECEPCIÓN)
// ============================================================
// Este bloque gestiona el seguimiento de ingresos/salidas del personal
// hospitalario y la lectura de codigos QR desde la cámara o desde un
// campo manual. El flujo central es: escanear QR -> decodificar -> buscar
// ticket -> registrar ingreso/salida -> actualizar bitácora.
let scanStream = null;
let scanActive = false;
let scanAnimationId = null;
let scanDetector = null;
let scanDetectionBusy = false;
let lastScanFailureMessage = '';

function setScanStatus(message, state = '') {
    const status = document.getElementById('scan-status');
    if (!status) return;
    status.textContent = message;
    status.dataset.state = state;
}

function getScanFailureMessage(error) {
    const rawMessage = String(error?.message || error || '').trim();
    if (/qr expirado/i.test(rawMessage)) {
        return 'QR expirado. Solicite un nuevo pase de visita.';
    }
    if (/ya fue finalizada|no puede volver a utilizarse|qr already used/i.test(rawMessage)) {
        return 'Este QR ya fue utilizado y no puede volver a registrarse.';
    }
    return rawMessage || 'No se pudo validar el código QR.';
}

function reportScanFailure(error) {
    const message = getScanFailureMessage(error);
    lastScanFailureMessage = message;
    setScanStatus(message, 'error');
    const scanResult = document.getElementById('scan-result');
    if (scanResult) scanResult.textContent = message;
    showToast(message, 'error');
}

function renderBitacoraTable() {
    const tbody = document.getElementById('bitacora-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    const search = (document.getElementById('bitacora-search') || { value: '' }).value.toLowerCase().trim();

    const rows = state.ingressLog.slice().reverse();
    rows.forEach(entry => {
        const tr = document.createElement('tr');
        const date = entry.date || new Date(entry.entryTime).toLocaleDateString();
        const inTime = entry.entryTime ? new Date(entry.entryTime).toLocaleTimeString() : '';
        const outTime = entry.exitTime ? new Date(entry.exitTime).toLocaleTimeString() : '';
        const visitor = entry.visitorName || '';
        const dpi = entry.dpi || '';
        const patient = entry.patientName || '';
        const area = entry.areaName || '';
        const reason = entry.visitReason || '';
        const status = entry.status || (entry.exitTime ? 'Finalizado' : 'En Instalaciones');
        const user = entry.receptionUser || '';

        const searchable = `${visitor} ${dpi} ${patient} ${area}`.toLowerCase();
        if (search && !searchable.includes(search)) return;

        tr.innerHTML = `
            <td>${date}</td>
            <td>${inTime}</td>
            <td>${outTime}</td>
            <td>${visitor}</td>
            <td>${dpi}</td>
            <td>${patient}</td>
            <td>${area}</td>
            <td>${reason}</td>
            <td>${status}</td>
            <td>${user}</td>
        `;
        tbody.appendChild(tr);
    });
}

async function processScannedData(text) {
    let response;
    try {
        response = await apiRequest('/reception/scan', {
            method: 'POST',
            body: JSON.stringify({ qrString: text })
        });
    } catch (error) {
        reportScanFailure(error);
        return false;
    }

    const parsed = response?.data;
    const payload = parsed?.data && typeof parsed.data === 'object'
        ? { ...parsed, ...parsed.data }
        : parsed;
    const ticketId = payload?.id ?? null;
    const ticketCode = typeof payload?.code === 'string' ? payload.code.trim() : '';
    const visitorName = String(payload?.visitante || payload?.visitorName || '').trim();
    const dpi = String(payload?.dpi || payload?.visitorDPI || '').trim();
    const patientName = String(payload?.paciente || payload?.targetPatientName || '').trim();
    const areaName = String(payload?.area || payload?.areaName || '').trim();
    const visitReason = String(payload?.motivo || payload?.visitReason || '').trim();

    if (!payload || payload.type !== 'visitor' || ticketId === null || !ticketCode || !visitorName || !/^\d{13}$/.test(dpi) || !patientName || !areaName) {
        reportScanFailure('QR inválido: faltan datos obligatorios de la visita.');
        return false;
    }

    const existingEntries = state.ingressLog.filter(entry =>
        String(entry.ticketId) === String(ticketId)
    );
    const scan = response.scan || {};

    if (scan.action === 'entry') {
        const entryTime = scan.entryAt || new Date().toISOString();
        const openEntry = existingEntries.find(entry => entry.status === 'En Instalaciones' || !entry.exitTime);
        if (!openEntry) {
            state.ingressLog.push({
                id: Date.now(),
                ticketId,
                code: ticketCode,
                date: new Date(entryTime).toLocaleDateString(),
                entryTime,
                exitTime: null,
                visitorName,
                dpi,
                patientName,
                areaName,
                visitReason,
                receptionUser: state.currentUser ? state.currentUser.username : 'recepcion',
                status: 'En Instalaciones'
            });
        }
        addAuditEntry(state.currentUser?.username, `Ingreso registrado: ${ticketCode}`, 'recepcion', 'Ingreso');
        showToast('Ingreso registrado correctamente.', 'success');
    } else if (scan.action === 'exit') {
        const exitTime = scan.exitAt || new Date().toISOString();
        const openEntry = existingEntries.find(entry => entry.status === 'En Instalaciones' || !entry.exitTime);
        if (openEntry) {
            openEntry.exitTime = exitTime;
            openEntry.status = 'Finalizado';
        } else {
            // Si la entrada fue registrada desde otro equipo, se conserva la
            // visita completa en la bitácora de este equipo al marcar salida.
            state.ingressLog.push({
                id: Date.now(),
                ticketId,
                code: ticketCode,
                date: new Date(scan.entryAt || exitTime).toLocaleDateString(),
                entryTime: scan.entryAt || exitTime,
                exitTime,
                visitorName,
                dpi,
                patientName,
                areaName,
                visitReason,
                receptionUser: state.currentUser ? state.currentUser.username : 'recepcion',
                status: 'Finalizado'
            });
        }
        addAuditEntry(state.currentUser?.username, `Salida registrada: ${ticketCode}`, 'recepcion', 'Salida');
        showToast('Salida registrada correctamente.', 'success');
    } else {
        reportScanFailure('No se pudo determinar el estado de la visita.');
        return false;
    }

    saveState();
    renderBitacoraTable();
    const scanResult = document.getElementById('scan-result');
    if (scanResult) scanResult.textContent = `${ticketCode} - ${visitorName}`;
    return true;
}

// Punto único de entrada para cualquier origen de lectura QR (cámara o USB).
// Se conserva processScannedData para no romper llamadas existentes.
const ScannerService = {
    processing: false,
    async processQR(qrText) {
        const value = typeof qrText === 'string' ? qrText.trim() : '';
        if (!value) return false;
        if (this.processing) return false;

        this.processing = true;
        lastScanFailureMessage = '';
        try {
            return await processScannedData(value);
        } catch (error) {
            reportScanFailure(error);
            return false;
        } finally {
            this.processing = false;
        }
    }
};
window.ScannerService = ScannerService;

async function decodeQrFromPhoto(image) {
    // El detector nativo de Android/Chrome suele reconocer mejor fotos con
    // brillo, perspectiva o poco contraste. jsQR queda como respaldo.
    if (typeof window.BarcodeDetector === 'function') {
        try {
            const detector = new BarcodeDetector({ formats: ['qr_code'] });
            const codes = await detector.detect(image);
            if (codes[0]?.rawValue) return codes[0].rawValue;
        } catch (error) {
            console.debug('Detector QR nativo no disponible para la foto:', error);
        }
    }

    const largestSide = Math.max(image.naturalWidth, image.naturalHeight);
    const targetSides = [...new Set([
        Math.min(largestSide, 3072),
        Math.min(largestSide, 2048),
        Math.min(largestSide, 1280)
    ].filter(size => size > 0))];

    for (const targetSide of targetSides) {
        const scale = targetSide / largestSide;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        let context = null;
        try {
            context = canvas.getContext('2d', { willReadFrequently: true });
        } catch {
            // Safari anteriores aceptan solo la firma clásica de getContext.
            context = canvas.getContext('2d');
        }
        if (!context) context = canvas.getContext('2d');
        if (!context) continue;

        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
        let code = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'attemptBoth'
        });
        if (code?.data) return code.data;

        // Un segundo intento en blanco y negro ayuda con tickets impresos,
        // reflejos y fondos grises sin alterar la imagen original.
        if (targetSide <= 2048) {
            const contrastData = new Uint8ClampedArray(imageData.data);
            for (let index = 0; index < contrastData.length; index += 4) {
                const luminance = (contrastData[index] * 0.299)
                    + (contrastData[index + 1] * 0.587)
                    + (contrastData[index + 2] * 0.114);
                const value = luminance >= 150 ? 255 : 0;
                contrastData[index] = value;
                contrastData[index + 1] = value;
                contrastData[index + 2] = value;
            }
            code = jsQR(contrastData, imageData.width, imageData.height, {
                inversionAttempts: 'attemptBoth'
            });
            if (code?.data) return code.data;
        }
    }

    return null;
}

async function scanQrFromImage(file) {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
        showToast('Seleccione una imagen tomada con la cámara.', 'warning');
        return;
    }
    if (!window.jsQR) {
        showToast('El lector QR no está disponible todavía.', 'error');
        return;
    }

    setScanStatus('Analizando la imagen del código QR…', 'loading');
    const imageUrl = URL.createObjectURL(file);
    try {
        const image = new Image();
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('No se pudo abrir la imagen.'));
            image.src = imageUrl;
        });

        const qrText = await decodeQrFromPhoto(image);

        if (!qrText) {
            setScanStatus('No se encontró un QR legible. Acerque y enfoque mejor el código.', 'error');
            showToast('No se encontró un QR legible. Acerque el ticket, llene el encuadre y evite reflejos.', 'warning');
            return;
        }

        setScanStatus('QR detectado. Validando acceso…', 'loading');
        const processed = await ScannerService.processQR(qrText);
        if (processed) {
            setScanStatus('QR validado correctamente.', 'success');
        } else if (!lastScanFailureMessage) {
            setScanStatus('No se pudo validar el código QR.', 'error');
        }
    } catch (error) {
        console.error('No se pudo analizar la imagen QR:', error);
        setScanStatus('No se pudo analizar la imagen del QR.', 'error');
        showToast('No se pudo analizar la imagen del QR.', 'error');
    } finally {
        URL.revokeObjectURL(imageUrl);
    }
}

function requestCameraStream() {
    const preferredConstraints = {
        video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 }
        },
        audio: false
    };

    return navigator.mediaDevices.getUserMedia(preferredConstraints).catch(error => {
        // Algunos Safari y dispositivos antiguos rechazan una resolución o
        // cámara trasera concreta. Reintentar con la cámara disponible permite
        // conservar el escaneo en vez de abandonar la función.
        const canRetryWithAnyCamera = [
            'OverconstrainedError',
            'ConstraintNotSatisfiedError',
            'NotFoundError'
        ].includes(error?.name);
        if (!canRetryWithAnyCamera) throw error;
        return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    });
}

function startScan() {
    if (scanActive) return;
    const video = document.getElementById('qr-video');
    if (!video || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('La cámara no está disponible en este navegador.', 'error');
        return;
    }

    if (!window.isSecureContext && !['localhost', '127.0.0.1'].includes(window.location.hostname)) {
        showToast('Para usar la cámara móvil, abra el sistema mediante una conexión HTTPS segura.', 'warning');
        setScanStatus('La cámara móvil requiere una conexión HTTPS segura.', 'error');
        return;
    }

    setScanStatus('Solicitando acceso a la cámara…', 'loading');
    if (typeof window.BarcodeDetector !== 'function' && !window.jsQR) {
        const message = 'El lector QR no terminó de cargarse. Recargue la página y verifique la conexión.';
        setScanStatus(message, 'error');
        showToast(message, 'error');
        return;
    }

    requestCameraStream().then(async stream => {
        scanStream = stream;
        video.srcObject = stream;
        video.setAttribute('playsinline', true);
        await video.play();
        scanActive = true;
        setScanStatus('Buscando un código QR…', 'active');

        try {
            if (typeof window.BarcodeDetector === 'function') {
                scanDetector = new BarcodeDetector({ formats: ['qr_code'] });
            }
        } catch {
            scanDetector = null;
        }

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        const handleDetectedCode = async value => {
            if (!value || !scanActive) return;
            setScanStatus('QR detectado. Validando acceso…', 'loading');
            stopScan();
            const processed = await ScannerService.processQR(value);
            if (processed) {
                setScanStatus('QR validado correctamente.', 'success');
            } else if (!lastScanFailureMessage) {
                setScanStatus('No se pudo validar el código QR.', 'error');
            }
        };

        async function tick() {
            if (!scanActive) return;
            if (video.readyState === video.HAVE_ENOUGH_DATA) {
                if (scanDetector && !scanDetectionBusy) {
                    scanDetectionBusy = true;
                    try {
                        const codes = await scanDetector.detect(video);
                        if (codes[0]?.rawValue) {
                            await handleDetectedCode(codes[0].rawValue);
                            return;
                        }
                    } catch (error) {
                        console.debug('Detector QR nativo no disponible:', error);
                        scanDetector = null;
                    } finally {
                        scanDetectionBusy = false;
                    }
                } else if (window.jsQR && ctx) {
                    canvas.width = video.videoWidth;
                    canvas.height = video.videoHeight;
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    const code = jsQR(imageData.data, imageData.width, imageData.height, {
                        inversionAttempts: 'dontInvert'
                    });
                    if (code?.data) {
                        await handleDetectedCode(code.data);
                        return;
                    }
                }
            }
            scanAnimationId = requestAnimationFrame(tick);
        }
        tick();
    }).catch(err => {
        console.error('Camera error', err);
        const message = err?.name === 'NotAllowedError'
            ? 'Debe permitir el acceso a la cámara para escanear el QR.'
            : 'No se pudo acceder a la cámara: ' + (err.message || err);
        setScanStatus(message, 'error');
        showToast(message, 'error');
    });
}

function stopScan() {
    if (!scanActive) return;
    scanActive = false;
    scanDetector = null;
    scanDetectionBusy = false;
    if (scanAnimationId) cancelAnimationFrame(scanAnimationId);
    if (scanStream) {
        scanStream.getTracks().forEach(t => t.stop());
        scanStream = null;
    }
    const video = document.getElementById('qr-video');
    if (video) {
        video.pause();
        video.srcObject = null;
    }
    setScanStatus('Escaneo detenido.', 'idle');
}

// Listeners for scan UI
document.addEventListener('DOMContentLoaded', () => {
    const btnStart = document.getElementById('btn-start-scan');
    const btnStop = document.getElementById('btn-stop-scan');
    const searchInput = document.getElementById('bitacora-search');
    const btnExport = document.getElementById('btn-export-bitacora');
    const btnPrintBit = document.getElementById('btn-print-bitacora');
    const qrScannerInput = document.getElementById('qrScannerInput');
    const qrImageInput = document.getElementById('qr-image-input');
    const btnMobileQrCamera = document.getElementById('btn-mobile-qr-camera');

    if (btnStart) btnStart.addEventListener('click', () => startScan());
    if (btnStop) btnStop.addEventListener('click', () => stopScan());
    if (searchInput) searchInput.addEventListener('input', () => renderBitacoraTable());
    if (qrImageInput) {
        qrImageInput.addEventListener('change', async event => {
            const [file] = event.target.files || [];
            event.target.value = '';
            await scanQrFromImage(file);
        });
    }
    if (btnMobileQrCamera && qrImageInput) {
        btnMobileQrCamera.addEventListener('click', () => qrImageInput.click());
    }

    // La lectora USB se comporta como teclado y comparte el mismo flujo que
    // la cámara, evitando lógicas de registro distintas.
    if (qrScannerInput) {
        qrScannerInput.addEventListener('keydown', async event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const qrText = qrScannerInput.value;
            qrScannerInput.value = '';
            try {
                await ScannerService.processQR(qrText);
            } finally {
                qrScannerInput.focus();
            }
        });
    }

    if (btnExport) btnExport.addEventListener('click', () => {
        if (typeof XLSX === 'undefined') { showToast('Excel no disponible.', 'error'); return; }
        const data = state.ingressLog.map(r => ({
            Fecha: r.date || new Date(r.entryTime).toLocaleDateString(),
            Ingreso: r.entryTime ? new Date(r.entryTime).toLocaleString() : '',
            Salida: r.exitTime ? new Date(r.exitTime).toLocaleString() : '',
            Visitante: r.visitorName,
            DPI: r.dpi,
            'Teléfono': getIngressPhone(r),
            Paciente: r.patientName,
            Area: r.areaName,
            Motivo: r.visitReason || '',
            Estado: r.status || (r.exitTime ? 'Finalizado' : 'En Instalaciones'),
            Usuario: r.receptionUser
        }));
        if (data.length === 0) { showToast('No hay registros para exportar.', 'warning'); return; }
        const worksheet = XLSX.utils.json_to_sheet(data);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Bitácora');
        XLSX.writeFile(workbook, `Bitacora_${Date.now()}.xlsx`);
    });

    if (btnPrintBit) btnPrintBit.addEventListener('click', () => {
        const table = document.querySelector('.data-table');
        if (!table) return;
        const printArea = document.getElementById('print-area');
        if (printArea) {
            printArea.innerHTML = `
                <div style="padding: 20px; font-family: sans-serif; color: #000;">
                    <h2 style="margin-bottom: 8px;">HOSPITAL REGIONAL - BITÁCORA DE INGRESOS</h2>
                    <p style="color: #444; margin-bottom: 15px; font-size: 13px;">Fecha de emisión: ${new Date().toLocaleString()}</p>
                    <table style="width: 100%; border-collapse: collapse; font-size: 12px; text-align: left;">
                        ${table.innerHTML}
                    </table>
                </div>
            `;
            setTimeout(() => {
                window.print();
            }, 100);
        }
    });

    // Render initially
    renderBitacoraTable();
});
