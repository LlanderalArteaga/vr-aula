import { API_BASE_URL, API_TIMEOUT_MS } from './config.js';
import { getContainerNameForId, getObjectNameForCode } from './classification.js';

export class ApiError extends Error {
	constructor(message, { status = 0, code = 'network_error', retryable = false } = {}) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.code = code;
		this.retryable = retryable;
	}
}

export class VrApiClient {
	constructor({ baseUrl = API_BASE_URL, fetchImpl = globalThis.fetch, timeoutMs = API_TIMEOUT_MS } = {}) {
		if (typeof fetchImpl !== 'function') throw new TypeError('Fetch no está disponible en este navegador.');
		this.baseUrl = baseUrl.replace(/\/$/, '');
		this.fetchImpl = fetchImpl;
		this.timeoutMs = timeoutMs;
	}

	async createAttempt() {
		const body = await this.#request('/intentos', { method: 'POST', expectedStatus: 201 });
		if (!body || !Number.isSafeInteger(Number(body.id_intento)) || Number(body.id_intento) < 1
			|| typeof body.token !== 'string' || !/^[0-9a-f]{64}$/i.test(body.token)) {
			throw new ApiError('La API devolvió una respuesta de inicio no válida.', { code: 'invalid_response' });
		}
		return { id_intento: Number(body.id_intento), token: body.token };
	}

	async registerClassification(attemptId, token, event) {
		const body = await this.#request(`/intentos/${encodeURIComponent(attemptId)}/eventos`, {
			method: 'POST', expectedStatus: 201, token, body: {
				codigo: event.codigo,
				id_contenedor: event.id_contenedor,
				clave_evento: event.clave_evento
			}
		});
		const correct = body?.es_correcto === true || body?.es_correcto === 1 || body?.es_correcto === '1';
		const incorrect = body?.es_correcto === false || body?.es_correcto === 0 || body?.es_correcto === '0';
		const expectedContainerName = getContainerNameForId(event.id_contenedor);
		const expectedObjectName = getObjectNameForCode(event.codigo);
		const hasContainerId = body?.id_contenedor !== undefined && body?.id_contenedor !== null;
		const containerMatches = hasContainerId
			? Number(body.id_contenedor) === Number(event.id_contenedor)
				&& body.contenedor === expectedContainerName
			: body?.contenedor === expectedContainerName;
		if (!body || !Number.isSafeInteger(Number(body.id_evento)) || Number(body.id_evento) < 1
			|| Number(body.id_intento) !== Number(attemptId)
			|| body.codigo !== event.codigo || !expectedContainerName || !containerMatches
			|| body.tipo_objeto !== expectedObjectName
			|| body.clave_evento !== event.clave_evento || (!correct && !incorrect)
			|| !Number.isFinite(Number(body.tiempo_transcurrido_ms))
			|| typeof body.fecha_hora !== 'string' || !Number.isFinite(Date.parse(body.fecha_hora))) {
			throw new ApiError('La API devolvió un evento confirmado con formato no válido.', { code: 'invalid_response' });
		}
		// vw_historico_eventos returns the container label, not id_contenedor.
		// Once that label matches the requested ID's SQL contract, expose the
		// validated request ID to the rest of the aula as a normalized field.
		return { ...body, id_contenedor: Number(event.id_contenedor), es_correcto: correct };
	}

	async getAttemptDashboard(attemptId) {
		const body = await this.#request(`/intentos/${encodeURIComponent(attemptId)}/dashboard`, { method: 'GET', expectedStatus: 200 });
		const summary = body?.resumen;
		if (!summary || Number(summary.id_intento) !== Number(attemptId)
			|| !['EN_CURSO', 'FINALIZADO', 'CANCELADO'].includes(summary.estado)
			|| !Number.isFinite(Number(summary.tiempo_transcurrido_ms))) {
			throw new ApiError('La API devolvió un resumen de tiempo no válido.', { code: 'invalid_response' });
		}
		return summary;
	}

	async finalizeAttempt(attemptId, token) {
		return this.#attemptStateRequest(attemptId, token, 'finalizar', 'FINALIZADO');
	}

	async cancelAttempt(attemptId, token) {
		return this.#attemptStateRequest(attemptId, token, 'cancelar', 'CANCELADO');
	}

	async #attemptStateRequest(attemptId, token, action, expectedState) {
		const body = await this.#request(`/intentos/${encodeURIComponent(attemptId)}/${action}`, { method: 'PUT', expectedStatus: 200, token });
		if (!body || Number(body.id_intento) !== Number(attemptId) || body.estado !== expectedState
			|| !Number.isFinite(Number(body.tiempo_transcurrido_ms))) {
			throw new ApiError(`La API no confirmó el estado ${expectedState}.`, { code: 'invalid_response' });
		}
		return body;
	}

	async #request(path, { method, expectedStatus, token, body } = {}) {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
		const headers = { Accept: 'application/json' };
		if (body !== undefined) headers['Content-Type'] = 'application/json';
		if (token) headers.Authorization = `Bearer ${token}`;
		try {
			let response;
			try {
				response = await this.fetchImpl(`${this.baseUrl}${path}`, {
					method,
				headers,
					body: body === undefined ? undefined : JSON.stringify(body),
					cache: 'no-store',
					credentials: 'omit',
					signal: controller.signal
				});
			} catch (error) {
				const timedOut = error?.name === 'AbortError';
				throw new ApiError(timedOut ? 'La solicitud agotó el tiempo de espera.' : 'No se pudo conectar con la API.', {
					code: timedOut ? 'timeout' : 'network_error', retryable: true
				});
			}
			let payload = null;
			try { payload = await response.json(); } catch { /* Las respuestas JSON válidas se comprueban por endpoint. */ }
			if (!response.ok) {
				const detail = typeof payload?.detail === 'string' ? payload.detail : 'La API rechazó la solicitud.';
				const retryable = response.status === 408 || response.status === 425
					|| response.status === 429 || response.status >= 500;
				throw new ApiError(detail, {
					status: response.status,
					code: typeof payload?.code === 'string' ? payload.code : `http_${response.status}`,
					retryable
				});
			}
			if (response.status !== expectedStatus) {
				throw new ApiError(`La API respondió HTTP ${response.status}; se esperaba ${expectedStatus}.`, {
					status: response.status, code: 'unexpected_status'
				});
			}
			return payload;
		} finally {
			clearTimeout(timeout);
		}
	}
}

