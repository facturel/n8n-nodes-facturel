import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import { customerFields, customerOperations } from './descriptions/customer';
import { invoiceFields, invoiceOperations } from './descriptions/invoice';
import { productFields, productOperations } from './descriptions/product';
import { findCustomer, listCustomers } from '../shared/customer';
import {
	createInvoice,
	fetchInvoice,
	invalidInput,
	parseInvoiceId,
	toInvoice,
} from '../shared/invoice';
import { API_URL, asList, asText, facturelJson } from '../shared/transport';

const ddmmyyyy = (value: unknown): string => {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(asText(value));
	return match ? `${match[3]}/${match[2]}/${match[1]}` : asText(value);
};

function requireInvoiceId(context: IExecuteFunctions, i: number): string {
	const id = parseInvoiceId(context.getNodeParameter('invoiceId', i));
	if (!id) {
		throw invalidInput(
			context,
			'Invoice ID is not valid',
			i,
			'Use the "id" (cmp_12345) or the "invoiceId" (12345) that this node returns, not the printed number.',
		);
	}
	return id;
}

async function listInvoices(context: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const returnAll = context.getNodeParameter('returnAll', i) as boolean;
	const limit = returnAll ? Infinity : (context.getNodeParameter('limit', i) as number);
	const filters = context.getNodeParameter('filters', i, {}) as IDataObject;
	const qs: IDataObject = {};
	if (asText(filters.search)) qs.q = asText(filters.search);
	if (asText(filters.dateFrom)) qs.desde = ddmmyyyy(filters.dateFrom);
	if (asText(filters.dateTo)) qs.hasta = ddmmyyyy(filters.dateTo);
	if (Number(filters.customerId) > 0) qs.cliente = Number(filters.customerId);

	const rows: IDataObject[] = [];
	for (let page = 1; ; page++) {
		const answer = await facturelJson(
			context,
			{ path: '/v1/comprobantes', qs: { ...qs, pagina: page }, retries: 3 },
			i,
		);
		const batch = asList(answer.comprobantes);
		rows.push(...batch.map((row) => toInvoice(row, asText(row.id))));
		if (!batch.length || rows.length >= limit || page >= Number(answer.paginas ?? 1)) break;
	}
	return rows.slice(0, limit === Infinity ? undefined : limit);
}

export class Facturel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Facturel',
		name: 'facturel',
		icon: { light: 'file:../../icons/facturel.svg', dark: 'file:../../icons/facturel.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Issue and look up Argentine electronic invoices (ARCA, formerly AFIP)',
		defaults: { name: 'Facturel' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'facturelApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Customer', value: 'customer' },
					{ name: 'Invoice', value: 'invoice' },
					{ name: 'Product', value: 'product' },
				],
				default: 'invoice',
			},
			...invoiceOperations,
			...invoiceFields,
			...customerOperations,
			...customerFields,
			...productOperations,
			...productFields,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const output: INodeExecutionData[] = [];
		const resource = this.getNodeParameter('resource', 0) as string;
		const operation = this.getNodeParameter('operation', 0) as string;

		/* One at a time on purpose: Facturel accepts 30 invoices per minute per token. */
		for (let i = 0; i < items.length; i++) {
			try {
				let result: IDataObject | IDataObject[];
				if (resource === 'invoice' && operation === 'create') {
					result = await createInvoice(this, i);
				} else if (resource === 'invoice' && operation === 'get') {
					const id = requireInvoiceId(this, i);
					const detail = await fetchInvoice(this, id, i);
					if (!detail) {
						throw invalidInput(this, `Invoice ${id} is not in this Facturel account`, i);
					}
					result = toInvoice(detail, id);
				} else if (resource === 'invoice' && operation === 'getAll') {
					result = await listInvoices(this, i);
				} else if (resource === 'invoice' && operation === 'download') {
					const id = requireInvoiceId(this, i);
					const field = this.getNodeParameter('binaryPropertyName', i) as string;
					const file = (await this.helpers.httpRequestWithAuthentication.call(this, 'facturelApi', {
						method: 'GET',
						url: `${API_URL}/v1/comprobantes/${id}/pdf`,
						encoding: 'arraybuffer',
						timeout: 60000,
					})) as ArrayBuffer;
					const data = Buffer.from(file);
					if (data.subarray(0, 5).toString('latin1') !== '%PDF-') {
						throw invalidInput(this, `The PDF of invoice ${id} is not available yet`, i);
					}
					output.push({
						json: { id: `cmp_${id}`, invoiceId: Number(id) },
						binary: {
							[field]: await this.helpers.prepareBinaryData(
								data,
								`invoice-${id}.pdf`,
								'application/pdf',
							),
						},
						pairedItem: { item: i },
					});
					continue;
				} else if (resource === 'customer' && operation === 'get') {
					result = await findCustomer(this, i);
				} else if (resource === 'customer' && operation === 'getAll') {
					result = await listCustomers(this, i);
				} else if (resource === 'product' && operation === 'getAll') {
					const search = asText(this.getNodeParameter('search', i, ''));
					const limit = this.getNodeParameter('limit', i) as number;
					const answer = await facturelJson(
						this,
						{ path: '/v1/articulos', qs: search ? { filtro: search } : {} },
						i,
					);
					result = asList(answer.articulos ?? answer.items).slice(0, limit);
				} else {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operation}" is not supported for "${resource}"`,
						{ itemIndex: i },
					);
				}
				for (const json of Array.isArray(result) ? result : [result]) {
					output.push({ json, pairedItem: { item: i } });
				}
			} catch (error) {
				if (this.continueOnFail()) {
					/* n8n sends an item to the error output only if it has no other fields, and
					   before 2.50 an empty "message" also kept it in the success output. */
					const reason = (error as NodeOperationError).description;
					output.push({
						json: {
							error: (error as Error).message,
							...(reason ? { message: reason } : {}),
						},
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, {
					itemIndex: i,
					message: (error as Error).message,
					description: (error as NodeOperationError).description ?? undefined,
				});
			}
		}
		return [output];
	}
}
