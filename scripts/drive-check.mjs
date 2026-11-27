// Prueba real de la conexión con Google Drive: sube un archivo de texto pequeño a la carpeta configurada.
// Uso: npm run check:drive   (lee las variables GOOGLE_* del .env)
import { uploadToDrive } from '../src/lib/google-drive.ts';

const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REFRESH_TOKEN: refreshToken } = process.env;
if (!clientId || !clientSecret || !refreshToken) {
	console.error('Faltan GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET o GOOGLE_REFRESH_TOKEN en el .env (el último lo crea npm run google:auth).');
	process.exit(1);
}
const content = new TextEncoder().encode(`Prueba de conexión del automatizador de facturas: ${new Date().toISOString()}\n`);
try {
	const { folder, name, link } = await uploadToDrive(content, 'PRUEBA_CONEXION.txt', {
		clientId, clientSecret, refreshToken, folder: process.env.GOOGLE_DRIVE_FOLDER, mimeType: 'text/plain',
	});
	console.log(`OK: archivo de prueba subido a Google Drive en ${folder}/${name}${link ? `\n${link}` : ''}`);
} catch (error) {
	console.error(`ERROR: ${error instanceof Error ? error.message : error}`);
	if (error instanceof Error && error.cause) console.error('Causa:', error.cause);
	process.exit(1);
}
