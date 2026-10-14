# Sistema Hospitalario — guía de estructura

Esta carpeta contiene la aplicación local para registrar pacientes, visitantes,
áreas hospitalarias, validación QR y egresos. La interfaz y el servidor se
inician mediante **Abrir Sistema Hospital.bat** o el ejecutable **Hospital Demo.exe**.

## Carpetas principales

| Carpeta | Contenido | ¿Se edita normalmente? |
| --- | --- | --- |
| `Servidor/` | Servidor local, autenticación, reglas de negocio, servicios y pruebas. | Sí, solo por personal técnico. |
| `Servidor/Rutas_API/` | Conexiones de la aplicación: acceso, QR, 2FA y sincronización. | Sí, con pruebas. |
| `Servidor/Servicios/` | Lógica de datos, criptografía, respaldos y auditoría. | Sí, con pruebas. |
| `Servidor/Datos/` | Base de datos local y respaldos automáticos. Contiene información operativa. | No borrar ni modificar manualmente. |
| `Servidor/Registros/` | Registros técnicos y de auditoría. | Solo para revisión técnica. |
| `Servidor/Seguridad/` | Controles de seguridad y validación de peticiones. | Sí, con pruebas. |
| `Servidor/Pruebas/` | Pruebas automáticas que verifican que el sistema funciona. | Sí, con pruebas. |
| `Estilos/` | Diseño visual de la aplicación. | Sí. |
| `Imagenes/` | Logotipos e imágenes institucionales. | Sí, manteniendo los mismos nombres cuando estén en uso. |
| `Interfaz/` | Lógica de las pantallas que se ejecuta en el navegador. | Sí. |
| `Interfaz/vendor/` | Librerías locales para QR, PDF, Excel y calendarios. | No editar ni borrar manualmente. |
| `Iniciador_Windows/` | Código y compilados del iniciador de Windows. | Solo personal técnico. |
| `Motor_Node/` | Motor incluido para iniciar el servidor sin instalaciones adicionales. | No borrar. |
| `Respaldos_Temporales/` | Copias técnicas anteriores, separadas de los datos activos. | Conservar hasta que un responsable autorice eliminarlos. |

## Archivos de inicio y configuración

| Archivo | Función |
| --- | --- |
| `index.html` | Estructura visible de la pantalla de acceso y de todos los módulos. |
| `Interfaz/app.js` | Comportamiento de la interfaz: sesión, formularios, pacientes, visitas, egresos, QR y reportes. |
| `Estilos/style.css` | Diseño y comportamiento visual adaptable para computadora y teléfono. |
| `Servidor/server.js` | Inicia la API, sirve la interfaz y ejecuta tareas de respaldo y egresos programados. |
| `service-worker.js` | Permite instalar la interfaz como aplicación web sin guardar datos clínicos en caché. |
| `manifest.webmanifest` | Nombre, icono y configuración de instalación de la aplicación web. |

## Reglas de mantenimiento seguro

1. No renombrar estas carpetas sin actualizar las rutas del iniciador y de la interfaz.
2. Antes de cambiar lógica del sistema, ejecutar desde `Servidor/` el comando `npm test`.
3. No borrar `Servidor/Datos/`, `Servidor/Registros/`, `Iniciador_Windows/bin/` ni `Motor_Node/`: contienen datos, trazabilidad o archivos necesarios para iniciar la aplicación.
4. Las librerías de `Interfaz/vendor/` se mantienen locales para que el sistema funcione sin depender de descargas externas.

## Revisión de calidad realizada

- Se validó la sintaxis de los archivos JavaScript propios.
- Las 26 pruebas automáticas del backend finalizaron correctamente.
- Se retiraron funciones sin llamadas: un descifrado QR antiguo, utilidades de caché del DOM y controladores de elementos eliminados de la interfaz.
- La estructura y los comentarios de los archivos principales se dejaron documentados para facilitar mantenimiento futuro.
