import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import JSZip from 'jszip';
import XlsxPopulate from 'xlsx-populate';
import { buildInvoiceWorkbook, splitVat } from '../src/lib/invoice-workbook.ts';
import { buildInvoicePdf } from '../src/lib/invoice-pdf.ts';
import { PDFDocument } from 'pdf-lib';
import {
	clearLoginAttempts,
	createSessionToken,
	hashPassword,
	isLoginLocked,
	isValidSession,
	loginLockoutSeconds,
	matchesPassword,
	recordFailedLogin,
} from '../src/lib/auth.ts';

test('invoice values replace template data and preserve each target cell style', async () => {
	const template = await readFile(new URL('../src/data/plantilla.xlsx', import.meta.url));
	const original = await XlsxPopulate.fromDataAsync(template);
	const originalSheet = original.sheet(0);
	const targets = ['J8', 'J11', 'C11', 'C12', 'C13', 'C14', 'C17', 'C21', 'J17', 'J34', 'J36'];
	const styleKeys = ['bold', 'italic', 'fontSize', 'fontFamily', 'horizontalAlignment', 'verticalAlignment', 'wrapText', 'numberFormat'];
	const styles = Object.fromEntries(targets.map((address) => [address, originalSheet.cell(address).style(styleKeys)]));
	const generated = await buildInvoiceWorkbook(template, {
		invoiceNumber: 'FTEST', date: '05/11/2026', customerName: 'Cliente de prueba', taxId: 'B12345678',
		address: 'Calle de prueba 1', city: 'Alcalá de Henares', province: 'Madrid', brand: 'RENAULT', model: 'CAPTUR', modelYear: 2020, registration: '6732-JKM', mileage: '123.456', price: 2500.5, rebu: true,
	});
	const result = await XlsxPopulate.fromDataAsync(generated);
	const sheet = result.sheet(0);
	const expected = {
		J8: 'FTEST', J11: '05/11/2026', C11: 'Cliente de prueba', C12: 'B12345678',
		C13: 'Calle de prueba 1', C14: 'ALCALÁ DE HENARES(MADRID)', C17: 'RENAULT CAPTUR AÑO 2020 MATRICULA 6732-JKM', C21: 'KILOMETRAJE 123.456KM',
		J17: 2500.5, J34: 2500.5, J36: 2500.5,
	};
	for (const [address, value] of Object.entries(expected)) {
		assert.equal(sheet.cell(address).value(), value, `${address} value`);
		assert.deepEqual(sheet.cell(address).style(styleKeys), styles[address], `${address} style`);
	}
	const inputZip = await JSZip.loadAsync(template);
	const outputZip = await JSZip.loadAsync(generated);
	const drawingPath = 'xl/drawings/drawing1.xml';
	const originalDrawing = await inputZip.file(drawingPath).async('string');
	const outputDrawing = await outputZip.file(drawingPath).async('string');
	assert.equal(outputDrawing, originalDrawing.replace('<a:t>Cliente</a:t>', '<a:t>Cliente:</a:t>'));
	assert.equal(sheet.cell('J35').value(), undefined, 'REBU leaves VAT empty');
	assert.equal(sheet.cell('C31').value(), 'VEHICULO SUJETO A REBU CARECE DE GARANTIA');
});

test('non-REBU invoices take the price as the total with 21% VAT and split out the base', async () => {
	const template = await readFile(new URL('../src/data/plantilla.xlsx', import.meta.url));
	const generated = await buildInvoiceWorkbook(template, {
		invoiceNumber: 'F1064', date: '07/11/2026', customerName: 'Cliente de prueba', taxId: '00000000-T',
		address: 'Calle de prueba 1', city: 'Toledo', province: 'Toledo', brand: 'BMW', model: '740D', modelYear: 2018, registration: '7816-KCB', mileage: '230.000', price: 26015, rebu: false,
	});
	const sheet = (await XlsxPopulate.fromDataAsync(generated)).sheet(0);
	assert.equal(sheet.cell('J17').value(), 26015);
	assert.equal(sheet.cell('J34').value(), 21500);
	assert.equal(sheet.cell('J35').value(), 4515);
	assert.equal(sheet.cell('J36').value(), 26015);
	assert.equal(sheet.cell('C31').value(), 'VEHICULO CARECE DE GARANTIA');
	assert.equal(sheet.cell('C14').value(), 'TOLEDO(TOLEDO)');
	assert.deepEqual(splitVat(21499.99), { base: 17768.59, vat: 3731.4, total: 21499.99 });
	assert.deepEqual(splitVat(12100), { base: 10000, vat: 2100, total: 12100 });
	for (const price of [0.01, 1, 99.99, 6100, 12345.67, 99999.99]) {
		const { base, vat, total } = splitVat(price);
		assert.equal(total, price, `${price} keeps the total typed`);
		assert.equal(Math.round((base + vat) * 100), Math.round(total * 100), `${price} adds up`);
		assert.ok(Math.abs(Math.round(vat * 100) - Math.round(base * 100) * 0.21) <= 1, `${price} VAT is 21% of the base`);
	}
});

test('password verifier is salted base64 and session tokens are signed and expire', () => {
	const now = Date.now();
	const hash = hashPassword('correct');
	assert.match(hash, /^[A-Za-z0-9+/]{64}$/);
	assert.notEqual(hash, 'correct');
	assert.equal(matchesPassword('correct', hash), true);
	assert.equal(matchesPassword('incorrect', hash), false);
	assert.equal(matchesPassword('correct', 'not-a-hash'), false);
	const token = createSessionToken('a-test-secret', now);
	assert.equal(isValidSession(token, 'a-test-secret', now + 1000), true);
	assert.equal(isValidSession(`${token}x`, 'a-test-secret', now), false);
	assert.equal(isValidSession(token, 'another-secret', now), false);
	assert.equal(isValidSession(token, 'a-test-secret', now + 8 * 60 * 60 * 1000 + 1), false);
});

test('three failed logins lock an identifier for fifteen minutes', () => {
	const identifier = 'auth-lockout-test';
	const now = Date.now();
	clearLoginAttempts(identifier);
	assert.equal(recordFailedLogin(identifier, now), false);
	assert.equal(recordFailedLogin(identifier, now + 1000), false);
	assert.equal(recordFailedLogin(identifier, now + 2000), true);
	assert.equal(isLoginLocked(identifier, now + 3000), true);
	assert.equal(loginLockoutSeconds(identifier, now + 3000), 899);
	assert.equal(isLoginLocked(identifier, now + 15 * 60 * 1000 + 2000), false);
});

function mockGoogle(t, { existingFile = false, failOnce = false, tokenError } = {}) {
	const calls = [];
	let failed = false;
	t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
		const url = new URL(String(input));
		calls.push({ url, init });
		const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
		if (url.host === 'oauth2.googleapis.com') {
			if (failOnce && !failed) { failed = true; throw new TypeError('fetch failed'); }
			return tokenError ? json({ error: tokenError }, 400) : json({ access_token: 'AT' });
		}
		const q = url.searchParams.get('q') ?? '';
		if (init.method === undefined && q.includes("mimeType = 'application/vnd.google-apps.folder'")) return json({ files: [] });
		if (init.method === 'POST' && url.pathname === '/drive/v3/files') return json({ id: 'FOLDER1' });
		if (init.method === undefined && q.includes("'FOLDER1' in parents")) return json({ files: existingFile ? [{ id: 'FILE1', name: 'F1.xlsx' }] : [] });
		if (url.pathname.startsWith('/upload/drive/v3/files')) return json({ id: 'FILE1', name: 'F1.xlsx', webViewLink: 'https://drive.google.com/file/d/FILE1' });
		throw new Error(`unexpected ${init.method ?? 'GET'} ${url}`);
	});
	return calls;
}

const driveCredentials = { clientId: 'CID', clientSecret: 'CS', refreshToken: 'RT' };

test('Google Drive upload creates the folder and uploads a new file as multipart', async (t) => {
	const { uploadToDrive, driveQueryString } = await import('../src/lib/google-drive.ts');
	assert.equal(driveQueryString(String.raw`O'Brien\x`), String.raw`'O\'Brien\\x'`);
	const calls = mockGoogle(t);
	const result = await uploadToDrive(new TextEncoder().encode('hello'), 'F1.xlsx', { ...driveCredentials, folder: '/Facturas/' });
	assert.deepEqual(result, { folder: 'Facturas', name: 'F1.xlsx', link: 'https://drive.google.com/file/d/FILE1' });
	const token = new URLSearchParams(String(calls[0].init.body));
	assert.equal(token.get('grant_type'), 'refresh_token');
	assert.equal(token.get('refresh_token'), 'RT');
	assert.equal(JSON.parse(calls[2].init.body).name, 'Facturas');
	const upload = calls.at(-1);
	assert.equal(upload.url.searchParams.get('uploadType'), 'multipart');
	assert.equal(upload.init.headers.Authorization, 'Bearer AT');
	const body = await upload.init.body.text();
	assert.match(body, /"parents":\["FOLDER1"\]/);
	assert.match(body, /\r\n\r\nhello\r\n--factura-/);
});

test('Google Drive upload replaces an invoice that already exists', async (t) => {
	const { uploadToDrive } = await import('../src/lib/google-drive.ts');
	const calls = mockGoogle(t, { existingFile: true });
	await uploadToDrive(new Uint8Array([1, 2]), 'F1.xlsx', driveCredentials);
	const upload = calls.at(-1);
	assert.equal(upload.init.method, 'PATCH');
	assert.equal(upload.url.pathname, '/upload/drive/v3/files/FILE1');
});

test('Google Drive upload retries a network failure once and explains a revoked grant', async (t) => {
	const { uploadToDrive, DriveError } = await import('../src/lib/google-drive.ts');
	mockGoogle(t, { failOnce: true });
	assert.equal((await uploadToDrive(new Uint8Array([1]), 'F1.xlsx', driveCredentials)).name, 'F1.xlsx');
	t.mock.restoreAll();
	mockGoogle(t, { tokenError: 'invalid_grant' });
	await assert.rejects(uploadToDrive(new Uint8Array([1]), 'F1.xlsx', driveCredentials), (error) => error instanceof DriveError && /google:auth/.test(error.message));
});

test('invoice PDF is a single A4 page for both tax regimes, even with characters outside WinAnsi', async () => {
	const base = {
		invoiceNumber: 'FTEST', date: '05/11/2026', customerName: 'Łódź Ñandú ✓ '.repeat(10), taxId: 'B12345678',
		address: 'X'.repeat(180), city: 'Y'.repeat(60), province: 'Z'.repeat(60), brand: 'RENAULT', model: 'CAPTUR', modelYear: 2020, registration: '6732-JKM', mileage: '123.456', price: 6100,
	};
	for (const rebu of [true, false]) {
		const bytes = await buildInvoicePdf({ ...base, rebu });
		assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), '%PDF-');
		const pdf = await PDFDocument.load(bytes);
		assert.equal(pdf.getPageCount(), 1);
		const { width, height } = pdf.getPage(0).getSize();
		assert.ok(Math.abs(width - 595.28) < 1 && Math.abs(height - 841.89) < 1, 'A4 page');
	}
});
