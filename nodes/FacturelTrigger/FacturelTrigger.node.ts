import { createHmac, timingSafeEqual } from 'crypto';
import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IHookFunctions,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
} from 'n8n-workflow';
import { EVENT_STATES, fetchInvoice, invoiceState, toInvoice } from '../shared/invoice';
import { asList, asObject, asText, facturelRequest, throwResponse } from '../shared/transport';

const MAX_AGE_SECONDS = 300;
const REMEMBERED_EVENTS = 200;

/** Facturel-Firma: t=<epoch>,v1=<hex HMAC-SHA256 of "<t>.<raw body>"> */
function signatureIsValid(secret: string, header: string, rawBody: Buffer): boolean {
	const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header.trim());
	if (!match) return false;
	if (Math.abs(Date.now() / 1000 - Number(match[1])) > MAX_AGE_SECONDS) return false;
	const expected = createHmac('sha256', secret).update(`${match[1]}.`).update(rawBody).digest();
	return timingSafeEqual(expected, Buffer.from(match[2], 'hex'));
}

function forget(data: IDataObject) {
	delete data.webhookId;
	delete data.webhookUrl;
	delete data.webhookEvents;
	delete data.webhookSecret;
}

export class FacturelTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Facturel Trigger',
		name: 'facturelTrigger',
		icon: { light: 'file:../../icons/facturel.svg', dark: 'file:../../icons/facturel.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description:
			'Starts the workflow when an invoice is issued, cancelled or rejected by ARCA (formerly AFIP)',
		defaults: { name: 'Facturel Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'facturelApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'Facturel needs to reach your n8n at a public https address. Each time you activate the workflow or listen for a test event, Facturel registers a new webhook (up to 10 per day per token). While you listen for a test event, allow Facturel up to 3 minutes to send it; n8n stops listening after 2, so you may have to listen again.',
				name: 'publicUrlNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: [
					{
						name: 'Invoice Cancelled',
						value: 'comprobante.anulado',
						description: 'An issued invoice was cancelled with a credit note',
					},
					{
						name: 'Invoice Issued',
						value: 'comprobante.emitido',
						description: 'An invoice, credit note or debit note came out',
					},
					{
						name: 'Invoice Rejected by ARCA',
						value: 'comprobante.rechazado',
						description: 'That sale is not invoiced',
					},
				],
				default: ['comprobante.emitido'],
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (!data.webhookId) return false;
				const events = (this.getNodeParameter('events') as string[]).slice().sort().join(',');
				if (
					data.webhookUrl !== this.getNodeWebhookUrl('default') ||
					data.webhookEvents !== events
				) {
					return false;
				}
				const response = await facturelRequest(this, { path: '/v1/webhooks' });
				if (response.statusCode >= 400) throwResponse(this, response);
				return asList(response.body.webhooks).some(
					(row) => asText(row.id) === asText(data.webhookId) && row.estado !== 'pausado',
				);
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default') as string;
				const events = (this.getNodeParameter('events') as string[]).slice().sort();
				if (!events.length) {
					throw new NodeOperationError(this.getNode(), 'Choose at least one event');
				}
				if (!/^https:\/\/(?!localhost)[^/:]+(:443)?\//i.test(url)) {
					throw new NodeOperationError(
						this.getNode(),
						'Facturel can only send events to a public https address',
						{
							description: `This n8n uses ${url}. Set WEBHOOK_URL in your n8n to its public https address, on the standard port.`,
						},
					);
				}
				const data = this.getWorkflowStaticData('node');
				/* A previous one with other events or another address would keep sending. */
				if (data.webhookId) {
					await facturelRequest(this, {
						method: 'DELETE',
						path: `/v1/webhooks/${asText(data.webhookId)}`,
					});
					forget(data);
				}
				/* No extra attempts: each one could register another webhook. */
				const response = await facturelRequest(this, {
					method: 'POST',
					path: '/v1/webhooks',
					body: { url, eventos: events },
					retries: 0,
				});
				if (response.statusCode >= 400) throwResponse(this, response);
				if (!response.body.id) {
					throw new NodeOperationError(this.getNode(), 'Facturel did not register the webhook');
				}
				data.webhookId = asText(response.body.id);
				data.webhookUrl = url;
				data.webhookEvents = events.join(',');
				data.webhookSecret = asText(response.body.secreto);
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (!data.webhookId) return true;
				const response = await facturelRequest(this, {
					method: 'DELETE',
					path: `/v1/webhooks/${asText(data.webhookId)}`,
				});
				/* 404: it is not there. 401: the token was revoked, and that also removes its webhooks. */
				if (response.statusCode >= 400 && ![401, 404].includes(response.statusCode)) return false;
				forget(data);
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const response = this.getResponseObject();
		const data = this.getWorkflowStaticData('node');
		const request = this.getRequestObject();
		const event = asObject(this.getBodyData());

		const secret = asText(data.webhookSecret);
		const rawBody = request.rawBody ?? Buffer.from(JSON.stringify(event));
		if (!secret || !signatureIsValid(secret, asText(this.getHeaderData()['facturel-firma']), rawBody)) {
			response.status(401).json({ message: 'Invalid signature' });
			return { noWebhookResponse: true };
		}

		const type = asText(event.tipo);
		const eventId = asText(event.id);
		const invoiceId = asText(asObject(event.datos).id);
		const events = this.getNodeParameter('events') as string[];
		const seen = Array.isArray(data.seenEvents) ? (data.seenEvents as string[]) : [];
		const ignored: IWebhookResponseData = { webhookResponse: { received: true } };

		if (!events.includes(type) || !/^\d{1,18}$/.test(invoiceId)) return ignored;
		if (eventId && seen.includes(eventId)) return ignored; // Delivered at least once.

		/* What goes into the workflow comes from the API, not from the event. If this
		   request does not work, n8n answers 500 and Facturel sends the event again. */
		const detail = await fetchInvoice(this, invoiceId);
		if (!detail || !EVENT_STATES[type].includes(invoiceState(detail))) return ignored;
		if (eventId) data.seenEvents = [...seen, eventId].slice(-REMEMBERED_EVENTS);

		return {
			webhookResponse: { received: true },
			workflowData: [
				this.helpers.returnJsonArray({
					event: { 'comprobante.emitido': 'issued', 'comprobante.rechazado': 'rejected' }[type] ?? 'cancelled',
					eventId,
					...toInvoice(detail, invoiceId),
				}),
			],
		};
	}
}
