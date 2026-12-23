import {
	NodeOperationError,
	sleep,
	type IDataObject,
	type IExecuteFunctions,
	type IHookFunctions,
	type IWebhookFunctions,
} from 'n8n-workflow';
import { normalizeSaleKey } from './saleKey';
import {
	asList,
	asObject,
	asText,
	facturelRequest,
	throwResponse,
	type FacturelContext,
} from './transport';

export const EVENT_STATES: Record<string, string[]> = {
	'comprobante.emitido': ['A', 'L'],
	'comprobante.rechazado': ['R'],
	'comprobante.anulado': ['X'],
};

const STATUS_NAMES: Record<string, string> = {
	A: 'issued',
	L: 'internal',
	P: 'pending_arca',
	R: 'rejected',
	X: 'cancelled',
};

const LINE_FIELDS = ['description', 'quantity', 'unitPrice', 'vatRate', 'discount'];

/** Modes in which n8n runs an active workflow by itself. */
const AUTOMATIC_MODES = ['trigger', 'webhook', 'error', 'cli'];

const ISSUE_TIMEOUT = 100000; // Facturel itself waits up to 90 s for ARCA.

export function invalidInput(
	context: IExecuteFunctions | IHookFunctions | IWebhookFunctions,
	message: string,
	itemIndex?: number,
	description?: string,
): NodeOperationError {
	return new NodeOperationError(context.getNode(), message, { itemIndex, description });
}

/**
 * Reads an amount. Accepts 1500, "1500.5" and "1500,5". It never guesses thousands:
 * "1.500" could be one thousand five hundred or one and a half, so it stops.
 */
export function parseAmount(value: unknown): number | undefined {
	if (typeof value === 'number') {
		if (Number.isFinite(value)) return value;
		throw new Error('is not a number');
	}
	const text = asText(value);
	if (text === '') return undefined;
	if (text.includes('.') && text.includes(',')) {
		throw new Error(`is "${text}": use only a dot or only a comma for decimals (1500.50)`);
	}
	if (/^-?\d{1,3}([.,]\d{3})+$/.test(text)) {
		throw new Error(
			`is "${text}", which could be thousands or decimals: send it without a thousands separator (1500)`,
		);
	}
	const parsed = Number(text.replace(',', '.'));
	if (!Number.isFinite(parsed)) throw new Error(`is "${text}", which is not a number`);
	return parsed;
}

function amount(
	context: IExecuteFunctions,
	value: unknown,
	field: string,
	itemIndex: number,
): number | undefined {
	try {
		return parseAmount(value);
	} catch (error) {
		throw invalidInput(context, `${field} ${(error as Error).message}`, itemIndex);
	}
}

export function onlyDigits(value: unknown): string {
	return asText(value).replace(/\D/g, '');
}

function buildCustomer(context: IExecuteFunctions, i: number): IDataObject {
	const type = context.getNodeParameter('customerType', i) as string;
	if (type === 'finalConsumer') return { consumidor_final: true };

	if (type === 'customerId') {
		const id = Number(asText(context.getNodeParameter('customerId', i)));
		if (!Number.isInteger(id) || id <= 0) {
			throw invalidInput(context, 'Customer ID must be a whole number', i);
		}
		return { id_cliente: id };
	}

	const customer: IDataObject = {};
	if (type === 'cuit') {
		const cuit = onlyDigits(context.getNodeParameter('cuit', i));
		if (cuit.length !== 11) throw invalidInput(context, 'CUIT must have 11 digits', i);
		customer.cuit = cuit;
	} else if (type === 'dni') {
		const dni = onlyDigits(context.getNodeParameter('dni', i));
		if (dni.length < 7 || dni.length > 8) {
			throw invalidInput(context, 'DNI must have 7 or 8 digits', i);
		}
		customer.dni = dni;
	}
	const email = asText(
		context.getNodeParameter(type === 'email' ? 'email' : 'customerEmail', i, ''),
	);
	const name = asText(context.getNodeParameter(type === 'cuit' ? 'legalName' : 'customerName', i, ''));
	if (type === 'email' && !email) throw invalidInput(context, 'Customer email is missing', i);
	if (type !== 'cuit' && !name) {
		throw invalidInput(
			context,
			'Customer name is missing',
			i,
			'It is needed to invoice a DNI or an email.',
		);
	}
	if (email) customer.email = email;
	if (name) customer.nombre = name.slice(0, 100);
	return { cliente: customer };
}

function buildLines(context: IExecuteFunctions, i: number): IDataObject[] {
	let source: IDataObject[];
	if (context.getNodeParameter('linesMode', i) === 'json') {
		let raw = context.getNodeParameter('linesJson', i) as unknown;
		if (typeof raw === 'string') {
			try {
				raw = JSON.parse(raw);
			} catch {
				throw invalidInput(context, 'Lines (JSON) is not valid JSON', i);
			}
		}
		if (!Array.isArray(raw)) throw invalidInput(context, 'Lines (JSON) must be a list', i);
		source = asList(raw).map(asObject);
	} else {
		source = asList(asObject(context.getNodeParameter('lines', i, {})).line);
	}
	if (!source.length) throw invalidInput(context, 'The invoice needs at least one line', i);
	if (source.length > 15) {
		throw invalidInput(
			context,
			`Facturel accepts up to 15 lines per invoice and there are ${source.length}`,
			i,
		);
	}
	return source.map((line, index) => {
		const n = index + 1;
		/* A misspelled field must not change the invoice in silence. */
		const unknown = Object.keys(line).find((key) => !LINE_FIELDS.includes(key));
		if (unknown) {
			throw invalidInput(
				context,
				`Line ${n} has an unknown field: "${unknown}"`,
				i,
				`Allowed fields: ${LINE_FIELDS.join(', ')}.`,
			);
		}
		const description = asText(line.description);
		const quantity = amount(context, line.quantity ?? 1, `Quantity of line ${n}`, i);
		const unitPrice = amount(context, line.unitPrice, `Unit price of line ${n}`, i);
		if (!description) throw invalidInput(context, `Line ${n} has no description`, i);
		if (quantity === undefined) throw invalidInput(context, `Line ${n} has no quantity`, i);
		if (quantity <= 0) throw invalidInput(context, `Quantity of line ${n} must be more than 0`, i);
		if (unitPrice === undefined) throw invalidInput(context, `Line ${n} has no unit price`, i);
		const result: IDataObject = {
			descripcion: description,
			cantidad: quantity,
			precio_unitario: unitPrice,
		};
		const vatRate = asText(line.vatRate);
		if (vatRate && vatRate !== 'default') result.alicuota_iva = vatRate;
		const discount = amount(context, line.discount, `Discount of line ${n}`, i);
		if (discount) result.bonificacion = discount;
		return result;
	});
}

export function buildInvoiceBody(context: IExecuteFunctions, i: number): IDataObject {
	const options = context.getNodeParameter('options', i, {}) as IDataObject;
	const pricesIncludeVat = context.getNodeParameter('pricesIncludeVat', i) as unknown;
	if (typeof pricesIncludeVat !== 'boolean') {
		throw invalidInput(context, 'Prices Include VAT must be true or false', i);
	}
	const body: IDataObject = {
		...buildCustomer(context, i),
		items: buildLines(context, i),
		precio_final: pricesIncludeVat,
		enviar_correo: options.sendEmail !== false,
	};
	const texts: Array<[string, string]> = [
		['notes', 'observaciones'],
		['purchaseOrder', 'orden_compra'],
		['alreadyPaidWith', 'cobrada'],
	];
	for (const [from, to] of texts) {
		if (asText(options[from])) body[to] = asText(options[from]);
	}
	/* n8n date fields give a date and time; Facturel wants only the date. */
	for (const [from, to] of [
		['servicePeriodStart', 'periodo_desde'],
		['servicePeriodEnd', 'periodo_hasta'],
	]) {
		const date = asText(options[from]);
		if (!date) continue;
		if (!/^\d{4}-\d{2}-\d{2}/.test(date)) {
			throw invalidInput(context, `"${date}" is not a valid date (yyyy-mm-dd)`, i);
		}
		body[to] = date.slice(0, 10);
	}
	const dueDays = amount(context, options.dueDays, 'Due in days', i);
	if (dueDays !== undefined && dueDays > 0) body.dias_vencimiento = Math.trunc(dueDays);
	return body;
}

/** One flat record, with English keys, from GET /v1/comprobantes/{id}. */
export function toInvoice(detail: IDataObject, id: string): IDataObject {
	const inner = asObject(detail.comprobante);
	const source = Object.keys(inner).length ? inner : detail;
	const state = asText(source.estado);
	const customer = detail.cliente ?? source.cliente;
	const match = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(asText(source.fecha));
	const invoice: IDataObject = {
		id: asText(detail.id_publico) || `cmp_${id}`,
		invoiceId: Number(id),
		status: STATUS_NAMES[state] ?? state.toLowerCase(),
		type: source.tipo,
		letter: source.letra,
		number: detail.numero_completo ?? source.numero_completo ?? source.numero,
		date: match ? `${match[3]}-${match[2]}-${match[1]}` : source.fecha,
		total: source.total,
		currency: source.moneda,
		cae: source.cae ? asText(source.cae) : null,
		caeExpiration: source.cae_vencimiento,
		purchaseOrder: source.orden_compra,
		customer,
		viewUrl: detail.ver_url ?? null,
		pdfUrl: detail.pdf_url ?? null,
	};
	if (Array.isArray(detail.items)) invoice.lines = detail.items;
	for (const key of Object.keys(invoice)) if (invoice[key] === undefined) delete invoice[key];
	return invoice;
}

export function parseInvoiceId(value: unknown): string | undefined {
	return /^(?:cmp_)?(\d{1,18})$/.exec(asText(value))?.[1];
}

/** Raw detail, or undefined when it does not exist in this account. */
export async function fetchInvoice(
	context: FacturelContext,
	id: string,
	itemIndex?: number,
): Promise<IDataObject | undefined> {
	const response = await facturelRequest(context, { path: `/v1/comprobantes/${id}` });
	if (response.statusCode === 404) return undefined;
	if (response.statusCode >= 400) throwResponse(context, response, { itemIndex });
	if (response.body.ok === false) {
		if (asText(response.body.error) === 'no_encontrado') return undefined;
		throw new NodeOperationError(context.getNode(), 'Facturel could not read this invoice', {
			itemIndex,
			description: response.body.mensaje ? `Facturel says: ${asText(response.body.mensaje)}` : '',
		});
	}
	return response.body;
}

export function invoiceState(detail: IDataObject): string {
	const inner = asObject(detail.comprobante);
	return asText(inner.estado ?? detail.estado);
}

async function simulate(
	context: IExecuteFunctions,
	i: number,
	body: IDataObject,
	saleKey: string,
	reason: string,
	liveRun: boolean,
): Promise<IDataObject> {
	const response = await facturelRequest(context, {
		method: 'POST',
		path: '/v1/facturas',
		body: { ...body, simular: true },
		/* Lets Facturel warn the owner that an active workflow is not invoicing. */
		headers: liveRun ? { 'Facturel-Corrida': 'real' } : {},
		timeout: ISSUE_TIMEOUT,
	});
	if (response.statusCode >= 400) throwResponse(context, response, { itemIndex: i });
	const answer = response.body;
	if (answer.simulado !== true) {
		throw invalidInput(
			context,
			'Facturel gave an unexpected answer to a simulation',
			i,
			'Check in Facturel whether an invoice was issued before you go on.',
		);
	}
	const customer = asObject(answer.cliente);
	return {
		status: 'simulated',
		issued: false,
		message: reason,
		type: answer.tipo,
		net: answer.neto,
		vat: answer.iva,
		total: answer.total,
		saleKey,
		customer: {
			name: customer.nombre,
			vatCondition: customer.condicion_iva,
			wouldBeCreated: customer.se_crearia === true,
		},
	};
}

export async function createInvoice(context: IExecuteFunctions, i: number): Promise<IDataObject> {
	/* Only an explicit false issues: an expression that gives nothing must not. */
	const testMode = context.getNodeParameter('testMode', i) !== false;
	const options = context.getNodeParameter('options', i, {}) as IDataObject;
	const mode = context.getMode() as string;
	const automatic = AUTOMATIC_MODES.includes(mode);
	const alsoIssueOn = (options.alsoIssueOn ?? []) as string[];
	const saleKey = normalizeSaleKey(context.getNodeParameter('saleKey', i));
	if (!saleKey) {
		throw invalidInput(
			context,
			'Sale Key is empty',
			i,
			'Map it to the order or payment number. With the same key, Facturel never issues a second invoice.',
		);
	}
	const body = buildInvoiceBody(context, i);

	if (testMode) {
		return await simulate(
			context,
			i,
			body,
			saleKey,
			'NOT ISSUED: Test Mode is on. Turn it off when the workflow is ready.',
			automatic,
		);
	}
	/* n8n does not say whether the parent, or the first try, was run by hand. So it stops,
	   which is visible, instead of issuing or simulating in silence. */
	if ((mode === 'integrated' || mode === 'retry') && !alsoIssueOn.includes(mode)) {
		const what = mode === 'retry' ? 'a retry' : 'a sub-workflow';
		throw invalidInput(
			context,
			`Nothing was issued: this is ${what}`,
			i,
			`n8n does not tell whether ${what} comes from a test. If it should issue real invoices, add the option "Also Issue On" and choose "${mode === 'retry' ? 'Retries' : 'Sub-Workflows'}".`,
		);
	}
	/* As a tool, the model chooses the sale key and the amounts. */
	if (context.getNode().type.endsWith('Tool') && !alsoIssueOn.includes('agent')) {
		throw invalidInput(
			context,
			'Nothing was issued: an AI agent called this node',
			i,
			'If agents may issue real invoices without a person checking them, add the option "Also Issue On" and choose "AI Agent Tools".',
		);
	}
	if (mode === 'internal' || mode === 'chat') {
		const reason = `NOT ISSUED: n8n ran this node in "${mode}" mode, where it only simulates.`;
		return await simulate(context, i, body, saleKey, reason, false);
	}
	if (!automatic && !alsoIssueOn.includes(mode)) {
		return await simulate(
			context,
			i,
			body,
			saleKey,
			'NOT ISSUED: this run was started by hand or as a test. The active workflow does issue. To issue by hand too, add the option "Also Issue On" and choose "Manual Runs".',
			false,
		);
	}

	const response = await facturelRequest(context, {
		method: 'POST',
		path: '/v1/facturas',
		body,
		headers: { 'Idempotency-Key': saleKey },
		timeout: ISSUE_TIMEOUT,
		retries: 3,
	});
	if (response.statusCode >= 400) {
		throwResponse(context, response, { itemIndex: i, issuing: true });
	}

	const answer = response.body;
	const request = asObject(answer.api_pedido);
	const accepted = answer.ok === true;
	const code = accepted ? '' : asText(answer.error);
	const detail = asText(answer.mensaje);
	const repeated = answer.repetido === true;

	const rejected = (reason: string) =>
		invalidInput(
			context,
			'ARCA rejected this invoice',
			i,
			`${reason ? reason + ' ' : ''}This sale is NOT invoiced. Fix the data and issue it from Facturel: with this same key the workflow does not issue another one.`,
		);

	if (code === 'afip' && answer.cmp_rechazado === true) throw rejected(detail);
	if (!accepted && !request.id && response.statusCode !== 202) {
		throw invalidInput(
			context,
			'Facturel gave an unexpected answer',
			i,
			'Run the node again with the same sale key: if the invoice was issued you get that same one, and if not, it is issued.',
		);
	}

	const invoiceId = parseInvoiceId(
		answer.id_comprobante ||
			asObject(answer.comprobante).id ||
			request.id_comprobante ||
			(accepted ? undefined : answer.id),
	);
	const mail = asObject(answer.correo);
	const payment = asObject(answer.cobro);
	const result: IDataObject = {
		status: '',
		issued: false,
		taxInvoice: false,
		repeated,
		message: '',
		saleKey,
		id: invoiceId ? `cmp_${invoiceId}` : null,
		invoiceId: invoiceId ? Number(invoiceId) : null,
		customerId: asObject(answer.cliente).id ?? null,
		viewUrl: answer.ver_url ?? null,
		pdfUrl: answer.pdf_url ?? null,
		emailSent: mail.enviado === true,
		emailReason: asText(mail.motivo),
	};
	if (body.cobrada) {
		result.paymentRecorded = payment.registrado === true || payment.saldada === true;
		result.paymentReason = asText(payment.motivo);
	}

	/* The status comes from the invoice itself, not from the HTTP code. The invoice may
	   already exist at this point, so not being able to read it must not stop the node. */
	let current: IDataObject | undefined;
	if (invoiceId) {
		for (let attempt = 0; attempt < 2 && !current; attempt++) {
			try {
				current = await fetchInvoice(context, invoiceId, i);
			} catch {
				await sleep(2000);
			}
		}
	}
	const state = current ? invoiceState(current) : '';
	const cae = current ? asText(asObject(current.comprobante).cae ?? current.cae) : '';
	if (current && invoiceId) {
		const invoice = toInvoice(current, invoiceId);
		for (const key of ['type', 'letter', 'number', 'date', 'total', 'currency', 'cae']) {
			if (invoice[key] !== undefined) result[key] = invoice[key];
		}
		result.viewUrl = result.viewUrl ?? invoice.viewUrl;
		result.pdfUrl = result.pdfUrl ?? invoice.pdfUrl;
	}

	if (state === 'X' && repeated) {
		throw invalidInput(
			context,
			'This invoice was cancelled in Facturel after it was issued',
			i,
			'No other invoice was issued.',
		);
	}
	if (state === 'R' || state === 'X') throw rejected(detail);

	const inner = current ? asObject(current.comprobante) : {};
	if (
		['revision', 'fce_modulo', 'fce_espera'].includes(code) ||
		inner.espera_fce ||
		inner.en_revision === true
	) {
		result.status = 'needs_action';
		result.message = `${detail ? detail + ' ' : ''}It does not go out on its own: open Facturel to finish it. Do not create it again.`;
		return result;
	}
	if (state === 'L') {
		result.status = 'internal';
		result.issued = true;
		result.message = 'Internal document: it is not an ARCA invoice. Connect ARCA in Facturel.';
		return result;
	}
	if (state === 'A' && cae) {
		result.status = 'issued';
		result.issued = true;
		result.taxInvoice = true;
		result.message = repeated
			? 'It was already issued with this sale key: this is the same invoice.'
			: 'Issued';
		return result;
	}
	/* No CAE yet. It stops here so that the next steps do not send it to the customer. */
	if ((state === 'P' && !cae) || (!current && code === 'afip' && invoiceId)) {
		throw invalidInput(
			context,
			'ARCA has not authorized this invoice yet (it has no CAE)',
			i,
			`It is saved in Facturel: do not create it again anywhere else. Once it has a CAE, run the node again with the same sale key and you get that invoice.${detail ? ' ARCA says: ' + detail : ''}`,
		);
	}
	if (!current && repeated) {
		throw invalidInput(
			context,
			'There was already a request with this sale key and its result could not be read',
			i,
			'Run the node again in a minute.',
		);
	}
	result.status = 'pending_arca';
	result.message = current
		? 'Registered: ARCA has not given the CAE yet. Do not create it again.'
		: `Facturel ${accepted ? 'issued' : 'registered'} it, but its number could not be read now. Do not create it again.`;
	return result;
}
