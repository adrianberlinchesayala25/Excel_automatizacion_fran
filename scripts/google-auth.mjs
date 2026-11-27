// Autoriza una vez la app a guardar facturas en tu Google Drive y deja GOOGLE_REFRESH_TOKEN en el .env.
// Uso: npm run google:auth   (necesita GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en el .env)
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DRIVE_SCOPE } from '../src/lib/google-drive.ts';

const envPath = new URL('../.env', import.meta.url);
const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
	console.error('Faltan GOOGLE_CLIENT_ID y/o GOOGLE_CLIENT_SECRET en el .env.');
	process.exit(1);
}

const state = randomBytes(16).toString('hex');
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

/** Sustituye (o añade) una variable en el .env sin tocar el resto de líneas. */
async function saveEnv(name, value) {
	let text = '';
	try { text = await readFile(envPath, 'utf8'); } catch { /* .env nuevo */ }
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	if (lines.at(-1) === '') lines.pop();
	const index = lines.findIndex((line) => line.startsWith(`${name}=`));
	if (index === -1) lines.push(`${name}=${value}`);
	else lines[index] = `${name}=${value}`;
	await writeFile(envPath, lines.join(eol) + eol);
}

const server = createServer(async (request, response) => {
	const url = new URL(request.url ?? '/', 'http://127.0.0.1');
	if (url.pathname !== '/') { response.writeHead(404).end(); return; }
	const finish = (status, message) => {
		response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
		response.end(`<!doctype html><meta charset="utf-8"><title>Google Drive</title><body style="font-family:sans-serif;padding:40px"><h2>${message}</h2><p>Ya puedes cerrar esta pestaña.</p>`);
		server.close();
	};
	if (url.searchParams.get('state') !== state) return finish(400, 'Respuesta no válida, vuelve a ejecutar npm run google:auth.');
	if (url.searchParams.get('error')) {
		console.error(`Google devolvió: ${url.searchParams.get('error')}`);
		process.exitCode = 1;
		return finish(400, 'No se concedió el permiso.');
	}
	try {
		const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				code: url.searchParams.get('code') ?? '', client_id: clientId, client_secret: clientSecret,
				redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier,
			}),
		});
		const tokens = await tokenResponse.json();
		if (!tokenResponse.ok || !tokens.refresh_token) throw new Error(tokens.error_description ?? tokens.error ?? 'Google no devolvió un refresh token.');
		await saveEnv('GOOGLE_REFRESH_TOKEN', tokens.refresh_token);
		console.log('OK: GOOGLE_REFRESH_TOKEN guardado en el .env. Prueba la subida con: npm run check:drive');
		finish(200, 'Google Drive conectado ✔');
	} catch (error) {
		console.error(`ERROR: ${error instanceof Error ? error.message : error}`);
		process.exitCode = 1;
		finish(500, 'No se pudo completar la conexión. Mira la terminal.');
	}
});

let redirectUri = '';
server.listen(0, '127.0.0.1', () => {
	redirectUri = `http://127.0.0.1:${server.address().port}`;
	const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
		client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: DRIVE_SCOPE,
		access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256',
	})}`;
	console.log('Abre este enlace, entra con tu cuenta de Google y acepta el permiso:\n');
	console.log(authUrl + '\n');
	if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', authUrl.replace(/&/g, '^&')], { stdio: 'ignore', detached: true }).unref();
});
