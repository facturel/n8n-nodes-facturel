'use strict';
/* Runs the compiled nodes against the stand-in API: npm run build && npm test */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { start } = require('./mock-api');
const { Facturel } = require('../dist/nodes/Facturel/Facturel.node.js');
const { FacturelTrigger } = require('../dist/nodes/FacturelTrigger/FacturelTrigger.node.js');
const { FacturelApi } = require('../dist/credentials/FacturelApi.credentials.js');
const { normalizeSaleKey } = require('../dist/nodes/shared/saleKey.js');
const { parseAmount } = require('../dist/nodes/shared/invoice.js');

let mock;
test.before(async () => { mock = await start(); });
test.after(() => mock.server.close());
test.beforeEach(() => { mock.state.log.length = 0; mock.state.forced.length = 0; });

async function http(cred, req) {
	assert.strictEqual(cred, 'facturelApi');
	const url = new URL(req.url.replace('https://api.facturel.com.ar', `http://127.0.0.1:${mock.port}`));
	assert.strictEqual(url.hostname, '127.0.0.1', 'the token only travels to Facturel');
	for (const [k, v] of Object.entries(req.qs || {})) url.searchParams.set(k, v);
	const r = await fetch(url, { method: req.method, headers: { Authorization: 'Bearer fct_rw_test', 'Content-Type': 'application/json', ...req.headers }, body: req.body ? JSON.stringify(req.body) : undefined });
	const buf = Buffer.from(await r.arrayBuffer());
	if (req.encoding === 'arraybuffer') return buf;
	let body = buf.toString(); try { body = JSON.parse(body); } catch { /* empty */ }
	return { statusCode: r.status, headers: Object.fromEntries(r.headers), body };
}
const helpers = {
	httpRequestWithAuthentication: { call: (ctx, cred, req) => http(cred, req) },
	returnJsonArray: (x) => [].concat(x).map((json) => ({ json })),
	prepareBinaryData: async (data, fileName, mimeType) => ({ data: data.toString('base64'), fileName, mimeType }),
};
const node = { name: 'Facturel', type: 'x', typeVersion: 1, position: [0, 0], parameters: {}, id: '1' };

const BASE = { resource: 'invoice', operation: 'create', testMode: false, saleKey: 'mp-1234567890', customerType: 'finalConsumer',
	linesMode: 'fields', lines: { line: [{ description: 'Bolsa 15 kg', quantity: 2, unitPrice: 7500 }] }, pricesIncludeVat: true, options: {} };
async function run(params, { mode = 'trigger', items = 1, onError = false, type = 'n8n-nodes-facturel.facturel' } = {}) {
	const list = [].concat(params);
	const ctx = { getNode: () => ({ ...node, type }), getMode: () => mode, continueOnFail: () => onError, helpers,
		getInputData: () => Array.from({ length: Math.max(items, list.length) }, () => ({ json: {} })),
		getNodeParameter: (n, i, d) => { const p = list[Math.min(i, list.length - 1)]; return p[n] === undefined ? d : p[n]; } };
	const [out] = await Facturel.prototype.execute.call(ctx);
	return out;
}
const create = async (over = {}, o) => (await run({ ...BASE, ...over }, o))[0].json;
const posts = () => mock.state.log.filter((r) => r.path === '/v1/facturas');

test('sale key: same result as Facturel for the shared vectors', () => {
	const read = (f) => fs.readFileSync(path.join(__dirname, 'data', f), 'utf8').replace(/^\ufeff/, '').split(/\r?\n/);
	const [a, b] = [read('sale_keys_in.txt'), read('sale_keys_out.txt')];
	let n = 0;
	a.forEach((k, i) => { if (k && k === k.trim()) { n++; assert.strictEqual(normalizeSaleKey(k), b[i], k); } });
	assert.ok(n >= 12);
	assert.strictEqual(normalizeSaleKey('  '), '');
	assert.strictEqual(normalizeSaleKey(12345678), '12345678');
});

test('amounts: never guesses thousands', () => {
	assert.strictEqual(parseAmount('1500,50'), 1500.5);
	assert.strictEqual(parseAmount(1.234), 1.234);
	for (const bad of ['1.500', '1,500', '1.500,50', 'abc']) assert.throws(() => parseAmount(bad), Error, bad);
});

test('test mode simulates, sends no key and tells Facturel it was a live run', async () => {
	const r = await create({ testMode: true });
	assert.strictEqual(r.status, 'simulated'); assert.strictEqual(r.issued, false);
	const [p] = posts();
	assert.strictEqual(p.body.simular, true);
	assert.strictEqual(p.headers['idempotency-key'], undefined);
	assert.strictEqual(p.headers['facturel-corrida'], 'real');
});

test('manual run simulates even with test mode off, unless asked', async () => {
	const r = await create({ saleKey: 'manual-0001' }, { mode: 'manual' });
	assert.strictEqual(r.status, 'simulated'); assert.match(r.message, /by hand/);
	assert.strictEqual(posts()[0].headers['facturel-corrida'], undefined);
	const s = await create({ saleKey: 'manual-0001', options: { alsoIssueOn: ['manual'] } }, { mode: 'manual' });
	assert.strictEqual(s.status, 'issued');
});

test('sub-workflows and retries stop unless the option allows them', async () => {
	for (const mode of ['integrated', 'retry']) {
		await assert.rejects(create({ saleKey: `mode-${mode}` }, { mode }), /Nothing was issued/);
		assert.strictEqual((await create({ saleKey: `mode-${mode}`, testMode: true }, { mode })).status, 'simulated');
	}
	assert.strictEqual(posts().filter((p) => !p.body.simular).length, 0);
	assert.strictEqual((await create({ saleKey: 'mode-evaluation' }, { mode: 'evaluation' })).status, 'simulated');
	assert.strictEqual((await create({ saleKey: 'mode-retry', options: { alsoIssueOn: ['retry'] } }, { mode: 'retry' })).status, 'issued');
	await assert.rejects(create({ saleKey: 'mode-other', options: { alsoIssueOn: ['retry'] } }, { mode: 'integrated' }), /sub-workflow/);
});

test('only an explicit false turns Test Mode off', async () => {
	for (const testMode of [undefined, null, '', 0, 'false']) assert.strictEqual((await create({ testMode })).status, 'simulated');
	assert.ok(posts().every((p) => p.body.simular === true));
	await assert.rejects(create({ pricesIncludeVat: '' }), /Prices Include VAT/);
});

test('an AI agent does not issue unless the option allows it', async () => {
	const type = 'n8n-nodes-facturel.facturelTool';
	await assert.rejects(create({ saleKey: 'agent-0001' }, { type }), /AI agent/);
	assert.strictEqual(posts().length, 0);
	assert.strictEqual((await create({ saleKey: 'agent-0001', options: { alsoIssueOn: ['agent'] } }, { type })).status, 'issued');
});

test('an item that fails without a description has only "error"', async () => {
	const out = await run({ ...BASE, customerType: 'cuit', cuit: '123' }, { onError: true });
	assert.deepStrictEqual(Object.keys(out[0].json), ['error']);
});

test('a key that ended without an invoice never suggests a new key', async () => {
	mock.state.forced.push({ path: '/v1/facturas', status: 422, json: { ok: false, error: 'no_emitida', mensaje: 'Para intentar de nuevo, usa una clave nueva.', api_pedido: { estado: 'F', resultado: 'Falta el domicilio.' } } });
	await assert.rejects(create({ saleKey: 'ended-0001' }), (e) => /ended without an invoice/.test(e.message) && /Do not change the Sale Key/.test(e.description) && /Falta el domicilio/.test(e.description) && !/clave nueva/.test(e.message + e.description));
	for (const api_pedido of [{ estado: 'D', resultado: 'x' }, {}, undefined]) {
		mock.state.forced.push({ path: '/v1/facturas', status: 422, json: { ok: false, error: 'no_emitida', mensaje: 'usa una clave nueva', api_pedido } });
		await assert.rejects(create({ saleKey: 'ended-0002' }), (e) => /unknown whether/.test(e.message) && !/NOT invoiced|clave nueva/.test(e.message + e.description));
	}
	for (const mode of ['internal', 'chat']) assert.match((await create({ saleKey: 'mode-only-sim', options: { alsoIssueOn: ['agent', 'manual'] } }, { mode })).message, /only simulates/);
});

test('a key used by another token never suggests a new key', async () => {
	mock.state.forced.push({ path: '/v1/facturas', status: 409, json: { ok: false, error: 'clave_usada', mensaje: 'Usa una clave nueva.' } });
	await assert.rejects(create({ saleKey: 'used-00001' }), (e) => /already used by another token/.test(e.message) && /Do not change the sale key/.test(e.description) && !/clave nueva/.test(e.message + e.description));
});

test('issues, and the same key returns the same invoice', async () => {
	const a = await create({ options: { alreadyPaidWith: 'mercadopago' } });
	assert.strictEqual(a.status, 'issued'); assert.strictEqual(a.taxInvoice, true); assert.ok(a.cae); assert.match(a.number, /^00001-/); assert.strictEqual(a.date, '2026-12-22');
	assert.strictEqual(a.total, 15000); assert.strictEqual(a.paymentRecorded, true); assert.ok(a.pdfUrl);
	const [p] = posts();
	assert.strictEqual(p.headers['idempotency-key'], 'mp-1234567890');
	assert.strictEqual(p.headers['facturel-integracion'], 'n8n');
	const b = await create({ options: { alreadyPaidWith: 'mercadopago' } });
	assert.strictEqual(b.id, a.id); assert.strictEqual(b.repeated, true);
});

test('same key with other data stops', async () => {
	await create({ saleKey: 'other-data-1' });
	await assert.rejects(create({ saleKey: 'other-data-1', lines: { line: [{ description: 'x', quantity: 1, unitPrice: 1 }] } }), /already used with different data/);
});

test('an invoice of Facturel as key is a loop', async () => {
	await assert.rejects(create({ saleKey: 'cmp_85242' }), /invoices its own invoices/);
	assert.strictEqual(posts().length, 1);
});

test('empty key stops before calling Facturel, also in test mode', async () => {
	await assert.rejects(create({ saleKey: '  ', testMode: true }), /Sale Key is empty/);
	assert.strictEqual(posts().length, 0);
});

test('connection drop after issuing: tries again with the same key and finds the invoice', async () => {
	mock.state.forced.push({ path: '/v1/facturas', drop: true, after: (body, add) => {
		const c = add(body);
		mock.state.byKey.set('drop-00001', { id: c.id, print: crypto.createHash('sha256').update(JSON.stringify([body.items, body.cliente, body.id_cliente])).digest('hex') });
	} });
	const before = mock.state.invoices.size;
	const r = await create({ saleKey: 'drop-00001' });
	assert.strictEqual(r.repeated, true); assert.strictEqual(r.issued, true);
	assert.strictEqual(mock.state.invoices.size, before + 1);
	assert.deepStrictEqual(posts().map((p) => p.headers['idempotency-key']), ['drop-00001', 'drop-00001']);
});

test('waits on busy and per-minute limits, not on daily limits', async () => {
	mock.state.forced.push({ path: '/v1/facturas', status: 503, json: { error: 'ocupado' }, headers: { 'Retry-After': '1' } },
		{ path: '/v1/facturas', status: 429, json: { error: 'demasiados_pedidos' }, headers: { 'Retry-After': '1' } });
	assert.strictEqual((await create({ saleKey: 'busy-00001' })).status, 'issued');
	assert.strictEqual(posts().length, 3);
	mock.state.log.length = 0;
	mock.state.forced.push({ path: '/v1/facturas', status: 429, json: { error: 'tope_diario', mensaje: 'Tope' } });
	await assert.rejects(create({ saleKey: 'busy-00002' }), /daily limit/);
	assert.strictEqual(posts().length, 1);
});

test('rejected, without CAE and waiting for the owner are never "issued"', async () => {
	const answer = (estado, extra, cae = '') => ({ path: '/v1/facturas', status: 202, json: (body, add) => {
		const c = add(body, estado); c.cae = cae; return { ok: false, api_pedido: { id: 9, id_comprobante: c.id }, ...extra }; } });
	mock.state.forced.push(answer('R', { error: 'afip', cmp_rechazado: true, mensaje: 'CUIT mal' }));
	await assert.rejects(create({ saleKey: 'rejected-1' }), /ARCA rejected/);
	mock.state.forced.push(answer('P', { error: 'afip', mensaje: 'ARCA no contesta' }));
	await assert.rejects(create({ saleKey: 'nocae-0001' }), /not authorized this invoice yet/);
	mock.state.forced.push(answer('P', { error: 'revision', mensaje: 'En revision.' }));
	const r = await create({ saleKey: 'review-0001' });
	assert.strictEqual(r.status, 'needs_action'); assert.strictEqual(r.issued, false);
	mock.state.forced.push(answer('L', { ok: true }));
	const l = await create({ saleKey: 'internal-01' });
	assert.strictEqual(l.status, 'internal'); assert.strictEqual(l.taxInvoice, false); assert.match(l.message, /not an ARCA invoice/);
});

test('customers: CUIT, DNI, email and ID, each with its checks', async () => {
	const body = async (over) => { mock.state.log.length = 0; await create({ testMode: true, ...over }); return posts()[0].body; };
	assert.deepStrictEqual((await body({ customerType: 'cuit', cuit: '30-71234567-8', customerEmail: 'a@b.c' })).cliente, { cuit: '30712345678', email: 'a@b.c' });
	assert.deepStrictEqual((await body({ customerType: 'dni', dni: '30.123.456', customerName: 'Ana' })).cliente, { dni: '30123456', nombre: 'Ana' });
	assert.deepStrictEqual((await body({ customerType: 'email', email: 'a@b.c', customerName: 'Ana' })).cliente, { email: 'a@b.c', nombre: 'Ana' });
	assert.strictEqual((await body({ customerType: 'customerId', customerId: '7' })).id_cliente, 7);
	assert.strictEqual((await body({})).consumidor_final, true);
	await assert.rejects(create({ customerType: 'cuit', cuit: '123' }), /11 digits/);
	await assert.rejects(create({ customerType: 'dni', dni: '30123456' }), /name is missing/);
});

test('every option reaches Facturel with a valid shape', async () => {
	await create({ testMode: true, linesMode: 'json', linesJson: '[{"description":"A","quantity":"1,5","unitPrice":"100.50","vatRate":"10.5","discount":10}]',
		pricesIncludeVat: false, options: { notes: 'Hi', purchaseOrder: '99', dueDays: 10, sendEmail: false, servicePeriodStart: '2026-12-01T00:00:00', servicePeriodEnd: '2026-12-31T00:00:00.000-03:00' } });
	const b = posts()[0].body;
	assert.deepStrictEqual(b.items, [{ descripcion: 'A', cantidad: 1.5, precio_unitario: 100.5, alicuota_iva: '10.5', bonificacion: 10 }]);
	assert.deepStrictEqual([b.precio_final, b.enviar_correo, b.dias_vencimiento, b.periodo_desde, b.periodo_hasta, b.orden_compra, b.observaciones],
		[false, false, 10, '2026-12-01', '2026-12-31', '99', 'Hi']);
});

test('lines: up to 15, with description and price', async () => {
	const line = { description: 'x', quantity: 1, unitPrice: 1 };
	await assert.rejects(create({ lines: { line: Array(16).fill(line) } }), /up to 15/);
	await assert.rejects(create({ lines: { line: [{ ...line, quantity: 0 }] } }), /more than 0/);
	await assert.rejects(create({ linesMode: 'json', linesJson: [{ ...line, vat_rate: '10.5' }] }), /unknown field: "vat_rate"/);
	await assert.rejects(create({ lines: {} }), /at least one line/);
	await assert.rejects(create({ lines: { line: [{ ...line, description: '' }] } }), /no description/);
});

test('one bad sale does not stop the rest when the node continues on error', async () => {
	const out = await run([{ ...BASE, saleKey: 'batch-0001' }, { ...BASE, saleKey: '' }, { ...BASE, saleKey: 'batch-0003' }], { onError: true });
	assert.deepStrictEqual(out.map((o) => o.json.issued), [true, undefined, true]);
	assert.deepStrictEqual(out.map((o) => o.pairedItem.item), [0, 1, 2]);
	assert.match(out[1].json.error, /Sale Key is empty/);
	/* n8n only routes to the error output an item with just these fields. */
	assert.deepStrictEqual(Object.keys(out[1].json), ['error', 'message']);
});

test('get, list and download invoices', async () => {
	const made = await create({ saleKey: 'read-00001' });
	const inv = (operation, over) => run({ resource: 'invoice', operation, ...over });
	assert.strictEqual((await inv('get', { invoiceId: made.id }))[0].json.status, 'issued');
	assert.strictEqual((await inv('get', { invoiceId: String(made.invoiceId) }))[0].json.id, made.id);
	await assert.rejects(inv('get', { invoiceId: '999999' }), /not in this Facturel account/);
	await assert.rejects(inv('get', { invoiceId: '00001-00000003' }), /not valid/);
	const pdf = await inv('download', { invoiceId: made.id, binaryPropertyName: 'data' });
	assert.strictEqual(pdf[0].binary.data.mimeType, 'application/pdf');
	while (mock.state.invoices.size < 60) mock.add({ items: [{ descripcion: 'x', cantidad: 1, precio_unitario: 1 }] });
	assert.strictEqual((await inv('getAll', { returnAll: true, filters: { dateFrom: '2026-12-01T00:00:00' } })).length, mock.state.invoices.size);
	assert.strictEqual(mock.state.log.at(-1).query.desde, '01/12/2026');
	assert.strictEqual((await inv('getAll', { returnAll: false, limit: 3, filters: {} })).length, 3);
});

test('customers are never guessed', async () => {
	const get = (lookUpBy, lookUpValue) => run({ resource: 'customer', operation: 'get', lookUpBy, lookUpValue });
	assert.strictEqual((await get('name', 'lopez hnos'))[0].json.id, 1);
	assert.strictEqual((await get('taxId', '30-71234567-8'))[0].json.id, 1);
	assert.strictEqual((await get('id', '3'))[0].json.id, 3);
	await assert.rejects(get('name', 'Ana Ruiz'), /More than one/);
	await assert.rejects(get('name', 'lopez'), /No customer/);
	assert.strictEqual((await run({ resource: 'customer', operation: 'getAll', search: '', limit: 2 })).length, 2);
	assert.strictEqual((await run({ resource: 'product', operation: 'getAll', search: '', limit: 50 })).length, 2);
});

/* ---- Trigger ---- */
const hookCtx = (data, url = 'https://n8n.example.com/webhook/abc', events = ['comprobante.emitido']) => ({
	getNode: () => node, getWorkflowStaticData: () => data, getNodeWebhookUrl: () => url, getNodeParameter: () => events, helpers });
const life = new FacturelTrigger().webhookMethods.default;
async function deliver(data, event, { secret = data.webhookSecret, t = Math.floor(Date.now() / 1000), events } = {}) {
	const rawBody = Buffer.from(JSON.stringify(event));
	const v1 = crypto.createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
	let status = 200;
	const ctx = { ...hookCtx(data, undefined, events), getBodyData: () => event, getRequestObject: () => ({ rawBody }),
		getHeaderData: () => ({ 'facturel-firma': `t=${t},v1=${v1}` }),
		getResponseObject: () => ({ status(s) { status = s; return this; }, json() {} }) };
	const r = await FacturelTrigger.prototype.webhook.call(ctx);
	return { status, item: r.workflowData && r.workflowData[0][0].json };
}

test('trigger: registers, notices changes and removes its webhook', async () => {
	const data = {};
	assert.strictEqual(await life.checkExists.call(hookCtx(data)), false);
	assert.strictEqual(await life.create.call(hookCtx(data)), true);
	assert.strictEqual(await life.checkExists.call(hookCtx(data)), true);
	assert.strictEqual(await life.checkExists.call(hookCtx(data, undefined, ['comprobante.anulado'])), false);
	await life.create.call(hookCtx(data, undefined, ['comprobante.anulado']));
	assert.strictEqual(mock.state.hooks.size, 1, 'the previous one is removed');
	assert.strictEqual(await life.delete.call(hookCtx(data)), true);
	assert.strictEqual(mock.state.hooks.size, 0); assert.strictEqual(data.webhookSecret, undefined);
	for (const url of ['http://localhost:5678/webhook/x', 'https://n8n.example.com:5678/webhook/x']) {
		await assert.rejects(life.create.call(hookCtx({}, url)), /public https/);
	}
});

test('trigger: checks the signature, reads from the API and does not repeat events', async () => {
	const data = {};
	await life.create.call(hookCtx(data));
	const inv = mock.add({ items: [{ descripcion: 'x', cantidad: 1, precio_unitario: 120 }] });
	const event = { id: 'evt_1', tipo: 'comprobante.emitido', datos: { id: inv.id, total: 999 } };
	assert.strictEqual((await deliver(data, event, { secret: 'whsec_false' })).status, 401);
	assert.strictEqual((await deliver(data, event, { t: Math.floor(Date.now() / 1000) - 1000 })).status, 401);
	const ok = await deliver(data, event);
	assert.strictEqual(ok.item.total, 120, 'from the API, not from the event'); assert.strictEqual(ok.item.event, 'issued');
	assert.strictEqual((await deliver(data, event)).item, undefined, 'repeated delivery');
	inv.estado = 'X';
	assert.strictEqual((await deliver(data, { ...event, id: 'evt_2' })).item, undefined, 'cancelled in the meantime');
	assert.strictEqual((await deliver(data, { id: 'evt_3', tipo: 'prueba', datos: { mensaje: 'x' } })).item, undefined);
	inv.estado = 'A';
	mock.state.forced.push({ path: `/v1/comprobantes/${inv.id}`, status: 200, json: { ok: false, error: 'tecnico' } });
	await assert.rejects(deliver(data, { ...event, id: 'evt_5' }), /could not read/);
	assert.strictEqual((await deliver(data, { ...event, id: 'evt_5' })).item.id, 'cmp_' + inv.id, 'the second delivery is not lost');
	mock.state.forced.push({ path: `/v1/comprobantes/${inv.id}`, status: 404, json: {} });
	assert.strictEqual((await deliver(data, { ...event, id: 'evt_4' })).item, undefined);
});

test('the customer type can be an expression', () => {
	/* With an expression n8n treats every customer field as visible: a required one would stop the workflow. */
	const byType = new Facturel().description.properties.filter((p) => p.displayOptions?.show?.customerType);
	assert.ok(byType.length > 3);
	assert.deepStrictEqual(byType.filter((p) => p.required).map((p) => p.name), []);
});

test('texts: English only, and the credential only talks to Facturel', () => {
	const text = JSON.stringify([new Facturel().description, new FacturelTrigger().description]);
	assert.doesNotMatch(text, /[¿¡ñ]/);
	const c = new FacturelApi();
	assert.strictEqual(c.test.request.baseURL, 'https://api.facturel.com.ar');
	assert.strictEqual(c.properties[0].typeOptions.password, true);
});
