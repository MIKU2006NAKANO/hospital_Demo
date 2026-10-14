/*
 * PWA deliberadamente sin caché.
 *
 * El sistema gestiona datos de pacientes, visitantes y sesiones. Interceptar
 * fetch o usar Cache Storage podría dejar información sensible en el teléfono
 * o mostrar una versión desactualizada. El worker solo habilita la instalación
 * y toma control de inmediato al actualizarse.
 */
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

// Se registra el manejador para compatibilidad de instalación con navegadores
// anteriores, pero no se usa respondWith: cada solicitud continúa por red y
// no entra en Cache Storage.
self.addEventListener('fetch', () => {});
