import JSZip from 'jszip';
import XlsxPopulate from 'xlsx-populate';

export interface InvoiceWorkbookData {
	invoiceNumber: string;
	date: string;
	customerName: string;
	taxId: string;
	address: string;
	city: string;
	province: string;
	brand: string;
	model: string;
	modelYear: number;
	registration: string;
	mileage: string;
	price: number;
	/** true = régimen especial REBU (sin IVA desglosado); false = el precio es el total con el 21% de IVA incluido. */
	rebu: boolean;
}

export const VAT_RATE = 0.21;

/** Desglosa un precio total con IVA incluido: base = total / 1,21 al céntimo; IVA = total − base, para que siempre cuadre. */
export function splitVat(total: number) {
	const totalCents = Math.round(total * 100);
	const baseCents = Math.round(totalCents / (1 + VAT_RATE));
	return { base: baseCents / 100, vat: (totalCents - baseCents) / 100, total: totalCents / 100 };
}

/** Línea de localidad bajo la dirección del cliente, con el formato de la plantilla: "CIUDAD(PROVINCIA)". */
export function clientLocation(invoice: Pick<InvoiceWorkbookData, 'city' | 'province'>) {
	return `${invoice.city.toLocaleUpperCase('es-ES')}(${invoice.province.toLocaleUpperCase('es-ES')})`;
}

export async function buildInvoiceWorkbook(template: Buffer, invoice: InvoiceWorkbookData) {
	const workbook = await XlsxPopulate.fromDataAsync(template);
	const sheet = workbook.sheet(0);
	sheet.cell('J8').value(invoice.invoiceNumber);
	sheet.cell('J11').value(invoice.date);
	sheet.cell('C11').value(invoice.customerName);
	sheet.cell('C12').value(invoice.taxId);
	sheet.cell('C13').value(invoice.address);
	sheet.cell('C14').value(clientLocation(invoice));
	sheet.cell('C17').value(`${invoice.brand} ${invoice.model} AÑO ${invoice.modelYear} MATRICULA ${invoice.registration}`);
	sheet.cell('C21').value(`KILOMETRAJE ${invoice.mileage}KM`);
	if (invoice.rebu) {
		sheet.cell('J17').value(invoice.price);
		sheet.cell('J34').value(invoice.price);
		sheet.cell('J36').value(invoice.price);
	} else {
		const { base, vat, total } = splitVat(invoice.price);
		// Igual que la factura de ejemplo: la línea del vehículo lleva el total con IVA.
		sheet.cell('J17').value(total);
		sheet.cell('J34').value(base);
		sheet.cell('J35').value(vat);
		sheet.cell('J36').value(total);
		sheet.cell('C31').value('VEHICULO CARECE DE GARANTIA');
	}

	const archive = await JSZip.loadAsync(await workbook.outputAsync());
	const drawingPath = 'xl/drawings/drawing1.xml';
	const drawing = archive.file(drawingPath);
	if (!drawing) throw new Error('La plantilla no contiene el cuadro de texto del cliente.');
	const drawingXml = await drawing.async('string');
	const clientLabel = '<a:t>Cliente</a:t>';
	if (drawingXml.indexOf(clientLabel) === -1 || drawingXml.indexOf(clientLabel) !== drawingXml.lastIndexOf(clientLabel)) {
		throw new Error('No se pudo identificar el rótulo del cliente en la plantilla.');
	}
	archive.file(drawingPath, drawingXml.replace(clientLabel, '<a:t>Cliente:</a:t>'));
	return archive.generateAsync({ type: 'nodebuffer' });
}