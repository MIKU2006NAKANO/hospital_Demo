# Operación segura: datos, respaldos y HTTPS local

## Fuente oficial de datos

`DATABASE_MODE=auto` decide MySQL o JSON solo en el primer arranque y guarda la
decisión en `Servidor/Datos/storage-mode.json`. Los siguientes arranques respetan
esa fuente. Si MySQL es la fuente fijada y falla, Hospital Demo no cambia a
JSON: se detiene para evitar que ambos almacenes diverjan.

Para cambiar de JSON a MySQL (o al contrario), un administrador debe hacer una
migración probada, validar los conteos y conservar una copia verificable antes
de actualizar `storage-mode.json` o `DATABASE_MODE`. No borre ese archivo para
forzar el cambio.

## Restaurar una copia JSON

La restauración requiere autorización administrativa y debe hacerse con el
servidor detenido:

1. Conserve una copia del `Servidor/Datos/db.json` actual.
2. Elija un archivo de `Servidor/Datos/backups/` y valide que sea JSON legible.
3. Reemplace `Servidor/Datos/db.json` solo si `storage-mode.json` indica `json`.
4. Inicie Hospital Demo y compruebe `/api/status` antes de permitir registros.

La aplicación no restaura automáticamente una copia porque esa operación podría
sobrescribir ingresos legítimos posteriores.

## Respaldo MySQL

No copie archivos internos de MySQL mientras está activo. Configure una tarea
administrada en el servidor MySQL con una cuenta de respaldo de permisos mínimos
y ejecute un volcado consistente, por ejemplo:

```powershell
mysqldump --single-transaction --routines --events --databases hospital_qr > hospital_qr.sql
```

Proteja el destino con permisos de administrador y cifrado de disco; pruebe la
restauración en una base de datos de prueba antes de considerar una copia válida.

## HTTPS en red local

El lector de cámara del teléfono requiere un contexto HTTPS confiable. Hospital
Demo admite HTTPS cuando se configura lo siguiente en `Servidor/.env`:

```ini
USE_HTTPS=true
TLS_CERT_PATH=certs/hospital-demo.crt
TLS_KEY_PATH=certs/hospital-demo.key
```

Antes de activarlo:

1. Solicite un certificado a la CA interna del hospital (o cree una CA interna
   aprobada por TI). Debe incluir en SAN el DNS o la IP local usada por los
   teléfonos.
2. Instale la CA raíz en los dispositivos autorizados mediante MDM o el proceso
   de TI; compruebe que el navegador muestre el candado sin advertencias.
3. Guarde la llave privada fuera de repositorios y con acceso solo para la
   cuenta que ejecuta Hospital Demo.
4. Reinicie el backend y entre con `https://IP-DEL-EQUIPO:PUERTO/`.

No desactive validaciones de certificado, no use excepciones de navegador y no
exponga el puerto a Internet. El iniciador Windows detecta `USE_HTTPS` y usa el
mismo esquema para su verificación local.

## Instalar en un teléfono

Con HTTPS confiable activo, abra la dirección anterior en el navegador del
teléfono. En Chrome, Edge u otro navegador compatible aparecerá el botón
**Instalar aplicación** en la pantalla de acceso (o la opción de instalar del
menú del navegador). En iPhone/iPad, abra la página con Safari y seleccione
**Compartir > Añadir a pantalla de inicio**.

La aplicación instalada sigue conectándose al mismo servidor hospitalario; no
es una copia descargada de pacientes o visitas y no funciona sin red. No use
un certificado con advertencia ni una URL HTTP para este paso.
