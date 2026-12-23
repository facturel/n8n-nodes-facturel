import {
	NodeApiError,
	NodeOperationError,
	sleep,
	type IDataObject,
	type IExecuteFunctions,
	type IHookFunctions,
	type IHttpRequestMethods,
	type IHttpRequestOptions,
	type IWebhookFunctions,
	type JsonObject,
} from 'n8n-workflow';

export const API_URL = 'https://api.facturel.com.ar';

export type FacturelContext = IExecuteFunctions | IHookFunctions | IWebhookFunctions;

export interface ApiResponse {
	statusCode: number;
	headers: IDataObject;
	body: IDataObject;
}

export interface RequestOptions {
	method?: IHttpRequestMethods;
	path: string;
	qs?: IDataObject;
	body?: IDataObject;
	headers?: IDataObject;
	timeout?: number;
	/** Extra attempts when Facturel is busy or the connection drops. */
	retries?: number;
}

/** Limits that reset the next day: trying again in a minute does not help. */
const DAILY_LIMITS = [
	'tope_diario',
	'tope_clientes',
	'tope_padron',
	'tope_simulacros',
	'limite_diario',
];

const MAX_WAIT_SECONDS = 60;

export const asObject = (value: unknown): IDataObject =>
	value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as IDataObject)
		: {};

export const asList = (value: unknown): IDataObject[] =>
	Array.isArray(value) ? (value as IDataObject[]) : [];

export const asText = (value: unknown): string =>
	value === undefined || value === null ? '' : String(value).trim();

function parseBody(raw: unknown): IDataObject {
	if (typeof raw === 'string') {
		try {
			return asObject(JSON.parse(raw));
		} catch {
			return {};
		}
	}
	return asObject(raw);
}

export function isRetryable(response: ApiResponse): boolean {
	const code = asText(response.body.error);
	if (response.statusCode === 429) return !DAILY_LIMITS.includes(code);
	if (response.statusCode === 409) return code === 'en_proceso';
	return response.statusCode >= 500;
}

function waitSeconds(response: ApiResponse | undefined, attempt: number): number {
	const header = parseInt(asText(response?.headers?.['retry-after']), 10);
	const seconds = Number.isFinite(header) && header > 0 ? header : 5 * attempt;
	return Math.min(seconds, MAX_WAIT_SECONDS);
}

/**
 * Sends a request and returns the response whatever its status code is.
 * Repeating a request is always safe: invoices carry an Idempotency-Key.
 */
export async function facturelRequest(
	context: FacturelContext,
	options: RequestOptions,
): Promise<ApiResponse> {
	const request: IHttpRequestOptions = {
		method: options.method ?? 'GET',
		url: API_URL + options.path,
		headers: {
			Accept: 'application/json',
			'Facturel-Integracion': 'n8n',
			...options.headers,
		},
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		timeout: options.timeout ?? 30000,
	};
	if (options.qs) request.qs = options.qs;
	if (options.body) request.body = options.body;

	const attempts = 1 + (options.retries ?? 2);
	for (let attempt = 1; ; attempt++) {
		let response: ApiResponse | undefined;
		try {
			const raw = (await context.helpers.httpRequestWithAuthentication.call(
				context,
				'facturelApi',
				request,
			)) as { statusCode: number; headers?: IDataObject; body?: unknown };
			response = {
				statusCode: raw.statusCode,
				headers: raw.headers ?? {},
				body: parseBody(raw.body),
			};
		} catch (error) {
			if (attempt >= attempts) {
				throw new NodeApiError(context.getNode(), error as JsonObject, {
					message: 'Could not reach Facturel',
					description:
						options.path === '/v1/facturas' && options.body?.simular !== true
							? 'It is unknown whether the invoice was issued. Run the node again with the same sale key: if it was issued you get that same invoice, and if not, it is issued. Do not issue it by hand.'
							: 'Check your connection and run the node again.',
				});
			}
		}
		if (response && (attempt >= attempts || !isRetryable(response))) return response;
		await sleep(waitSeconds(response, attempt) * 1000);
	}
}

/** Explains a response with status 400 or higher in terms the user can act on. */
export function describeResponse(response: ApiResponse, issuing: boolean) {
	const code = asText(response.body.error);
	const detail = asText(response.body.mensaje);
	const status = response.statusCode;
	const withDetail = (text: string) => (detail ? `${text} Facturel says: ${detail}` : text);

	if (status === 401) {
		return {
			message: 'Facturel does not accept this token',
			description:
				'It was revoked or it expired. Create a new one in Facturel (Más > API) and update the credential. Before you run old sales again, check in Facturel that they are not already invoiced.',
		};
	}
	if (status === 403) {
		return {
			message: 'This token is not allowed to do this',
			description: withDetail(
				'Create a new token in Facturel (Más > API) with the "Para Zapier o Make" preset. To create invoices, also tick the permission to issue.',
			),
		};
	}
	if (code === 'clave_otros_datos') {
		return {
			message: 'This sale key was already used with different data',
			description:
				'Nothing was issued. Map "Sale Key" to the order or payment number, which must be different for each sale.',
		};
	}
	if (code === 'clave_usada') {
		return {
			message: 'This sale key was already used by another token or request of this account',
			description:
				'Nothing was issued now, but this sale may already be invoiced: look for it in Facturel first. Do not change the sale key, because that could invoice the sale twice.',
		};
	}
	if (code === 'no_emitida') {
		const request = asObject(response.body.api_pedido);
		const keepKey =
			'Do not change the Sale Key of the workflow, because sales that are already invoiced would be invoiced again.';
		/* Only these states are certain. After an interruption (D) there may be an invoice. */
		if (!['F', 'R', 'V'].includes(asText(request.estado))) {
			return {
				message: 'It is unknown whether this sale was invoiced',
				description: `The first try was interrupted. Look for this sale in Facturel before you do anything: if it is there, do not issue it again; if it is not, issue it from Facturel. ${keepKey}`,
			};
		}
		const reason = asText(request.resultado);
		return {
			message: 'This sale key ended without an invoice',
			description: `This sale is NOT invoiced and this key will not issue it. Issue this sale from Facturel. ${keepKey}${reason ? ` Reason: ${reason}` : ''}`,
		};
	}
	if (code === 'cadena') {
		return {
			message: 'Facturel paused this token because the workflow invoices its own invoices',
			description:
				'The sale key belongs to an existing Facturel invoice. Do not use data from the Facturel Trigger to create invoices in the same account. If this is intended, resume the token in Facturel (Más > API).',
		};
	}
	if (status === 429) {
		return DAILY_LIMITS.includes(code)
			? {
					message: 'You reached a daily limit in Facturel',
					description: withDetail('This was not done. Run it again tomorrow.'),
				}
			: {
					message: 'Too many requests to Facturel',
					description: 'Wait a minute and run the node again.',
				};
	}
	if (issuing && (status >= 500 || code === 'en_proceso')) {
		return {
			message: 'It is unknown whether the invoice was issued',
			description: withDetail(
				'Run the node again with the same sale key: if it was issued you get that same invoice, and if not, it is issued. It never comes out twice. Do not issue it by hand.',
			),
		};
	}
	if (status >= 500) {
		return {
			message: 'Facturel is busy',
			description: 'Run the node again in a minute.',
		};
	}
	return {
		message: `Facturel did not accept this request (${code || status})`,
		description: detail ? `Facturel says: ${detail}` : '',
	};
}

export function throwResponse(
	context: FacturelContext,
	response: ApiResponse,
	options: { itemIndex?: number; issuing?: boolean } = {},
): never {
	const { message, description } = describeResponse(response, options.issuing ?? false);
	throw new NodeApiError(context.getNode(), response.body as JsonObject, {
		message,
		description,
		httpCode: String(response.statusCode),
		itemIndex: options.itemIndex,
	});
}

/** Request that expects a successful JSON answer. */
export async function facturelJson(
	context: FacturelContext,
	options: RequestOptions,
	itemIndex?: number,
): Promise<IDataObject> {
	const response = await facturelRequest(context, options);
	if (response.statusCode >= 400) throwResponse(context, response, { itemIndex });
	/* The API may answer 200 with ok:false (for example, a record that does not exist). */
	if (response.body.ok === false) {
		throw new NodeOperationError(
			context.getNode(),
			`Facturel could not answer this request (${asText(response.body.error) || 'no code'})`,
			{
				itemIndex,
				description: response.body.mensaje ? `Facturel says: ${asText(response.body.mensaje)}` : '',
			},
		);
	}
	return response.body;
}
