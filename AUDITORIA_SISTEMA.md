# Auditoría técnica — Hospital Demo

Fecha: 12 de octubre de 2026

## Alcance y arquitectura revisada

El proyecto es una aplicación web estática (`index.html`, `Estilos/style.css` y
`Interfaz/app.js`) servida por un servidor Node.js/Express. El servidor autentica
usuarios, genera y verifica QR cifrados, registra entradas/salidas y sirve la
misma interfaz para teléfonos de la red local. La persistencia intenta MySQL y,
si no está disponible, usa `Servidor/Datos/db.json`. Un iniciador Windows en C#
(.NET 8) localiza `Motor_Node/node.exe`, inicia el servidor en el puerto 3000 y
abre la interfaz; además registra el inicio en la clave `Run` del usuario.

El teléfono y la computadora cargan la interfaz desde el mismo backend; el
cliente forma la URL de API usando el host actual. Desde esta revisión existe
un estado operativo compartido protegido por sesión (`/api/shared-state`) para
pacientes, pases, visitas, bitácora, áreas y auditoría local.

## Estado de funcionalidades

| Funcionalidad | Estado actual | Evidencia en el código | Mejoras necesarias |
|---|---|---|---|
| Sincronización de registros | IMPLEMENTADA CON MEJORAS PENDIENTES | `Interfaz/app.js`: `pullSharedState`, `pushSharedState`; `Servidor/Rutas_API/sharedState.js` | Propagar eliminaciones/anulaciones y mostrar su estado al usuario. |
| Actualización PC/teléfono | IMPLEMENTADA CON MEJORAS PENDIENTES | Sondeo de 5 s y actualización al recuperar foco en `Interfaz/app.js` | No es WebSocket; se debe indicar conexión, reintentos y pendientes. |
| Inicio automático del servidor | IMPLEMENTADA CON MEJORAS PENDIENTES | `Iniciador_Windows/Program.cs`: `RegisterAutoStart`, `WaitForBackend` | Tiene inicio, pero no apagado ordenado ni verificación de versión del proceso que ya ocupa el puerto. |
| Reconexión Wi‑Fi | INCOMPLETA | Reintentos del cliente y CORS calculado en `Servidor/server.js` | Recalcular orígenes locales tras cambio de red y notificar la reconexión. |
| Indicador de conexión | NO IMPLEMENTADA | No hay elemento de estado en `index.html` | Añadir un indicador discreto de sincronización/error. |
| Trabajo temporal sin conexión | IMPLEMENTADA CON MEJORAS PENDIENTES | Caché `localStorage` en `Interfaz/app.js` | Los QR y el login requieren servidor; faltan cola visible y política de conflicto. |
| Seguridad de contraseñas | INCOMPLETA | `UserService.js` usa bcrypt; `app.js` conservaba `h_users` con contraseñas planas | Eliminar ese caché de usuarios; mantener credenciales existentes y recomendar cambiar las predeterminadas. |
| Roles y permisos | IMPLEMENTADA CON MEJORAS PENDIENTES | JWT, `requireRole`, `applyRolePermissions` | Las reglas críticas están en backend; ampliar pruebas de autorización por ruta. |
| Copias de seguridad automáticas | NO IMPLEMENTADA | No hay servicio de respaldo; solo `db.json` y logs | Crear respaldo rotativo para modo JSON local. MySQL requiere una política/servicio de respaldo propio. |
| Auditoría | IMPLEMENTADA CON MEJORAS PENDIENTES | `AuditService.js`, `audit.jsonl`, tabla de auditoría | La tabla visible se sincroniza, pero falta retención/rotación del log de archivo. |
| Diseño móvil | IMPLEMENTADA CON MEJORAS PENDIENTES | Viewport, menú móvil, CSS responsive y lector QR | La cámara se bloquea correctamente en HTTP por requisitos del navegador; para cámara móvil se requiere HTTPS. |
| PWA instalable | NO IMPLEMENTADA | No existen `manifest` ni service worker | Evaluar después de definir el flujo seguro sin conexión. |
| Panel de salud del servidor | IMPLEMENTADA CON MEJORAS PENDIENTES | `/health`, `/api/status` | No se presenta como panel visible ni expone salud de copias/respaldo. |
| Prevención de duplicados | IMPLEMENTADA CON MEJORAS PENDIENTES | IDs, límite de visitas, `QRStateService` y unicidad de `qr_consumed` | La unión de estado debe considerar anulaciones para que un cliente atrasado no restaure datos. |
| Rendimiento | IMPLEMENTADA CON MEJORAS PENDIENTES | Caché de selectores y renderizados por función | `app.js` centraliza demasiadas responsabilidades; la sincronización debe evitar renderizados innecesarios. |
| Errores y estabilidad | IMPLEMENTADA CON MEJORAS PENDIENTES | Manejadores Express, `try/catch`, lanzador | Faltan cierre ordenado, escritura atómica del JSON y pruebas de integración HTTP. |
| Consistencia de datos | INCOMPLETA | MySQL/JSON, QR centralizado, estado compartido | La escritura local JSON no es atómica; las eliminaciones no se sincronizan aún. |
| Ediciones y anulaciones | INCOMPLETA | Salida de visita se actualiza por fecha; borrar área/historial es local | Implementar marcas de eliminación sincronizadas; no hay edición explícita de pacientes. |

## Funciones consolidadas que se conservan

- Autenticación JWT, hash bcrypt y limitación de intentos de login.
- 2FA TOTP con códigos de respaldo.
- QR firmado/cifrado con referencias HQR3 y vencimiento.
- Registro central de entrada, salida y bloqueo del tercer uso de un pase QR.
- Generación de PDF/Excel, filtros, reportes, roles y diseño adaptable.
- Fallback de MySQL a archivo JSON para que la instalación local siga operando.

## Hallazgos prioritarios y cambios justificados

1. **Crítico:** `h_users` almacenaba usuarios y contraseñas sin hash en el
   navegador aunque la autenticación ya es de backend. Se retirará ese caché,
   sin alterar cuentas ni contraseñas existentes.
2. **Alto:** el estado compartido une altas y cambios, pero no eliminaciones.
   Se agregarán marcas de anulación para áreas e historial, para impedir que un
   dispositivo atrasado vuelva a publicar registros eliminados.
3. **Alto:** el archivo JSON local se sobrescribe directamente y no existe
   respaldo. Se incorporará escritura atómica y copias rotativas solo en el
   modo local. No se tocarán datos existentes.
4. **Medio:** no hay señal visible de conexión. Se añadirá un indicador
   pequeño, sin crear pestañas ni rediseñar pantallas.
5. **Medio:** los orígenes CORS se calculan una vez al iniciar el servidor;
   se refrescarán para tolerar el cambio de red Wi‑Fi.

## Límites de verificación

Se revisó el código y se ejecutarán pruebas automatizadas del backend. No se
afirma prueba física de cámara, red Wi‑Fi, impresora, ejecutable Windows ni un
teléfono, porque requieren el equipo o la red real. Tampoco se migrará la
contraseña predeterminada ni se eliminarán datos durante esta mejora.

## Implementación aplicada después de la auditoría

- Se eliminó el caché legado `h_users` y el código que guardaba contraseñas en
  texto plano dentro del navegador. Los usuarios siguen viniendo de la API y
  sus cuentas existentes no se modificaron.
- Se agregaron marcas de anulación sincronizadas para áreas, tickets y visitas.
  Una copia local vieja ya no puede restaurar un dato que otro equipo eliminó.
- La escritura de `db.json` ahora usa un archivo temporal y reemplazo atómico;
  se agregó respaldo rotativo para el modo JSON local. El primer respaldo se
  comprobó en `Servidor/Datos/backups/`. La instalación MySQL continúa requiriendo
  una política de respaldo propia del servidor MySQL.
- Se añadió un indicador discreto de estado de sincronización, con estados de
  conexión, pendiente, guardando, sincronizado y sin conexión, visible tanto
  en escritorio como en el encabezado móvil.
- CORS vuelve a calcular las IP locales al validar cada solicitud, de modo que
  una reconexión Wi‑Fi no conserva solamente la IP que existía al iniciar.

### Verificación ejecutada

- Sintaxis de frontend y de todos los módulos backend modificados: correcta.
- Compilación del iniciador Windows .NET 8: correcta, sin advertencias ni
  errores.
- `npm test`: 20 pruebas aprobadas.
- Prueba nueva `Servidor/Pruebas/shared_state.test.js`: valida altas desde PC y
  teléfono, fusión de contadores y permanencia de anulaciones frente a una
  caché atrasada.
- No se realizaron pruebas físicas de teléfono, impresora, cámara HTTPS,
  cambio real de Wi‑Fi ni MySQL remoto.
