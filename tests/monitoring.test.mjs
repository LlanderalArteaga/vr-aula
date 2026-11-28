import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ApiError, VrApiClient } from '../src/monitoring/apiClient.js';
import { AttemptSession } from '../src/monitoring/attemptSession.js';
import { getClassificationForPiece, getContainerIdForBin } from '../src/monitoring/classification.js';

const token = 'a'.repeat(64);
const response = (payload, status = 200) => new Response(JSON.stringify(payload), {
	status,
	headers: { 'Content-Type': 'application/json' }
});
const confirmedEvent = (attemptId, event, correct = true, elapsed = 1234) => ({
	id_evento: 1,
	id_intento: attemptId,
	codigo: event.codigo,
	tipo_objeto: ({ ESF: 'Esfera', CUB: 'Cubo', PIR: 'Pirámide', HEX: 'Prisma hexagonal' })[event.codigo.slice(0, 3)],
	contenedor: ({ 1: 'Esferas', 2: 'Cubos', 3: 'Pirámides', 4: 'Prismas hexagonales' })[event.id_contenedor],
	clave_evento: event.clave_evento,
	es_correcto: correct ? 1 : 0,
	fecha_hora: '2026-11-28T00:38:48.099Z',
	tiempo_transcurrido_ms: elapsed
});

function startPayload(id = 21) { return { id_intento: id, token }; }

test('la identidad estable genera los 20 códigos y la correspondencia exacta del SQL', () => {
	const categories = [
		['sphere', 'ESF', 1], ['cube', 'CUB', 2], ['pyramid', 'PIR', 3], ['hex-prism', 'HEX', 4]
	];
	const codes = [];
	for (const [categoryId, prefix, container] of categories) {
		assert.equal(getContainerIdForBin(categoryId), container);
		for (let number = 1; number <= 5; number += 1) {
			const classification = getClassificationForPiece({ id: `${categoryId}-${number}`, categoryId });
			assert.equal(classification.code, `${prefix}-0${number}`);
			assert.equal(classification.expectedContainerId, container);
			codes.push(classification.code);
		}
	}
	assert.equal(new Set(codes).size, 20);
	assert.throws(() => getClassificationForPiece({ id: 'cube-6', categoryId: 'cube' }), TypeError);
});

test('inicio envía POST sin cuerpo ni Bearer y valida id y token', async () => {
	let captured;
	const client = new VrApiClient({ baseUrl: 'https://proxy.example/api', fetchImpl: async (url, init) => {
		captured = { url, init };
		return response(startPayload(), 201);
	}});
	assert.deepEqual(await client.createAttempt(), startPayload());
	assert.equal(captured.url, 'https://proxy.example/api/intentos');
	assert.equal(captured.init.method, 'POST');
	assert.equal(captured.init.body, undefined);
	assert.equal(captured.init.headers.Authorization, undefined);
	assert.equal(captured.init.cache, 'no-store');
	assert.equal(captured.init.credentials, 'omit');
});

test('un fallo al crear no se reintenta automáticamente ni simula el inicio', async () => {
	let calls = 0;
	const api = new VrApiClient({ fetchImpl: async () => { calls += 1; return response({ detail: 'offline', code: 'down' }, 503); } });
	const session = new AttemptSession(api);
	await assert.rejects(session.startAttempt(), ApiError);
	assert.equal(calls, 1);
	assert.equal(session.attempt, null);
});

test('doble pulsación de inicio comparte una solicitud POST única', async () => {
	let calls = 0;
	let release;
	const api = new VrApiClient({ fetchImpl: () => {
		calls += 1;
		return new Promise(resolve => { release = () => resolve(response(startPayload(), 201)); });
	} });
	const session = new AttemptSession(api);
	const first = session.startAttempt();
	const second = session.startAttempt();
	assert.strictEqual(first, second);
	assert.equal(calls, 1);
	release();
	assert.deepEqual(await first, { id_intento: 21 });
	assert.equal(session.attempt.estado, 'EN_CURSO');
});

test('el cliente acepta respuestas reales de clasificación correcta e incorrecta', async () => {
	const requests = [];
	const api = new VrApiClient({ fetchImpl: async (url, init) => {
		const sent = JSON.parse(init.body);
		requests.push({ url, init, sent });
		return response(confirmedEvent(21, sent, sent.codigo === 'ESF-01'), 201);
	}});
	const hit = { codigo: 'ESF-01', id_contenedor: 1, clave_evento: 'key-hit' };
	const wrong = { codigo: 'CUB-01', id_contenedor: 3, clave_evento: 'key-wrong' };
	assert.equal((await api.registerClassification(21, token, hit)).es_correcto, true);
	assert.equal((await api.registerClassification(21, token, wrong)).es_correcto, false);
	assert.equal(requests[0].init.method, 'POST');
	assert.equal(requests[0].init.headers.Authorization, `Bearer ${token}`);
	assert.equal(requests[0].sent.token, undefined);
	assert.equal(requests[0].url, 'https://vr-proxy-five.vercel.app/api/intentos/21/eventos');
});

test('normaliza el BOOLEAN de MySQL serializado como TINYINT 1/0', async () => {
	let correct = 1;
	const api = new VrApiClient({ fetchImpl: async (_url, init) => {
		const event = JSON.parse(init.body);
		return response({ ...confirmedEvent(21, event, true), es_correcto: correct }, 201);
	}});
	const event = { codigo: 'ESF-01', id_contenedor: 1, clave_evento: 'tinyint-key' };
	assert.equal((await api.registerClassification(21, token, event)).es_correcto, true);
	correct = 0;
	assert.equal((await api.registerClassification(21, token, event)).es_correcto, false);
});

test('acepta la fila real plana de vw_historico_eventos sin id_contenedor y normaliza el ID validado por nombre', async () => {
	const event = { codigo: 'ESF-01', id_contenedor: 1, clave_evento: '31fafed2-eedb-4c21-aa5c-2259449f412d' };
	const row = {
		id_evento: 207,
		id_intento: 13,
		clave_evento: event.clave_evento,
		codigo: 'ESF-01',
		tipo_objeto: 'Esfera',
		contenedor: 'Esferas',
		es_correcto: 1,
		fecha_hora: '2026-11-28T00:38:48.099Z',
		tiempo_transcurrido_ms: 183406
	};
	const api = new VrApiClient({ fetchImpl: async () => response(row, 201) });
	const confirmed = await api.registerClassification(13, token, event);
	assert.equal(confirmed.id_evento, 207);
	assert.equal(confirmed.id_contenedor, 1);
	assert.equal(confirmed.es_correcto, true);
	assert.equal(row.id_contenedor, undefined, 'the server view does not expose this column');
});

test('valida respuestas reales de clasificación incorrecta y rechaza labels que no corresponden al ID enviado', async () => {
	const event = { codigo: 'CUB-01', id_contenedor: 3, clave_evento: 'wrong-event' };
	const row = confirmedEvent(13, event, false, 183406);
	const api = new VrApiClient({ fetchImpl: async () => response(row, 201) });
	const confirmed = await api.registerClassification(13, token, event);
	assert.equal(confirmed.es_correcto, false);
	assert.equal(confirmed.id_contenedor, 3);

	const malformed = new VrApiClient({ fetchImpl: async () => response({ ...row, contenedor: 'Cubos' }, 201) });
	await assert.rejects(malformed.registerClassification(13, token, event), error => error instanceof ApiError && error.code === 'invalid_response');
});

test('no desenvuelve estructuras anidadas que no pertenecen al contrato REST', async () => {
	const event = { codigo: 'ESF-01', id_contenedor: 1, clave_evento: 'nested-event' };
	const api = new VrApiClient({ fetchImpl: async () => response({ evento: 'clasificacion_registrada', datos_confirmados: confirmedEvent(13, event) }, 201) });
	await assert.rejects(api.registerClassification(13, token, event), error => error instanceof ApiError && error.code === 'invalid_response');
});

test('la confirmación REST validada alimenta el conteo existente y bloquea solo aciertos confirmados', async () => {
	const [main, interaction] = await Promise.all([
		readFile(new URL('../src/main.js', import.meta.url), 'utf8'),
		readFile(new URL('../src/interaction/interactionController.js', import.meta.url), 'utf8')
	]);
	assert.match(main, /onEventConfirmed:\s*\(event, detail\)\s*=>[\s\S]*interaction\.confirmClassification\(detail\.pieceId, event/);
	const confirmation = interaction.slice(interaction.indexOf('\tconfirmClassification('), interaction.indexOf('\n\tconfirmAttemptFinalized('));
	assert.match(confirmation, /this\.state\.score\.attempts \+= 1/);
	assert.match(confirmation, /if \(event\.es_correcto\)[\s\S]*this\.#classifyPiece\(piece, event, now\)/);
	assert.match(confirmation, /this\.state\.score\.errors \+= 1/);
	const classifyPiece = interaction.slice(interaction.indexOf('\t#classifyPiece('), interaction.indexOf('\n\t#keepHeldPieceAboveTables('));
	assert.match(classifyPiece, /if \(piece\.classified \|\| piece\.counted\) return/);
	assert.match(classifyPiece, /piece\.classified = true/);
	assert.match(classifyPiece, /piece\.counted = true/);
});

test('la resincronización al reanudar usa GET dashboard sin enviar el token', async () => {
	let captured;
	const client = new VrApiClient({ fetchImpl: async (url, init) => {
		captured = { url, init };
		return response({ resumen: { id_intento: 21, estado: 'EN_CURSO', tiempo_transcurrido_ms: 9000 }, contenedores: [] });
	}});
	const summary = await client.getAttemptDashboard(21);
	assert.equal(summary.tiempo_transcurrido_ms, 9000);
	assert.equal(captured.url, 'https://vr-proxy-five.vercel.app/api/intentos/21/dashboard');
	assert.equal(captured.init.method, 'GET');
	assert.equal(captured.init.headers.Authorization, undefined);
});

test('un POST confirmado en MySQL pero sin respuesta se confirma en el reintento idempotente con el mismo UUID', async () => {
	let calls = 0;
	const bodies = [];
	let persistedRow;
	let persistedEvents = 0;
	const local = { aciertos: 0, errores: 0, piezasBloqueadas: new Set() };
	const api = new VrApiClient({ fetchImpl: async (_url, init) => {
		if (init.method === 'POST' && !init.body) return response(startPayload(), 201);
		calls += 1;
		bodies.push(JSON.parse(init.body));
		if (calls === 1) {
			// Simulate the stored procedure committing, followed by a lost HTTP response.
			persistedRow = confirmedEvent(21, bodies.at(-1), true);
			persistedEvents += 1;
			throw new TypeError('response lost after commit');
		}
		// Same UUID returns the exact persisted row instead of inserting another event.
		return response(persistedRow, 201);
	} });
	const session = new AttemptSession(api, {
		onEventConfirmed: event => {
			if (event.es_correcto) {
				local.aciertos += 1;
				local.piezasBloqueadas.add(event.codigo);
			} else local.errores += 1;
		}
	}, { uuid: () => '31fafed2-eedb-4c21-aa5c-2259449f412d', retryBaseMs: 1, retryMaxMs: 1 });
	await session.startAttempt();
	const promise = session.enqueueClassification({ pieceId: 'sphere-1', codigo: 'ESF-01', id_contenedor: 1 });
	const confirmed = await promise;
	assert.equal(confirmed.id_evento, 1);
	assert.equal(confirmed.clave_evento, '31fafed2-eedb-4c21-aa5c-2259449f412d');
	assert.equal(confirmed.id_contenedor, 1);
	assert.equal(calls, 2);
	assert.deepEqual(bodies[0], bodies[1]);
	assert.equal(persistedEvents, 1);
	assert.deepEqual(local, { aciertos: 1, errores: 0, piezasBloqueadas: new Set(['ESF-01']) });
	assert.equal(session.pendingCount, 0);
});

test('la cola transmite eventos en orden y no admite dos registros del mismo UUID', async () => {
	const order = [];
	let nextKey = 0;
	const api = {
		createAttempt: async () => ({ id_intento: 31, token }),
		registerClassification: async (id, _token, event) => {
			order.push(event.codigo);
			return confirmedEvent(id, event);
		}
	};
	const session = new AttemptSession(api, {}, { uuid: () => `uuid-${++nextKey}` });
	await session.startAttempt();
	const first = session.enqueueClassification({ pieceId: 'sphere-1', codigo: 'ESF-01', id_contenedor: 1 });
	const second = session.enqueueClassification({ pieceId: 'cube-1', codigo: 'CUB-01', id_contenedor: 2 });
	await Promise.all([first, second]);
	assert.deepEqual(order, ['ESF-01', 'CUB-01']);

	const duplicateSession = new AttemptSession(api, {}, { uuid: () => 'fixed-key' });
	await duplicateSession.startAttempt();
	const one = duplicateSession.enqueueClassification({ pieceId: 'sphere-1', codigo: 'ESF-01', id_contenedor: 1 });
	await one;
	assert.throws(() => duplicateSession.enqueueClassification({ pieceId: 'sphere-1', codigo: 'ESF-01', id_contenedor: 1 }), /UUID/);
});

test('las veinte clasificaciones correctas se vacían antes de solicitar una sola finalización', async () => {
	const operations = [];
	let finalized;
	const done = new Promise(resolve => { finalized = resolve; });
	let nextKey = 0;
	const api = {
		createAttempt: async () => ({ id_intento: 44, token }),
		registerClassification: async (id, _token, event) => {
			operations.push(`event:${event.codigo}`);
			return confirmedEvent(id, event, true, operations.length * 100);
		},
		finalizeAttempt: async id => {
			operations.push('finalize');
			const summary = { id_intento: id, estado: 'FINALIZADO', tiempo_transcurrido_ms: 5000 };
			finalized(summary);
			return summary;
		}
	};
	const session = new AttemptSession(api, { onAttemptFinalized: () => {} }, { uuid: () => `key-${++nextKey}` });
	await session.startAttempt();
	const categories = [['sphere', 'ESF', 1], ['cube', 'CUB', 2], ['pyramid', 'PIR', 3], ['hex-prism', 'HEX', 4]];
	const pending = [];
	for (const [categoryId, prefix, containerId] of categories) {
		for (let number = 1; number <= 5; number += 1) {
			pending.push(session.enqueueClassification({ pieceId: `${categoryId}-${number}`, codigo: `${prefix}-0${number}`, id_contenedor: containerId }));
		}
	}
	await Promise.all(pending);
	assert.equal(session.attempt.estado, 'FINALIZANDO');
	const summary = await done;
	assert.equal(summary.estado, 'FINALIZADO');
	assert.equal(operations.filter(item => item === 'finalize').length, 1);
	assert.equal(operations.at(-1), 'finalize');
	assert.equal(session.attempt.estado, 'FINALIZADO');
	assert.equal(await session.cancelActive(), 'FINALIZADO');
	assert.equal(operations.includes('cancel'), false);
});

test('cancelar conserva la sesión en caso de error y no permite mezclar una cola pendiente', async () => {
	let cancelCalls = 0;
	const api = {
		createAttempt: async () => ({ id_intento: 51, token }),
		registerClassification: () => new Promise(() => {}),
		cancelAttempt: async (id, suppliedToken) => {
			cancelCalls += 1;
			if (cancelCalls === 1) throw new ApiError('offline', { retryable: true });
			return { id_intento: id, estado: 'CANCELADO', tiempo_transcurrido_ms: 500 };
		}
	};
	const session = new AttemptSession(api, {}, { uuid: () => 'one', retryBaseMs: 60000, retryMaxMs: 60000 });
	await session.startAttempt();
	const pending = session.enqueueClassification({ pieceId: 'sphere-1', codigo: 'ESF-01', id_contenedor: 1 });
	pending.catch(() => {});
	assert.equal(session.pendingCount, 1);
	await assert.rejects(session.cancelActive(), /pendientes/);
	assert.equal(session.attempt.id_intento, 51);
	assert.equal(cancelCalls, 0);
	session.dispose();
});

test('un intento cancelado permite comenzar otro sin transferir token ni eventos anteriores', async () => {
	const calls = [];
	let id = 70;
	const api = {
		createAttempt: async () => ({ id_intento: ++id, token: String(id).padEnd(64, 'b') }),
		cancelAttempt: async (attemptId, suppliedToken) => {
			calls.push({ type: 'cancel', attemptId, suppliedToken });
			return { id_intento: attemptId, estado: 'CANCELADO', tiempo_transcurrido_ms: 100 };
		},
		registerClassification: async (attemptId, suppliedToken, event) => {
			calls.push({ type: 'event', attemptId, suppliedToken, event });
			return confirmedEvent(attemptId, event);
		}
	};
	let key = 0;
	const session = new AttemptSession(api, {}, { uuid: () => `new-${++key}` });
	const first = await session.startAttempt();
	assert.equal(await session.cancelActive(), 'CANCELADO');
	const second = await session.startAttempt();
	const event = session.enqueueClassification({ pieceId: 'sphere-1', codigo: 'ESF-01', id_contenedor: 1 });
	await event;
	assert.notEqual(first.id_intento, second.id_intento);
	assert.deepEqual(calls.filter(call => call.type === 'event').map(call => call.attemptId), [second.id_intento]);
	assert.equal(session.attempt.token, undefined);
});

test('el token no se expone mediante getters ni almacenamiento del navegador', async () => {
	const source = await import('node:fs/promises');
	const sessionSource = await source.readFile(new URL('../src/monitoring/attemptSession.js', import.meta.url), 'utf8');
	const apiSource = await source.readFile(new URL('../src/monitoring/apiClient.js', import.meta.url), 'utf8');
	const api = {
		createAttempt: async () => ({ id_intento: 82, token }),
		registerClassification: async (id, _token, event) => confirmedEvent(id, event)
	};
	const session = new AttemptSession(api);
	await session.startAttempt();
	assert.equal(session.attempt.token, undefined);
	assert.doesNotMatch(sessionSource + apiSource, /localStorage|sessionStorage|console\.(log|info|debug)/);
});

test('los errores HTTP se diferencian de la red y se valida el estado final devuelto', async () => {
	const invalid = new VrApiClient({ fetchImpl: async () => response({ id_intento: 2, estado: 'EN_CURSO', tiempo_transcurrido_ms: 100 }) });
	await assert.rejects(invalid.finalizeAttempt(2, token), error => error instanceof ApiError && error.code === 'invalid_response');
	const unavailable = new VrApiClient({ fetchImpl: async () => response({ code: 'offline', detail: 'offline' }, 503) });
	await assert.rejects(unavailable.cancelAttempt(2, token), error => error.status === 503 && error.retryable);
});

