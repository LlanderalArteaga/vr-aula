import { ApiError } from './apiClient.js';

export class AttemptSession {
	#api;
	#handlers;
	#uuid;
	#retryBaseMs;
	#retryMaxMs;
	#current = null;
	#queue = [];
	#keys = new Set();
	#correctCodes = new Set();
	#startPromise = null;
	#pumpPromise = null;
	#retryTimer = null;
	#retryCount = 0;
	#blocked = false;
	#finalizePromise = null;
	#finalizeBlocked = false;

	constructor(api, handlers = {}, { uuid = () => crypto.randomUUID(), retryBaseMs = 500, retryMaxMs = 30000 } = {}) {
		this.#api = api;
		this.#handlers = handlers;
		this.#uuid = uuid;
		this.#retryBaseMs = retryBaseMs;
		this.#retryMaxMs = retryMaxMs;
	}

	get attempt() {
		return this.#current ? { id_intento: this.#current.id, estado: this.#current.status } : null;
	}
	get pendingCount() { return this.#queue.length; }
	get isStarting() { return this.#startPromise !== null; }
	get isFinalizing() { return this.#current?.status === 'FINALIZANDO'; }
	get hasActiveAttempt() { return this.#current?.status === 'EN_CURSO' || this.#current?.status === 'FINALIZANDO'; }

	async refreshServerTime() {
		if (this.#current?.status !== 'EN_CURSO') return null;
		try {
			const summary = await this.#api.getAttemptDashboard(this.#current.id);
			this.#handlers.onTimerSync?.(summary);
			return summary;
		} catch (error) {
			this.#notifyError(error, 'read-time');
			throw error;
		}
	}

	dispose() {
		if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
		this.#retryTimer = null;
	}

	startAttempt() {
		if (this.#startPromise) return this.#startPromise;
		if (this.hasActiveAttempt) return Promise.reject(new ApiError('Ya existe un intento activo.', { code: 'attempt_already_active' }));
		this.#notifyStatus('connecting');
		this.#startPromise = this.#api.createAttempt().then(created => {
			this.#current = { id: created.id_intento, token: created.token, status: 'EN_CURSO' };
			this.#correctCodes.clear();
			this.#keys.clear();
			this.#retryCount = 0;
			this.#handlers.onAttemptCreated?.({ id_intento: created.id_intento });
			this.#notifyStatus('active');
			return { id_intento: created.id_intento };
		}).catch(error => {
			this.#notifyError(error, 'start');
			throw error;
		}).finally(() => { this.#startPromise = null; });
		return this.#startPromise;
	}

	enqueueClassification({ pieceId, codigo, id_contenedor }) {
		if (this.#current?.status !== 'EN_CURSO') throw new ApiError('No hay un intento activo para registrar la clasificación.', { code: 'attempt_not_active' });
		const clave_evento = this.#uuid();
		if (this.#keys.has(clave_evento)) throw new ApiError('La clave UUID del evento ya está en uso.', { code: 'duplicate_event_key' });
		const item = {
			attemptId: this.#current.id,
			token: this.#current.token,
			pieceId,
			codigo,
			id_contenedor,
			clave_evento,
			waiter: null
		};
		this.#keys.add(clave_evento);
		this.#queue.push(item);
		const promise = this.#waitFor(item);
		this.#notifyStatus('pending');
		this.#pump();
		return promise;
	}

	retryPending() {
		if (this.#finalizePromise) return;
		this.#blocked = false;
		this.#finalizeBlocked = false;
		this.#retryCount = 0;
		if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
		this.#retryTimer = null;
		this.#pump();
		if (this.#queue.length === 0) {
			if (this.#current?.status === 'FINALIZANDO') this.#current.status = 'EN_CURSO';
			this.#maybeFinalize();
		}
	}

	async cancelActive() {
		if (this.#startPromise) await this.#startPromise;
		if (!this.#current || this.#current.status === 'CANCELADO' || this.#current.status === 'FINALIZADO') return this.#current?.status ?? null;
		if (this.#current.status === 'FINALIZANDO') {
			if (this.#finalizePromise) await this.#finalizePromise;
			if (this.#current.status === 'FINALIZADO') return 'FINALIZADO';
			throw new ApiError('El intento está esperando la confirmación de finalización.', { code: 'finalization_pending' });
		}
		if (this.#queue.length) throw new ApiError('Hay clasificaciones pendientes. Espera su confirmación antes de reiniciar.', { code: 'events_pending' });
		this.#notifyStatus('connecting');
		try {
			const summary = await this.#api.cancelAttempt(this.#current.id, this.#current.token);
			this.#current.status = 'CANCELADO';
			this.#current.token = null;
			this.#handlers.onAttemptCancelled?.(summary);
			this.#notifyStatus('cancelled');
			return 'CANCELADO';
		} catch (error) {
			this.#notifyError(error, 'cancel');
			throw error;
		}
	}

	#waitFor(item) {
		if (item.waiter) return item.waiter.promise;
		let resolve;
		let reject;
		const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
		item.waiter = { promise, resolve, reject };
		return promise;
	}

	#pump() {
		if (this.#pumpPromise || this.#retryTimer !== null || this.#blocked || this.#queue.length === 0) return;
		this.#pumpPromise = this.#runQueue().finally(() => {
			this.#pumpPromise = null;
			if (!this.#queue.length) this.#maybeFinalize();
			else if (this.#retryTimer === null && !this.#blocked) this.#pump();
		});
	}

	async #runQueue() {
		while (this.#queue.length && !this.#blocked) {
			const item = this.#queue[0];
			if (this.#current?.id !== item.attemptId) {
				this.#blocked = true;
				this.#rejectWaiter(item, new ApiError('Evento retenido para otro intento; no se mezclará con la sesión actual.', { code: 'attempt_mismatch' }));
				this.#notifyStatus('error');
				return;
			}
			try {
				const confirmed = await this.#api.registerClassification(item.attemptId, item.token, item);
				this.#queue.shift();
				this.#retryCount = 0;
				if (confirmed.es_correcto) this.#correctCodes.add(item.codigo);
				try { this.#handlers.onEventConfirmed?.(confirmed, { pieceId: item.pieceId, attemptId: item.attemptId }); }
				catch (error) { this.#notifyError(error, 'local-confirmation'); }
				item.waiter?.resolve(confirmed);
				item.waiter = null;
				this.#notifyStatus(this.#queue.length ? 'pending' : 'active');
			} catch (error) {
				this.#notifyError(error, 'event');
				if (error?.retryable) {
					this.#scheduleRetry();
				} else {
					this.#blocked = true;
					this.#rejectWaiter(item, error);
					this.#notifyStatus('error');
				}
				return;
			}
		}
	}

	#scheduleRetry() {
		const delay = Math.min(this.#retryMaxMs, this.#retryBaseMs * (2 ** this.#retryCount));
		this.#retryCount += 1;
		this.#notifyStatus('pending');
		this.#retryTimer = setTimeout(() => {
			this.#retryTimer = null;
			this.#pump();
		}, delay);
	}

	#maybeFinalize() {
		if (this.#current?.status !== 'EN_CURSO' || this.#queue.length || this.#correctCodes.size < 20 || this.#finalizePromise || this.#finalizeBlocked) return;
		this.#current.status = 'FINALIZANDO';
		this.#notifyStatus('finalizing');
		this.#finalizePromise = this.#finalizeOnce().finally(() => { this.#finalizePromise = null; });
	}

	async #finalizeOnce() {
		try {
			const summary = await this.#api.finalizeAttempt(this.#current.id, this.#current.token);
			this.#current.status = 'FINALIZADO';
			this.#current.token = null;
			this.#handlers.onAttemptFinalized?.(summary);
			this.#notifyStatus('finalized');
		} catch (error) {
			this.#notifyError(error, 'finalize');
			if (error?.retryable) {
				const delay = Math.min(this.#retryMaxMs, this.#retryBaseMs * (2 ** this.#retryCount));
				this.#retryCount += 1;
				this.#retryTimer = setTimeout(() => {
					this.#retryTimer = null;
					this.#current.status = 'EN_CURSO';
					this.#maybeFinalize();
				}, delay);
			} else {
				this.#current.status = 'FINALIZANDO';
				this.#finalizeBlocked = true;
				this.#notifyStatus('error');
			}
		}
	}

	#rejectWaiter(item, error) {
		if (!item.waiter) return;
		const waiter = item.waiter;
		item.waiter = null;
		waiter.reject(error);
	}

	#notifyStatus(status) {
		this.#handlers.onStatus?.(status, { attempt: this.attempt, pendingCount: this.pendingCount });
	}

	#notifyError(error, operation) {
		this.#handlers.onError?.(error, operation, { attempt: this.attempt, pendingCount: this.pendingCount });
	}
}

