import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { invalidInput, onlyDigits } from './invoice';
import { asList, asText, facturelJson } from './transport';

const plain = (value: unknown): string =>
	asText(value)
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/\s+/g, ' ');

const withId = (row: IDataObject): IDataObject => ({ ...row, id: row.id ?? row.id_cliente });

async function search(context: IExecuteFunctions, filter: string, i: number) {
	const answer = await facturelJson(
		context,
		{ path: '/v1/clientes', qs: filter ? { filtro: filter } : {} },
		i,
	);
	const rows = asList(answer.clientes ?? answer.items).map(withId);
	return { rows, more: Number(answer.cantidad_total ?? 0) > rows.length };
}

export async function listCustomers(context: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const filter = asText(context.getNodeParameter('search', i, ''));
	const { rows } = await search(context, filter, i);
	return rows.slice(0, context.getNodeParameter('limit', i) as number);
}

/** Never picks "the first one": invoicing somebody else is a tax mistake. */
export async function findCustomer(context: IExecuteFunctions, i: number): Promise<IDataObject> {
	const by = context.getNodeParameter('lookUpBy', i) as string;
	const value = asText(context.getNodeParameter('lookUpValue', i));
	if (!value) throw invalidInput(context, 'Value is empty', i);

	if (by === 'id') {
		if (!/^\d{1,18}$/.test(value)) {
			throw invalidInput(context, 'Customer ID must be a whole number', i);
		}
		const answer = await facturelJson(context, { path: `/v1/clientes/${value}` }, i);
		return withId((answer.cliente as IDataObject) ?? answer);
	}

	let matches: (row: IDataObject) => boolean;
	let filter = value;
	if (by === 'taxId') {
		const digits = onlyDigits(value);
		if (![7, 8, 11].includes(digits.length)) {
			throw invalidInput(context, 'Value must be a CUIT (11 digits) or a DNI (7 or 8 digits)', i);
		}
		filter = digits;
		matches = (row) => onlyDigits(row.cuit) === digits || onlyDigits(row.dni) === digits;
	} else {
		matches = (row) => plain(row.razon_social) === plain(value);
	}
	const { rows, more } = await search(context, filter, i);
	const found = rows.filter(matches);
	if (found.length === 1 && !more) return found[0];
	if (found.length > 1 || more) {
		throw invalidInput(
			context,
			`More than one customer matches "${value}"`,
			i,
			'Look it up by CUIT or by its Facturel ID so that you do not invoice somebody else.',
		);
	}
	throw invalidInput(context, `No customer matches "${value}" exactly`, i);
}
