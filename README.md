# Facturación de vehículos

Aplicación Astro con SSR en Vercel para generar y descargar facturas desde una plantilla privada.

## Configuración

1. Copia `.env.example` a `.env` y rellena `APP_PASSWORD_HASH` y `APP_SESSION_SECRET`.
2. Ejecuta `npm install` y `npm run dev`.
3. En Vercel, configura las mismas variables antes de desplegar.

Genera un hash para otra contraseña con `node --input-type=module -e "import { pbkdf2Sync, randomBytes } from 'node:crypto'; const salt = randomBytes(16); console.log(Buffer.concat([salt, pbkdf2Sync(process.argv[1], salt, 310000, 32, 'sha256')]).toString('base64'))" "tu contraseña"`. Genera `APP_SESSION_SECRET` con `node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('base64'))"`.

El login bloquea una dirección tras 3 contraseñas incorrectas durante 15 minutos. En Vercel el contador está en memoria por instancia; para que el límite sea compartido entre todas las instancias hace falta un almacén persistente.

La plantilla está en `src/data/plantilla.xlsx`, fuera de los archivos públicos, porque parte de una factura real. El navegador recuerda los campos del formulario en `localStorage`; «Borrar datos guardados» los elimina de ese dispositivo.

## Copia automática en Google Drive

Cada factura que se descarga se sube también a Google Drive, a la carpeta `Facturas` (se crea sola la primera vez). Si se vuelve a generar la misma factura, se sustituye el archivo y Drive guarda la versión anterior en su historial. Si la subida falla, la descarga sigue funcionando y el formulario avisa del motivo.

Se usa la API oficial de Drive con OAuth y el permiso `drive.file`: la app solo ve los archivos y carpetas que ella misma crea, no el resto de tu Drive.

### Configuración (una sola vez)

1. En https://console.cloud.google.com crea un proyecto (por ejemplo «Facturas Fran»).
2. **APIs y servicios → Biblioteca**: busca **Google Drive API** y pulsa **Habilitar**.
3. **APIs y servicios → Pantalla de consentimiento de OAuth** (o **Google Auth Platform**): tipo **Externo**, nombre de la app, tu correo como contacto. En **Público / Audiencia**, pulsa **Publicar app** para pasarla a **En producción**. Si se queda en «Prueba», Google anula el permiso a los 7 días.
4. **APIs y servicios → Credenciales → Crear credenciales → ID de cliente de OAuth**, tipo **App de escritorio**. Copia el **ID de cliente** y el **Secreto de cliente** al `.env` como `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.
5. Ejecuta `npm run google:auth`. Se abre Google: entra con tu cuenta y acepta. Si aparece «Google no ha verificado esta aplicación», pulsa **Configuración avanzada → Ir a … (no seguro)**: es tu propia app. El script guarda `GOOGLE_REFRESH_TOKEN` en el `.env`.
6. Comprueba con `npm run check:drive`, que sube `PRUEBA_CONEXION.txt` a la carpeta.
7. En Vercel, añade `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (y opcionalmente `GOOGLE_DRIVE_FOLDER`) y vuelve a desplegar.

El permiso no caduca. Solo deja de valer si lo retiras en https://myaccount.google.com/permissions, si pasan 6 meses sin generar ninguna factura o si la app vuelve a modo «Prueba»; en ese caso el formulario lo avisa y basta con repetir el paso 5. Sin las variables `GOOGLE_*` la copia se desactiva.

## Comprobación

`npm run check:template` comprueba el mapeo de celdas, que los estilos de la plantilla se conservan y que las sesiones no se pueden falsificar.