import { createLabState, resetScore, setMessage } from './state/labState.js';
import { createLabScene } from './scene/labScene.js';
import { HandTracking } from './xr/handTracking.js';
import { createSessionControls } from './xr/session.js';
import { InteractionController } from './interaction/interactionController.js';
import { createVrPanel } from './ui/vrPanel.js';
import { FeedbackAudio } from './audio/feedback.js';
import { createCelebration } from './effects/celebration.js';
import { VrApiClient } from './monitoring/apiClient.js';
import { AttemptSession } from './monitoring/attemptSession.js';

const state = createLabState();
const elements = {
	preview: document.querySelector('#preview-stage'),
	entrySlot: document.querySelector('#webxr-entry-slot'),
	compatibilityStatus: document.querySelector('#compatibility-status'),
	browserMessage: document.querySelector('#browser-message'),
	loading: document.querySelector('#loading-state'),
	resetButton: document.querySelector('#reset-lab-button')
};

let app;
let handTracking;
let panel;
let interaction;
let audio;
let celebration;
let sessionControls;
let monitoringSession;
let resetInProgress = false;
let landingResetHandler;
let previousHandCount = -1;
let lastHudUpdateAt = 0;
let lastHudRevision = -1;
let handCheckTimer = null;
let handTrackingFailureShown = false;
let previousFrameTime = null;
let physicsFailureShown = false;

window.addEventListener('error', event => {
	if (event.target instanceof HTMLScriptElement && event.target.type === 'module') {
		showLoadError('No se pudo cargar un módulo JavaScript. Comprueba el CDN y la pestaña Network.');
	}
}, true);
window.addEventListener('unhandledrejection', event => {
	if (event.reason) showLoadError(`No se pudo inicializar el laboratorio: ${event.reason.message ?? event.reason}`);
});

try {
	app = await createLabScene(elements.preview);
	celebration = createCelebration(app.scene);
	state.pieces = app.pieces;
	state.bins = app.bins;
	state.tables = app.stations;
	audio = new FeedbackAudio();
	
	panel = createVrPanel(app.scene, {
		getState: () => state,
		reset: () => resetChallenge(performance.now()),
		begin: () => beginChallenge(performance.now()),
		exit: () => state.xr.session?.end().catch(error => setMessage(state, `No se pudo finalizar la sesión VR: ${error.message}`, 'error'))
	});
	monitoringSession = new AttemptSession(new VrApiClient(), {
		onStatus: (status, detail) => {
			state.remote.status = status;
			state.remote.attemptId = detail.attempt?.id_intento ?? state.remote.attemptId;
			state.remote.pendingCount = detail.pendingCount;
			if (status === 'active' || status === 'finalized' || status === 'cancelled') state.remote.connectionError = false;
			state.ui.revision += 1;
		},
		onError: (error, operation, detail) => {
			state.remote.status = 'error';
			state.remote.connectionError = true;
			state.remote.pendingCount = detail.pendingCount;
			state.remote.attemptId = detail.attempt?.id_intento ?? state.remote.attemptId;
			state.ui.revision += 1;
			const message = operation === 'start'
				? 'No se confirmó el inicio. El ejercicio no comenzó; revisa la conexión antes de intentar crear otro intento.'
				: operation === 'event'
					? 'Hay una clasificación sin confirmar. Se conserva en la cola y se reintentará con la misma clave.'
					: operation === 'cancel'
						? 'No se confirmó la cancelación. El escenario sigue intacto; puedes volver a intentarlo.'
						: operation === 'finalize'
							? 'Falta la confirmación de finalización del servidor; se volverá a intentar.'
							: operation === 'read-time'
								? 'No se pudo resincronizar el tiempo con la API al reanudar; el intento continúa con el reloj local.'
							: 'La API no pudo confirmar el estado remoto.';
			setMessage(state, message, 'error');
		},
		onAttemptCreated: ({ id_intento }) => {
			state.remote.attemptId = id_intento;
			state.remote.pendingCount = 0;
			state.remote.connectionError = false;
			resetScore(state);
			state.timer.elapsedMs = 0;
			state.timer.running = false;
			state.timer.lastTick = performance.now();
			setMessage(state, `Intento ${id_intento} creado por el servidor. El ejercicio ya puede comenzar.`, 'success');
		},
		onTimerSync: summary => interaction.synchronizeTimer(summary.tiempo_transcurrido_ms, performance.now()),
		onEventConfirmed: (event, detail) => {
			state.remote.pendingCount = monitoringSession.pendingCount;
			state.remote.connectionError = false;
			interaction.confirmClassification(detail.pieceId, event, performance.now());
		},
		onAttemptFinalized: summary => {
			state.remote.status = 'finalized';
			state.remote.pendingCount = 0;
			state.remote.connectionError = false;
			interaction.confirmAttemptFinalized(summary, performance.now());
		},
		onAttemptCancelled: summary => {
			state.remote.status = 'cancelled';
			state.remote.pendingCount = 0;
			state.remote.connectionError = false;
			state.remote.attemptId = summary.id_intento;
			state.ui.revision += 1;
		}
	});
	interaction = new InteractionController(state, panel, audio, app.physicsWorld, app.resetLayout, classification => {
		const pending = monitoringSession.enqueueClassification(classification);
		state.remote.pendingCount = monitoringSession.pendingCount;
		state.remote.status = 'pending';
		state.ui.revision += 1;
		return pending;
	});
	landingResetHandler = () => resetChallenge(performance.now());
	elements.resetButton?.addEventListener('click', landingResetHandler);
	handTracking = new HandTracking(app.scene, state, side => interaction.onTrackingLost(side));

	sessionControls = createSessionControls(app.renderer, state, elements, {
		onStart: session => {
			const xrCamera = app.renderer.xr.getCamera();
			xrCamera.updateMatrixWorld(true);
			console.info('[vr-aula] Posición del visor XR en local-floor (m; altura provista por WebXR):', xrCamera.position.toArray());
			audio.resume();
			interaction.startSession(performance.now());
			setMessage(state, 'Sesión inmersiva activa. Muestra tus manos para comenzar.', 'info');
			clearTimeout(handCheckTimer);
			handCheckTimer = setTimeout(() => {
				if (state.xr.session && state.hands.count === 0) {
					setMessage(state, 'Aún no se detectan manos. Activa el seguimiento en Quest y mantén las manos a la vista.', 'error');
				}
			}, 7000);
		},
		onEnd: () => {
			clearTimeout(handCheckTimer);
			interaction.endSession(performance.now());
		}
	});

	elements.loading.classList.add('is-hidden');
	app.renderer.setAnimationLoop(renderFrame);
	window.addEventListener('beforeunload', disposeApp, { once: true });
} catch (error) {
	console.error('Virtual Assembly Lab initialization failed:', error);
	disposeApp();
	showLoadError(`No se pudo iniciar el laboratorio 3D: ${error.message}`);
}

function renderFrame(_time, xrFrame) {
	const now = performance.now();
	const physicsDelta = previousFrameTime === null ? 0 : Math.max(0, (now - previousFrameTime) / 1000);
	previousFrameTime = now;
	const session = app.renderer.xr.getSession();
	if (session && xrFrame) {
		let hands = [];
		try {
			hands = handTracking.update(xrFrame, app.renderer);
			handTrackingFailureShown = false;
		} catch (error) {
			console.error('WebXR hand tracking failed:', error);
			state.hands.left = false;
			state.hands.right = false;
			state.hands.count = 0;
			interaction.onTrackingLost('left');
			interaction.onTrackingLost('right');
			if (!handTrackingFailureShown) {
				setMessage(state, 'No están disponibles los datos de las manos. Comprueba el seguimiento de Quest y vuelve a cargar la página.', 'error', now);
				handTrackingFailureShown = true;
			}
		}
		if (state.hands.count !== previousHandCount) {
			previousHandCount = state.hands.count;
			if (state.phase !== 'complete' && state.ui.kind !== 'error') {
			setMessage(state, state.hands.count ? `${state.hands.count} ${state.hands.count === 1 ? 'mano detectada' : 'manos detectadas'}. Haz pinza sobre una pieza para seleccionarla.` : 'Muestra la mano izquierda o derecha para comenzar.', 'info', now);
			}
		}
		interaction.update(hands, now);
		interaction.advanceTimer(now);
	} else {
		handTracking.update(null, app.renderer);
	}
	if (!physicsFailureShown) {
		try {
			app.stepPhysics(physicsDelta);
			interaction.checkWrongBinSettling(now);
		} catch (error) {
			console.error('Rigid-body physics step failed:', error);
			setMessage(state, `Falló el paso de física: ${error.message}. Revisa la consola del navegador.`, 'error', now);
			physicsFailureShown = true;
		}
	}

	panel.group.visible = Boolean(session);
	celebration?.update(state.phase, now);
	if (now - lastHudUpdateAt >= 200 || state.ui.revision !== lastHudRevision) {
		panel.update(state, now);
		lastHudUpdateAt = now;
		lastHudRevision = state.ui.revision;
	}
	app.renderer.render(app.scene, app.camera);
}

function showLoadError(message) {
	elements.loading.classList.add('is-hidden');
	elements.browserMessage.textContent = message;
	elements.browserMessage.classList.remove('d-none');
	elements.compatibilityStatus.textContent = 'El laboratorio no terminó de cargar. Revisa Console y Network del navegador.';
}

async function beginChallenge(now) {
	if (!state.xr.session || state.phase === 'active' || state.phase === 'complete' || state.phase === 'finalizing' || state.phase === 'resetting') return;
	if (monitoringSession.hasActiveAttempt) {
		try {
			await monitoringSession.refreshServerTime();
		} catch {
			// Se reanuda con el reloj local; el panel indica que no se pudo sincronizar.
		}
		interaction.startChallenge(performance.now());
		return;
	}
	try {
		await monitoringSession.startAttempt();
		if (state.xr.session) interaction.startChallenge(performance.now());
		else {
			state.phase = 'paused';
			state.timer.running = false;
			setMessage(state, 'El intento quedó activo en el servidor. Vuelve a entrar a VR y pulsa REANUDAR.', 'info');
		}
	} catch {
		// AttemptSession actualiza el indicador y el mensaje sin simular un inicio local.
	}
}

async function resetChallenge(now) {
	if (resetInProgress) return;
	if (monitoringSession?.isStarting) {
		setMessage(state, 'El servidor está respondiendo al inicio. Espera antes de reiniciar.', 'info', now);
		return;
	}
	if (monitoringSession?.isFinalizing) {
		monitoringSession.retryPending();
		setMessage(state, 'Esperando la confirmación de finalización del servidor; todavía no se redistribuyeron las piezas.', 'info', now);
		return;
	}
	if (monitoringSession?.pendingCount) {
		monitoringSession.retryPending();
		setMessage(state, `Hay ${monitoringSession.pendingCount} evento(s) pendiente(s). Se reintentan antes del reinicio; el escenario aún no se ha restablecido.`, 'info', now);
		return;
	}
	resetInProgress = true;
	const previousPhase = state.phase;
	if (monitoringSession?.hasActiveAttempt) {
		state.phase = 'resetting';
		state.remote.resetting = true;
		state.ui.revision += 1;
		try {
			const result = await monitoringSession.cancelActive();
			if (result === 'FINALIZANDO') throw new Error('La finalización aún no se confirma.');
		} catch (error) {
			state.phase = previousPhase;
			state.remote.resetting = false;
			setMessage(state, `${error.message} El escenario no se reinició.`, 'error');
			resetInProgress = false;
			return;
		}
	}
	state.remote.resetting = false;
	interaction.reset(performance.now());
	resetInProgress = false;
}

function disposeApp() {
	clearTimeout(handCheckTimer);
	monitoringSession?.dispose();
	app?.renderer.setAnimationLoop(null);
	if (app?.renderer.xr.getSession()) app.renderer.xr.getSession().end().catch(() => {});
	sessionControls?.dispose();
	handTracking?.dispose();
	interaction?.dispose();
	panel?.dispose();
	celebration?.dispose();
	elements.resetButton?.removeEventListener('click', landingResetHandler);
	audio?.dispose();
	app?.disposeLayout();
	if (app?.scene) disposeSceneResources(app.scene);
	app?.renderer.dispose();
}

function disposeSceneResources(scene) {
	const geometries = new Set();
	const materials = new Set();
	const textures = new Set();
	scene.traverse(object => {
		if (object.geometry) geometries.add(object.geometry);
		const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
		for (const material of objectMaterials) {
			if (!material) continue;
			materials.add(material);
			for (const value of Object.values(material)) {
				if (value?.isTexture) textures.add(value);
			}
		}
	});
	for (const texture of textures) texture.dispose();
	for (const material of materials) material.dispose();
	for (const geometry of geometries) geometry.dispose();
}
