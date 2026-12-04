import type { APIRoute } from 'astro';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildInvoiceWorkbook } from '../../lib/invoice-workbook';
import { buildInvoicePdf } from '../../lib/invoice-pdf';
import { DriveError, uploadToDrive } from '../../lib/google-drive';

export const prerender = false;

const FORMATS = {
	xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel' },
	pdf: { mime: 'application/pdf', label: 'PDF' },
} as const;

class InvalidInvoiceError extends Error {}

function text(value: unknown, label: string, maxLength: number) {
	if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
		throw new InvalidInvoiceError(`Revisa el campo ${label}.`);
	}
	return value.trim();
}

function formatInvoiceDate(value: string) {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) throw new InvalidInvoiceError('Revisa la fecha.');
	const [, year, month, day] = match;
	const date = new Date(Number(year), Number(month) - 1, Number(day));
	if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day)) {
		throw new InvalidInvoiceError('Revisa la fecha.');
	}
	return `${day}/${month}/${year}`;
}

function safeFilename(value: string) {
	return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60);
}

/** Copia la factura en Google Drive. Nunca impide la descarga: si falla, devuelve el motivo. */
async function backupToDrive(file: Uint8Array, filename: string, mimeType: string) {
	const clientId = import.meta.env.GOOGLE_CLIENT_ID;
	const clientSecret = import.meta.env.GOOGLE_CLIENT_SECRET;
	const refreshToken = import.meta.env.GOOGLE_REFRESH_TOKEN;
	if (!clientId || !clientSecret || !refreshToken) return { status: 'off', message: '' };
	try {
		const { folder, name } = await uploadToDrive(file, filename, {
			clientId, clientSecret, refreshToken, mimeType, folder: import.meta.env.GOOGLE_DRIVE_FOLDER,
		});
		return { status: 'ok', message: `${folder}/${name}` };
	} catch (error) {
		console.error('Google Drive upload failed:', error instanceof Error ? error.message : error, error instanceof Error ? error.cause ?? '' : '');
		return { status: 'error', message: error instanceof DriveError ? error.message : 'Error inesperado al subir a Google Drive.' };
	}
}

export const POST: APIRoute = async ({ request }) => {
	if (Number(request.headers.get('content-length')) > 12000) {
		return Response.json({ message: 'Solicitud demasiado grande.' }, { status: 413 });
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ message: 'Los datos enviados no son válidos.' }, { status: 400 });
	}
	if (!body || typeof body !== 'object') return Response.json({ message: 'Los datos enviados no son válidos.' }, { status: 400 });

	const data = body as Record<string, unknown>;
	const format = data.format === 'pdf' ? 'pdf' : 'xlsx';
	try {
		const invoiceNumber = text(data.invoiceNumber, 'número de factura', 24);
		const date = formatInvoiceDate(text(data.invoiceDate, 'fecha', 10));
		const customerName = text(data.customerName, 'cliente', 120);
		const taxId = text(data.taxId, 'CIF / NIF', 32);
		const address = text(data.address, 'dirección', 180);
		const city = text(data.city, 'ciudad', 60);
		const province = text(data.province, 'provincia', 60);
		const brand = text(data.brand, 'marca', 60);
		const model = text(data.model, 'modelo', 80);
		const modelYearValue = text(data.modelYear, 'año del vehículo', 4);
		const modelYear = Number(modelYearValue);
		if (!/^\d{4}$/.test(modelYearValue) || modelYear < 1886 || modelYear > new Date().getFullYear() + 1) {
			throw new InvalidInvoiceError('Revisa el año del vehículo.');
		}
		const registration = text(data.registration, 'matrícula', 16);
		const mileage = text(data.mileage, 'kilometraje', 24).replace(/\s*km\s*$/i, '').trim();
		if (!/\d/.test(mileage) || !/^[\d., ]+$/.test(mileage)) throw new InvalidInvoiceError('Revisa el kilometraje.');
		const price = Number(data.price);
		if (!Number.isFinite(price) || price <= 0 || price > 100_000_000) throw new InvalidInvoiceError('Revisa el precio.');
		if (data.taxRegime !== 'rebu' && data.taxRegime !== 'iva') throw new InvalidInvoiceError('Indica si el vehículo está sujeto a REBU.');
		const rebu = data.taxRegime === 'rebu';

		const invoice = {
			invoiceNumber,
			date,
			customerName,
			taxId,
			address,
			city,
			province,
			brand,
			model,
			modelYear,
			registration,
			mileage,
			price,
			rebu,
		};
		const file = format === 'pdf'
			? await buildInvoicePdf(invoice)
			: await buildInvoiceWorkbook(await readFile(join(process.cwd(), 'src', 'data', 'plantilla.xlsx')), invoice);
		const filename = `FACTURA_${safeFilename(invoiceNumber)}_${safeFilename(`${brand}_${model}_${registration}`)}.${format}`;
		const backup = await backupToDrive(file, filename, FORMATS[format].mime);
		return new Response(file, {
			headers: {
				'Content-Type': FORMATS[format].mime,
				'Content-Disposition': `attachment; filename="${filename}"`,
				'Cache-Control': 'no-store',
				'X-Backup-Status': backup.status,
				'X-Backup-Message': encodeURIComponent(backup.message),
			},
		});
	} catch (error) {
		if (error instanceof InvalidInvoiceError) return Response.json({ message: error.message }, { status: 400 });
		console.error('Invoice generation failed:', error);
		return Response.json({ message: `No se pudo generar la factura ${FORMATS[format].label}.` }, { status: 500 });
	}
};