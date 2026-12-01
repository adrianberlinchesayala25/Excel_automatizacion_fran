import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { addVat, type InvoiceWorkbookData } from './invoice-workbook.ts';

/** Datos fijos del emisor, igual que en la plantilla Excel. */
const ISSUER = ['AV.MADRID 23 PLANTA 1 PUERTA 11', '28695 NAVAS DEL REY', 'MADRID', 'B87769584'];
const ISSUER_NAME = 'AUTO MOTOR NOVOA';
/** La plantilla Excel mantiene esta línea fija bajo la dirección del cliente (celda C14). */
const CLIENT_CITY = 'MADRID(MADRID)';

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const LEFT = 40;
const RIGHT = PAGE_WIDTH - 40;
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.4, 0.4, 0.4);
const LINE = rgb(0.55, 0.55, 0.55);
const SHADE = rgb(0.9, 0.9, 0.9);

const money = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
const euro = (value: number) => `${money.format(value)} €`;

/** Las fuentes estándar de PDF solo cubren WinAnsi: se quitan tildes raras y lo que no se pueda dibujar. */
function drawable(font: PDFFont, value: string) {
	const supported = new Set(font.getCharacterSet());
	return [...value]
		.map((char) => {
			if (supported.has(char.codePointAt(0)!)) return char;
			const plain = char.normalize('NFD').replace(/[̀-ͯ]/g, '');
			return [...plain].every((c) => supported.has(c.codePointAt(0)!)) ? plain : '?';
		})
		.join('');
}

function wrap(font: PDFFont, size: number, value: string, width: number) {
	const lines: string[] = [];
	let current = '';
	for (const word of value.split(/\s+/).filter(Boolean)) {
		const candidate = current ? `${current} ${word}` : word;
		if (font.widthOfTextAtSize(candidate, size) <= width || !current) current = candidate;
		else {
			lines.push(current);
			current = word;
		}
	}
	if (current) lines.push(current);
	return lines;
}

export async function buildInvoicePdf(invoice: InvoiceWorkbookData) {
	const pdf = await PDFDocument.create();
	pdf.setTitle(`Factura ${invoice.invoiceNumber}`);
	pdf.setAuthor(ISSUER_NAME);
	const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
	const regular = await pdf.embedFont(StandardFonts.Helvetica);
	const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

	/** Coordenadas medidas desde arriba, como se lee la factura. */
	const text: TextFn = (value, x, top, size = 10, font = regular, color = INK, align = 'left', maxWidth) => {
		let safe = drawable(font, value);
		// Los textos largos se encogen hasta 7 pt y, si aun así no caben, se recortan.
		if (maxWidth) {
			while (size > 7 && font.widthOfTextAtSize(safe, size) > maxWidth) size -= 0.5;
			while (safe.length > 1 && font.widthOfTextAtSize(safe, size) > maxWidth) safe = `${safe.slice(0, -2)}…`;
		}
		const width = font.widthOfTextAtSize(safe, size);
		const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
		page.drawText(safe, { x: left, y: PAGE_HEIGHT - top - size, size, font, color });
	};
	const box = (x: number, top: number, width: number, height: number, fill?: typeof SHADE) =>
		page.drawRectangle({ x, y: PAGE_HEIGHT - top - height, width, height, borderColor: LINE, borderWidth: 0.8, color: fill });
	const line = (x1: number, top1: number, x2: number, top2: number) =>
		page.drawLine({ start: { x: x1, y: PAGE_HEIGHT - top1 }, end: { x: x2, y: PAGE_HEIGHT - top2 }, thickness: 0.8, color: LINE });

	drawHeader(text, bold);
	drawClient(invoice, text, box, bold);

	// Tabla de conceptos.
	const columns = [LEFT, LEFT + 62, RIGHT - 190, RIGHT - 95, RIGHT];
	const tableTop = 300;
	const headerHeight = 22;
	const bodyHeight = 300;
	box(LEFT, tableTop, RIGHT - LEFT, headerHeight, SHADE);
	box(LEFT, tableTop + headerHeight, RIGHT - LEFT, bodyHeight);
	for (const x of columns.slice(1, -1)) line(x, tableTop, x, tableTop + headerHeight + bodyHeight);
	const headings = ['Cantidad', 'Descripción', 'Precio unitario', 'TOTAL'];
	headings.forEach((heading, index) => text(heading, (columns[index] + columns[index + 1]) / 2, tableTop + 7, 9, bold, INK, 'center'));

	const amounts = invoice.rebu ? { base: invoice.price, vat: undefined, total: invoice.price } : addVat(invoice.price);
	const descriptionWidth = columns[2] - columns[1] - 12;
	let rowTop = tableTop + headerHeight + 10;
	text('1', (columns[0] + columns[1]) / 2, rowTop, 10, regular, INK, 'center');
	text(euro(amounts.total), columns[4] - 6, rowTop, 10, regular, INK, 'right');
	const description = `${invoice.brand} ${invoice.model} AÑO ${invoice.modelYear} MATRICULA ${invoice.registration}`;
	for (const part of wrap(regular, 10, drawable(regular, description), descriptionWidth)) {
		text(part, columns[1] + 6, rowTop, 10);
		rowTop += 14;
	}
	text(`KILOMETRAJE ${invoice.mileage}KM`, columns[1] + 6, rowTop + 38, 10, regular, INK, 'left', descriptionWidth);
	const warranty = invoice.rebu ? 'VEHICULO SUJETO A REBU CARECE DE GARANTIA' : 'VEHICULO CARECE DE GARANTIA';
	text(warranty, columns[1] + 6, tableTop + headerHeight + bodyHeight - 40, 10, bold);

	// Totales.
	const totalsTop = tableTop + headerHeight + bodyHeight + 14;
	const labelX = columns[3] - 8;
	const valueX = columns[4] - 6;
	text('Subtotal', labelX, totalsTop, 10, regular, MUTED, 'right');
	text(euro(amounts.base), valueX, totalsTop, 10, regular, INK, 'right');
	text('Impuesto   21% IVA', labelX, totalsTop + 20, 10, regular, MUTED, 'right');
	if (amounts.vat !== undefined) text(euro(amounts.vat), valueX, totalsTop + 20, 10, regular, INK, 'right');
	box(columns[3], totalsTop + 36, columns[4] - columns[3], 24, SHADE);
	text('TOTAL', labelX, totalsTop + 43, 11, bold, INK, 'right');
	text(euro(amounts.total), valueX, totalsTop + 43, 11, bold, INK, 'right');

	return pdf.save();
}

type TextFn = (
	value: string, x: number, top: number, size?: number, font?: PDFFont, color?: ReturnType<typeof rgb>, align?: 'left' | 'right' | 'center', maxWidth?: number,
) => void;

function drawHeader(text: TextFn, bold: PDFFont) {
	text(ISSUER_NAME, LEFT, 48, 17, bold);
	ISSUER.forEach((row, index) => text(row, LEFT, 74 + index * 14, 10));
	text('FACTURA', RIGHT, 48, 22, bold, INK, 'right');
}

function drawClient(
	invoice: InvoiceWorkbookData,
	text: TextFn,
	box: (x: number, top: number, width: number, height: number) => void,
	bold: PDFFont,
) {
	text(`Nº ${invoice.invoiceNumber}`, RIGHT, 80, 14, bold, INK, 'right', 200);
	const clientTop = 170;
	box(LEFT, clientTop, 300, 96);
	text('Cliente:', LEFT + 10, clientTop + 10, 9, bold, MUTED);
	text(invoice.customerName, LEFT + 10, clientTop + 26, 11, bold, INK, 'left', 280);
	text(invoice.taxId, LEFT + 10, clientTop + 43, 10, undefined, INK, 'left', 280);
	text(invoice.address, LEFT + 10, clientTop + 58, 10, undefined, INK, 'left', 280);
	text(CLIENT_CITY, LEFT + 10, clientTop + 73, 10);

	const labelX = RIGHT - 110;
	text('Fecha', labelX, clientTop + 10, 10, bold, MUTED, 'right');
	text(invoice.date, RIGHT, clientTop + 10, 10, bold, INK, 'right');
	text('Albarán:', labelX, clientTop + 28, 10, bold, MUTED, 'right');
	text('Parte de Servicio', labelX, clientTop + 46, 10, bold, MUTED, 'right');
}
