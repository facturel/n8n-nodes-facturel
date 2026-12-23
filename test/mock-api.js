'use strict';
/* Stand-in for the Facturel API, for tests only. It checks every invoice against the
   schema of the public OpenAPI document (openapi.json next to this file) and keeps
   the same rules for repeated keys. Nothing here talks to Facturel or ARCA. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const openapi = JSON.parse(fs.readFileSync(path.join(__dirname, 'openapi.json'), 'utf8'));
const schema =
	openapi.paths['/v1/facturas'].post.requestBody.content['application/json'].schema;

function check(s, v, at = 'body') {
	const errs = [];
	const type = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
	const types = s.type === undefined ? [] : [].concat(s.type);
	const okType = types.length === 0 || types.some((t) =>
		t === type || (t === 'integer' && Number.isInteger(v)) || (t === 'number' && type === 'number'));
	if (!okType) return [`${at}: ${type}, expected ${types}`];
	if (s.enum && !s.enum.includes(v)) errs.push(`${at}: ${v} not in enum`);
	if (type === 'object') {
		for (const k of s.required || []) if (v[k] === undefined) errs.push(`${at}.${k} missing`);
		for (const k of Object.keys(v)) {
			if (s.properties && s.properties[k]) errs.push(...check(s.properties[k], v[k], `${at}.${k}`));
			else if (s.additionalProperties === false) errs.push(`${at}.${k} unknown`);
		}
	}
	if (type === 'array') {
		if (s.maxItems && v.length > s.maxItems) errs.push(`${at} too long`);
		v.forEach((x, i) => errs.push(...check(s.items || {}, x, `${at}[${i}]`)));
	}
	if (type === 'string' && s.maxLength && v.length > s.maxLength) errs.push(`${at} too long`);
	if (type === 'string' && s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${at} pattern`);
	return errs;
}

function start(port = 0) {
	const state = { log: [], byKey: new Map(), invoices: new Map(), hooks: new Map(), next: 85000, forced: [] };
	const detail = (c) => ({
		ok: true,
		comprobante: { id: c.id, tipo: 'FC', letra: 'C', punto_venta: 1, numero: c.id - 84999, fecha: '22/12/2026',
			total: c.total, moneda: 'ARS', estado: c.estado, cae: c.cae },
		cliente: { razon_social: 'Consumidor Final' }, items: c.items || [],
		id_publico: 'cmp_' + c.id, numero_completo: '00001-' + String(c.id - 84999).padStart(8, '0'),
		...(c.cae ? { ver_url: 'https://facturel.com.ar/ver/x' + c.id, pdf_url: 'https://facturel.com.ar/ver/x' + c.id + '/pdf' } : {}),
	});
	const add = (body, estado = 'A') => {
		const id = state.next++;
		const total = body.items.reduce((a, l) => a + l.cantidad * l.precio_unitario * (1 - (l.bonificacion || 0) / 100), 0);
		const c = { id, total, estado, cae: estado === 'A' ? '7' + String(id).padStart(13, '0') : '', items: body.items };
		state.invoices.set(id, c);
		return c;
	};
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (d) => chunks.push(d));
		req.on('end', () => {
			const url = new URL(req.url, 'http://x');
			const text = Buffer.concat(chunks).toString('utf8');
			const body = text ? JSON.parse(text) : undefined;
			state.log.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
			const send = (code, json, headers = {}) => {
				res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
				res.end(json === undefined ? '' : JSON.stringify(json));
			};
			if (req.headers.authorization !== 'Bearer fct_rw_test') return send(401, { error: 'token_invalido', mensaje: 'El token no es valido o fue revocado.' });
			const forced = state.forced[0];
			if (forced && forced.path === url.pathname && (!forced.method || forced.method === req.method)) {
				state.forced.shift();
				if (forced.after) forced.after(body, add);
				if (forced.drop) return req.socket.destroy();
				return send(forced.status, typeof forced.json === 'function' ? forced.json(body, add) : forced.json, forced.headers);
			}
			let m;
			if (url.pathname === '/v1/cuenta') return send(200, { nombre_token: 'test', plan: 'PRO', facturacion_electronica: true, scopes: [] });
			if (url.pathname === '/v1/facturas' && req.method === 'POST') {
				const errs = check(schema, body);
				const who = ['id_cliente', 'cliente', 'consumidor_final'].filter((k) => body[k] !== undefined);
				if (who.length !== 1) errs.push('one customer expected, got ' + who);
				if (errs.length) return send(400, { error: 'parametro', mensaje: errs.join('; ') });
				if (body.simular) return send(200, { ok: true, simulado: true, tipo: 'FC', neto: 100, iva: 0, total: 100, cliente: { nombre: 'Consumidor Final' } });
				const key = req.headers['idempotency-key'] || '';
				if (!/^[A-Za-z0-9._:-]{8,64}$/.test(key)) return send(400, { error: 'idempotency_key', mensaje: 'Falta Idempotency-Key' });
				if (/^cmp_/.test(key)) return send(409, { error: 'cadena', mensaje: 'x' });
				const print = crypto.createHash('sha256').update(JSON.stringify([body.items, body.cliente, body.id_cliente])).digest('hex');
				const old = state.byKey.get(key);
				if (old && old.print !== print) return send(409, { error: 'clave_otros_datos', mensaje: 'x' });
				if (old) return send(200, { ok: true, repetido: true, id_comprobante: old.id, api_pedido: { id: 1, estado: 'A' } });
				const c = add(body);
				state.byKey.set(key, { id: c.id, print });
				return send(201, { ok: true, id_comprobante: c.id, api_pedido: { id: 1, estado: 'A' }, cliente: { id: 7 },
					ver_url: 'https://facturel.com.ar/ver/x' + c.id, correo: { enviado: false, motivo: 'consumidor_final' }, cobro: { registrado: !!body.cobrada } });
			}
			if ((m = /^\/v1\/comprobantes\/(\d+)\/pdf$/.exec(url.pathname))) {
				res.writeHead(200, { 'Content-Type': 'application/pdf' });
				return res.end(Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3 test', 'latin1'));
			}
			if ((m = /^\/v1\/comprobantes\/(\d+)$/.exec(url.pathname))) {
				const c = state.invoices.get(Number(m[1]));
				return c ? send(200, detail(c)) : send(200, { ok: false, error: 'no_encontrado', mensaje: 'No existe' });
			}
			if (url.pathname === '/v1/comprobantes') {
				const all = [...state.invoices.values()];
				const page = Number(url.searchParams.get('pagina') || 1);
				return send(200, { comprobantes: all.slice((page - 1) * 50, page * 50).map((c) => detail(c).comprobante), total: all.length, pagina: page, paginas: Math.max(1, Math.ceil(all.length / 50)) });
			}
			if (url.pathname === '/v1/clientes') {
				const all = [{ id: 1, razon_social: 'López Hnos', cuit: '30712345678' }, { id: 2, razon_social: 'López Hnos Norte', cuit: '30712345679' }, { id: 3, razon_social: 'Ana Ruiz', dni: '30123456' }, { id: 4, razon_social: 'Ana Ruiz', dni: '28123456' }];
				const f = (url.searchParams.get('filtro') || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
				const rows = all.filter((c) => !f || JSON.stringify(c).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(f));
				return send(200, { ok: true, clientes: rows, cantidad_total: rows.length });
			}
			if (url.pathname === '/v1/clientes/3') return send(200, { ok: true, cliente: { id: 3, razon_social: 'Ana Ruiz' } });
			if (url.pathname === '/v1/articulos') return send(200, { ok: true, articulos: [{ id: 1, descripcion: 'Bolsa' }, { id: 2, descripcion: 'Caja' }] });
			if (url.pathname === '/v1/webhooks' && req.method === 'POST') {
				const id = 200 + state.hooks.size + 1;
				state.hooks.set(id, { id, ...body, secret: 'whsec_test' + id });
				return send(201, { id, eventos: body.eventos, secreto: 'whsec_test' + id });
			}
			if (url.pathname === '/v1/webhooks') return send(200, { webhooks: [...state.hooks.values()].map((h) => ({ id: h.id, estado: 'activo' })) });
			if ((m = /^\/v1\/webhooks\/(\d+)$/.exec(url.pathname))) { state.hooks.delete(Number(m[1])); return send(204); }
			send(404, { error: 'ruta_desconocida' });
		});
	});
	return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, state, add, port: server.address().port })));
}

module.exports = { start };
if (require.main === module) start(Number(process.argv[2])).then(({ port, state, add }) => {
	add({ items: [{ descripcion: 'x', cantidad: 1, precio_unitario: 10 }] });
	http.createServer((q, r) => r.end(JSON.stringify({ log: state.log, hooks: [...state.hooks.values()], invoices: [...state.invoices.values()] }))).listen(port + 1, '127.0.0.1');
	console.log('mock on', port);
});
