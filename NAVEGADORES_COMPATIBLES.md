# Compatibilidad de navegadores

Hospital Demo soporta las versiones actuales, con actualizaciones de seguridad,
de Chrome/Chromium, Microsoft Edge, Firefox y Safari, tanto en computadoras
como en teléfonos. No se admite Internet Explorer ni navegadores sin soporte
actual de seguridad.

## Funciones y alternativas

| Función | Chrome / Edge | Firefox | Safari iPhone / Mac |
| --- | --- | --- | --- |
| Registro, pacientes, visitantes, reportes y sincronización | Compatible | Compatible | Compatible |
| QR mostrado e impreso | Compatible | Compatible | Compatible |
| Cámara para QR | Detector nativo o lector local | Lector local jsQR | Lector local jsQR, con alternativa de foto |
| Elegir foto de QR | Compatible | Compatible | Compatible |
| PDF, Excel e impresión | Compatible | Compatible | Compatible; el sistema puede mostrar el archivo para compartir/guardar según Safari |
| Instalación como aplicación | Botón o menú del navegador | Menú del navegador si ofrece instalación | **Compartir > Añadir a pantalla de inicio** |

Las librerías para fechas, QR, PDF y Excel se incluyen en `Interfaz/vendor/`; no se
descargan al abrir la aplicación. El cliente también usa el mismo origen del
backend para la API, por lo que una página HTTPS nunca intenta enviar datos a
HTTP.

## Requisitos en teléfono

1. Use HTTPS con certificado confiable instalado por TI. Es obligatorio para
   cámara e instalación como aplicación fuera de `localhost`.
2. Abra el sistema con la dirección HTTPS proporcionada por Hospital Demo.
3. Permita la cámara solo al navegador o aplicación instalada del hospital.
4. Mantenga el navegador actualizado. Si no puede abrir la cámara, use
   **Escanear QR con cámara** para tomar/elegir una foto como alternativa.

## Validación antes de entregar

Pruebe con una cuenta autorizada en Chrome/Edge, Firefox y Safari si hay
iPhone/iPad en uso: iniciar sesión, registrar un paciente/visitante, confirmar
la sincronización en otro equipo, generar y leer QR por cámara y foto, emitir
PDF/Excel e imprimir. Las pruebas automáticas validan los archivos y rutas,
pero no sustituyen esa prueba física de cámara, impresora y certificados.
