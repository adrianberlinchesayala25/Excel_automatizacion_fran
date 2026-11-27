/**
 * Copia de las facturas en Google Drive con la API oficial (Drive v3).
 *
 * Autenticación: OAuth 2.0 con un refresh token que se obtiene una sola vez con `npm run google:auth`
 * y no caduca mientras no se revoque el acceso ni pasen 6 meses sin usarlo.
 *
 * Permiso pedido: `drive.file`, que solo deja a la app ver y tocar los archivos y carpetas que ella misma crea;
 * no tiene acceso al resto de tu Drive.
 */

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export class DriveError extends Error {}
class NetworkError extends Error {}

export interface DriveCredentials {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
}

export interface DriveUploadResult {
	folder: string;
	name: string;
	link?: string;
}

/** Escapa un valor para usarlo entre comillas simples en una consulta `q` de Drive. */
export function driveQueryString(value: string) {
	return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

async function call(url: string, init: RequestInit, step: string) {
	let response: Response;
	try {
		response = await fetch(url, init);
	} catch (error) {
		throw new NetworkError(step, { cause: error });
	}
	const body = (await response.json().catch(() => ({}))) as Record<string, any>;
	if (!response.ok) {
		if (body.error === 'invalid_grant') {
			throw new DriveError('Google Drive ha retirado el permiso de la app. Vuelve a ejecutar npm run google:auth.');
		}
		if (body.error === 'invalid_client') throw new DriveError('El GOOGLE_CLIENT_ID o GOOGLE_CLIENT_SECRET no es válido.');
		if (response.status >= 500 || response.status === 429) throw new NetworkError(`${step}: ${response.status}`);
		const detail = typeof body.error === 'object' ? body.error?.message : body.error_description ?? body.error;
		throw new DriveError(`Google Drive respondió ${response.status} en ${step}${detail ? `: ${detail}` : ''}.`);
	}
	return body;
}

export async function getAccessToken(credentials: DriveCredentials, signal?: AbortSignal) {
	const body = await call(
		TOKEN_URL,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: credentials.clientId,
				client_secret: credentials.clientSecret,
				refresh_token: credentials.refreshToken,
				grant_type: 'refresh_token',
			}),
			signal,
		},
		'la autorización',
	);
	if (typeof body.access_token !== 'string') throw new DriveError('Google no devolvió un token de acceso.');
	return body.access_token;
}

async function findOne(token: string, query: string, signal: AbortSignal) {
	const url = `${FILES_URL}?${new URLSearchParams({ q: query, fields: 'files(id,name,webViewLink)', pageSize: '1', spaces: 'drive' })}`;
	const body = await call(url, { headers: { Authorization: `Bearer ${token}` }, signal }, 'la búsqueda');
	return (body.files?.[0] ?? null) as { id: string; name: string; webViewLink?: string } | null;
}

async function folderId(token: string, name: string, signal: AbortSignal) {
	const existing = await findOne(
		token,
		`name = ${driveQueryString(name)} and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`,
		signal,
	);
	if (existing) return existing.id;
	const created = await call(
		`${FILES_URL}?fields=id`,
		{
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: ['root'] }),
			signal,
		},
		'la creación de la carpeta',
	);
	return created.id as string;
}

async function attemptUpload(file: Uint8Array, filename: string, credentials: DriveCredentials, folder: string, mimeType: string, signal: AbortSignal) {
	const token = await getAccessToken(credentials, signal);
	const parent = await folderId(token, folder, signal);
	const auth = { Authorization: `Bearer ${token}` };
	const existing = await findOne(token, `name = ${driveQueryString(filename)} and ${driveQueryString(parent)} in parents and trashed = false`, signal);

	let result: Record<string, any>;
	if (existing) {
		// Misma factura generada otra vez: se sustituye el contenido y Drive guarda la versión anterior en su historial.
		result = await call(
			`${UPLOAD_URL}/${existing.id}?uploadType=media&fields=id,name,webViewLink`,
			{ method: 'PATCH', headers: { ...auth, 'Content-Type': mimeType }, body: file, signal },
			'la subida',
		);
	} else {
		const boundary = `factura-${crypto.randomUUID()}`;
		const metadata = JSON.stringify({ name: filename, parents: [parent] });
		const body = new Blob([
			`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
			`--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
			file,
			`\r\n--${boundary}--`,
		]);
		result = await call(
			`${UPLOAD_URL}?uploadType=multipart&fields=id,name,webViewLink`,
			{ method: 'POST', headers: { ...auth, 'Content-Type': `multipart/related; boundary=${boundary}` }, body, signal },
			'la subida',
		);
	}
	return { folder, name: String(result.name ?? filename), link: typeof result.webViewLink === 'string' ? result.webViewLink : undefined };
}

export async function uploadToDrive(
	file: Uint8Array,
	filename: string,
	options: DriveCredentials & { folder?: string; mimeType?: string; timeoutMs?: number },
): Promise<DriveUploadResult> {
	const signal = AbortSignal.timeout(options.timeoutMs ?? 20_000);
	const folder = options.folder?.trim().replace(/^\/+|\/+$/g, '') || 'Facturas';
	const mimeType = options.mimeType ?? XLSX_MIME;
	const toDriveError = (error: unknown) => {
		if (error instanceof DriveError) return error;
		if (signal.aborted) return new DriveError('Google Drive tardó demasiado en responder.', { cause: error });
		return new DriveError('No se pudo conectar con Google Drive.', { cause: error });
	};
	try {
		return await attemptUpload(file, filename, options, folder, mimeType, signal);
	} catch (error) {
		// Un fallo de red o un error temporal de Google se reintenta una vez.
		if (!(error instanceof NetworkError) || signal.aborted) throw toDriveError(error);
		try {
			return await attemptUpload(file, filename, options, folder, mimeType, signal);
		} catch (retryError) {
			throw toDriveError(retryError);
		}
	}
}
