# Continuación de mejoras — Hospital Demo

Fecha: 12 de octubre de 2026

## Cambios implementados

### Sincronización

Se conservaron el sondeo autenticado de cinco segundos, la actualización al
recuperar foco, el estado visual y las anulaciones sincronizadas. No se añadió
WebSocket/Socket.IO en esta fase: la aplicación usa JWT en el encabezado HTTP,
y agregar un socket exige un mecanismo adicional de autenticación, renovación,
reconexión y autorización de eventos. Duplicarlo sobre el sondeo podría causar
escrituras y renderizados repetidos. El sondeo actual ya tiene recuperación de
red y no transmite datos sin autenticación.

Para una futura sincronización instantánea, debe sustituirse —no combinarse— el
sondeo por Socket.IO con validación JWT en el handshake, eventos por revisión,
permisos por rol y una prueba de carga. No se debe pasar el token por URL.

### Fuente oficial de datos

`DatabaseService` fija la fuente oficial en
`Servidor/Datos/storage-mode.json`:

- Si la fuente es JSON, continúa usando la base local y sus respaldos.
- Si MySQL es la fuente oficial y no está disponible, el backend se detiene
  con un error claro; no escribe en JSON.
- Un cambio de fuente requiere migración validada y autorización, no una
  conmutación automática.

Esto evita la divergencia de registros solicitada. La política se configura
con `DATABASE_MODE=auto|mysql|json` y se explica en
[OPERACION_SEGURA.md](OPERACION_SEGURA.md).

### Servidor e iniciador Windows

El backend ahora cierra de forma ordenada ante `SIGINT` o `SIGTERM`, detiene la
tarea de respaldos y cierra el pool MySQL. El iniciador .NET verifica
`/health` y `/api/status` antes de reutilizar una instancia; si el puerto está
ocupado por algo que no identifica como Hospital Demo, no termina ese proceso.
Registra incidentes en `Servidor/Registros/launcher.log` y almacena el PID del
servidor que inició en `Servidor/Registros/backend.pid`.

### Seguridad, caché y HTTPS

Las respuestas `/api` envían `Cache-Control: no-store, private`. Las API de
estado, usuarios, QR y recepción conservan autenticación y verificación de rol
en backend; CORS no se usa como control de acceso.

Se implementó HTTPS opcional mediante `USE_HTTPS=true`, `TLS_CERT_PATH` y
`TLS_KEY_PATH`. No se generan certificados autofirmados ni se omiten sus
validaciones: el procedimiento para una CA confiable y dispositivos móviles
autorizados está documentado en [OPERACION_SEGURA.md](OPERACION_SEGURA.md).

### Aplicación instalable en teléfonos (PWA)

La interfaz ahora declara una PWA instalable con nombre e icono institucional.
En navegadores compatibles aparece **Instalar aplicación** en el acceso; en
Safari de iPhone/iPad explica el uso de **Compartir > Añadir a pantalla de
inicio**. La app instalada abre la misma dirección central, por lo que conserva
la autenticación y la sincronización existentes.

El service worker no guarda respuestas, páginas, sesiones, QR, pacientes ni
visitas. `manifest.webmanifest`, `service-worker.js`, la página raíz y `/api`
se sirven con política de no caché. Para instalarla en un teléfono se requiere
abrir la dirección HTTPS con certificado confiable descrita en
[OPERACION_SEGURA.md](OPERACION_SEGURA.md); HTTP local no habilita una PWA
instalable ni cámara en la mayoría de navegadores móviles.

### Compatibilidad de navegadores

El cliente usa el mismo origen (`window.location.origin`) para la API. Esto
elimina el intento anterior de llamar a HTTP cuando la interfaz se abría por
HTTPS, que los navegadores bloqueaban como contenido mixto de forma desigual.

Las librerías críticas de fechas, generación/lectura QR, PDF y Excel se
incluyeron fijadas en `Interfaz/vendor/`; no se cargan desde CDNs externos. Para el
lector QR se conserva el detector nativo cuando existe y `jsQR` como respaldo
local para Firefox y Safari. La cámara reintenta con la cámara disponible si
un navegador rechaza la preferencia de lente trasera o resolución.

El estado visual de sincronización también reintenta enviar los cambios sucios
al recuperar foco, al volver la red y en cada ciclo de cinco segundos. Esto
evita que un temporizador limitado por un navegador deje el aviso en
"Pendiente de sincronizar" sin volver a intentar el envío.

La matriz de soporte, requisitos y protocolo de prueba física se documentan en
[NAVEGADORES_COMPATIBLES.md](NAVEGADORES_COMPATIBLES.md).

## Verificación ejecutada

- Sintaxis de los módulos JavaScript modificados: correcta.
- Compilación del iniciador .NET 8: correcta y sin advertencias.
- `npm test`: 21 pruebas aprobadas.
- Sintaxis de la PWA y manifiesto instalable: correcta.
- Validación automatizada de los recursos locales y rutas de compatibilidad:
  correcta.
- Prueba de fusión/anulación entre dos clientes: aprobada.
- Simulación de indisponibilidad MySQL con MySQL como fuente oficial: aprobada;
  confirmó que JSON no se activa.

## Pendiente y límites conocidos

- No se probó un teléfono, la instalación PWA real, cámara, impresora, HTTPS
  con una CA real, cambio de Wi‑Fi, puerto ocupado por una aplicación externa
  ni MySQL remoto real. Se requiere probar físicamente Chrome/Edge, Firefox y
  Safari en los dispositivos que usará el hospital antes de desplegar.
- La restauración JSON es manual y autorizada; se documentó para impedir que
  una restauración automática sobrescriba registros recientes.
- El respaldo de MySQL requiere una tarea administrativa con `mysqldump` o la
  solución corporativa de la base de datos; no se copian archivos vivos de
  MySQL.
- La PWA se diseñó sin modo offline ni caché de datos clínicos. Si se solicita
  trabajo sin conexión, debe diseñarse por separado con cifrado local, cierre
  de sesión y una cola de sincronización auditada.
- La aplicación conserva sesión del navegador para no alterar el flujo actual.
  En instalaciones con datos sensibles se recomienda completar HTTPS y evaluar
  migrar a cookies `HttpOnly` con protección CSRF.
- Las cuentas iniciales deben ser sustituidas o deshabilitadas por un
  administrador autorizado. No se imprimen ni se registran sus contraseñas.
