import * as THREE from 'three';
import { CANNON } from '../physics/physicsWorld.js';
import { formatTime, getCategoryProgress, getElapsedMs, getProgress, LAB_CONFIG, resetScore, setMessage } from '../state/labState.js';
import { getClassificationForPiece, getContainerIdForBin } from '../monitoring/classification.js';

const THROW_SPEED_LIMIT = 4.2;
const HOLD_TARGET_FILTER_RATE = 13;
const HOLD_SPRING_STIFFNESS = 72;
const HOLD_MAX_FORCE = 9;
const HOLD_ROTATION_GAIN = 7;
const HOLD_MAX_ANGULAR_SPEED = 2.1;
const REST_LINEAR_SPEED = 0.17;
const REST_ANGULAR_SPEED = 0.32;
const REST_CONFIRM_MS = 700;
const PYRAMID_REST_PROFILE = Object.freeze({ linearSpeed: 0.22, angularSpeed: 0.58, confirmMs: 520 });
const THROW_ANGULAR_SPEED_LIMIT = 7;

function limitBodyVector(vector, maximumLength) {
	const length = vector.length();
	if (length > maximumLength) {
		const scale = maximumLength / length;
		vector.set(vector.x * scale, vector.y * scale, vector.z * scale);
	}
}

export class InteractionController {
	constructor(state, panel, audio, physicsWorld, resetLayout, onClassificationSettled = () => {}) {
		this.state = state;
		this.panel = panel;
		this.audio = audio;
		this.physicsWorld = physicsWorld;
		this.resetLayout = resetLayout;
		this.onClassificationSettled = onClassificationSettled;
		this.raycaster = new THREE.Raycaster();
		this.raycaster.near = 0;
		this.raycaster.far = LAB_CONFIG.maxRayDistance;
		this.grabOffset = new THREE.Vector3();
		this.grabPoint = new THREE.Vector3();
		this.nextPosition = new THREE.Vector3();
		this.grabRotationOffset = new THREE.Quaternion();
		this.nextQuaternion = new THREE.Quaternion();
		this.holdTargetPosition = new THREE.Vector3();
		this.holdTargetQuaternion = new THREE.Quaternion();
		this.rotationErrorQuaternion = new THREE.Quaternion();
		this.holdTargetReady = false;
		this.lastDragTime = 0;
		this.hoveredPieceId = null;
		this.preStepHandler = () => this.#applyHoldMotor();
		this.physicsWorld.addEventListener('preStep', this.preStepHandler);
	}

	update(handSnapshots, now) {
	let hoveredControl = null;
	let hoveredPiece = null;
	let actionHandled = false;

		for (const hand of handSnapshots) {
			if (!hand.tracked) continue;
			if (this.state.selectedBy === hand.side) {
				if (hand.rayValid && hand.pinching) this.#moveSelected(hand, now);
				if (hand.pinchEnded) this.#releaseSelected(now);
				continue;
			}
			if (!hand.rayValid) continue;
			this.raycaster.ray.copy(hand.ray);
			const controlHit = this.raycaster.intersectObjects(this.panel.controls, false)[0];
			if (controlHit) {
				const control = controlHit.object;
				hoveredControl ??= control.userData.controlId;
				if (hand.pinchStarted && !actionHandled) {
					control.userData.action?.();
					actionHandled = true;
				}
				continue;
			}
			if (this.state.phase !== 'active') continue;

			const pieceHit = this.#findPieceHit();
			if (!pieceHit) continue;
			hoveredPiece ??= pieceHit.piece.id;
			if (hand.pinchStarted && this.state.selectedPieceId === null && !pieceHit.piece.classified) {
				this.#beginGrab(pieceHit.piece, hand, pieceHit.hit, now);
			}
			if (this.state.selectedBy === hand.side && hand.pinching) this.#moveSelected(hand, now);
			if (this.state.selectedBy === hand.side && hand.pinchEnded) this.#releaseSelected(now);
		}
		this.#setHoverState(hoveredControl, hoveredPiece);
	}

	startSession(now) {
		this.state.phase = this.state.phase === 'complete' ? 'complete'
			: this.state.phase === 'finalizing' ? 'finalizing'
				: this.state.timer.elapsedMs > 0 ? 'paused' : 'ready';
		if (this.state.phase !== 'complete' && this.state.phase !== 'finalizing') {
			this.state.timer.running = false;
			this.state.timer.lastTick = now;
			setMessage(this.state, this.state.hands.count ? 'Haz pinza para tomar una figura; al soltarla, la gravedad y las colisiones actúan.' : 'Muestra tus manos para comenzar.', 'info', now);
		}
	}

	startChallenge(now = performance.now()) {
		if (!this.state.xr.session || this.state.phase === 'complete' || this.state.phase === 'active'
			|| this.state.phase === 'finalizing' || this.state.phase === 'resetting') return;
		this.state.phase = 'active';
		this.state.timer.lastTick = now;
		this.state.timer.running = true;
		setMessage(this.state, 'Partida iniciada. Clasifica las veinte figuras.', 'info', now);
	}

	endSession(now) {
		this.#pauseTimer(now);
		this.#releaseForTrackingLoss();
		if (this.state.phase !== 'complete' && this.state.phase !== 'finalizing') {
			this.state.phase = this.state.timer.elapsedMs > 0 ? 'paused' : 'ready';
			setMessage(this.state, 'Sesión pausada. Vuelve a entrar a VR para continuar.', 'info', now);
		}
		this.#setHoverState(null, null);
	}

	onTrackingLost(side) {
		if (this.state.selectedBy !== side) return;
		this.#releaseForTrackingLoss();
		setMessage(this.state, 'Se perdió el seguimiento. La figura se soltó y continúa bajo gravedad; puedes volver a tomarla.', 'error');
	}

	reset(now = performance.now()) {
		this.#releaseForTrackingLoss();
		this.resetLayout();
		this.state.phase = 'ready';
		this.state.timer.elapsedMs = 0;
		this.state.timer.running = false;
		this.state.timer.lastTick = now;
		resetScore(this.state);
		this.state.ui.errorTargetId = null;
		this.state.ui.errorPieceId = null;
		this.state.ui.errorUntil = 0;
		setMessage(this.state, this.state.xr.session ? 'Escenario reiniciado. Las veinte piezas se redistribuyeron.' : 'Escenario reiniciado. Entra a VR para comenzar.', 'info', now);
		this.#setHoverState(null, null);
	}

	advanceTimer(now) {
		if (!this.state.timer.running) return;
		const delta = Math.max(0, now - this.state.timer.lastTick);
		this.state.timer.elapsedMs += delta;
		this.state.timer.lastTick = now;
	}

	#findPieceHit() {
		let closest = null;
		for (const piece of this.state.pieces) {
			if (piece.classified || piece.classificationPending) continue;
			let hit = this.raycaster.intersectObject(piece.mesh, false)[0];
			if (piece.recoveryMarker.visible) {
				piece.recoveryMarker.updateWorldMatrix(true, true);
				const markerHit = this.raycaster.intersectObjects(piece.recoveryMarker.children, false)[0];
				if (markerHit && (!hit || markerHit.distance < hit.distance)) {
					const projectedDistance = new THREE.Vector3(piece.body.position.x, piece.body.position.y, piece.body.position.z)
						.sub(this.raycaster.ray.origin).dot(this.raycaster.ray.direction);
					hit = { distance: THREE.MathUtils.clamp(projectedDistance, 0, this.raycaster.far), point: this.raycaster.ray.at(projectedDistance, new THREE.Vector3()) };
				}
			}
			if (hit && (!closest || hit.distance < closest.hit.distance)) closest = { piece, hit };
		}
		return closest;
	}

	#beginGrab(piece, hand, hit, now) {
		if (piece.classified || piece.classificationPending || this.state.selectedPieceId !== null) return;
		this.state.selectedPieceId = piece.id;
		this.state.selectedBy = hand.side;
		piece.status = 'held';
		piece.restingSince = null;
		piece.wrongFeedbackShown = false;
		piece.classificationSyncError = false;
		// El cuerpo permanece dinámico: conserva gravedad y respuesta a colisiones durante el agarre.
		piece.body.velocity.set(0, 0, 0);
		piece.body.angularVelocity.set(0, 0, 0);
		piece.body.wakeUp();
		hand.ray.at(THREE.MathUtils.clamp(hit.distance, LAB_CONFIG.grabDistanceMin, LAB_CONFIG.grabDistanceMax), this.grabPoint);
		this.state.dragDistance = this.grabPoint.distanceTo(hand.ray.origin);
		this.grabOffset.set(piece.body.position.x, piece.body.position.y, piece.body.position.z).sub(this.grabPoint);
		this.holdTargetPosition.set(piece.body.position.x, piece.body.position.y, piece.body.position.z);
		this.holdTargetQuaternion.set(piece.body.quaternion.x, piece.body.quaternion.y, piece.body.quaternion.z, piece.body.quaternion.w);
		this.holdTargetReady = true;
		if (hand.handOrientation) {
			this.grabRotationOffset.copy(hand.handOrientation).invert().multiply(this.holdTargetQuaternion);
		} else {
			this.grabRotationOffset.identity();
		}
		this.lastDragTime = now;
		piece.material.emissive.set('#718d62');
		setMessage(this.state, `${piece.name} sujeta. Muévela y suéltala para probar la gravedad y el rebote.`, 'info', now);
	}

	#moveSelected(hand, now) {
		const piece = this.state.pieces.find(item => item.id === this.state.selectedPieceId);
		if (!piece || piece.status !== 'held') return;
		hand.ray.at(this.state.dragDistance, this.nextPosition).add(this.grabOffset);
		this.nextPosition.x = THREE.MathUtils.clamp(this.nextPosition.x, -2.05, 2.05);
		this.nextPosition.y = THREE.MathUtils.clamp(this.nextPosition.y, 0.12, 2.25);
		this.nextPosition.z = THREE.MathUtils.clamp(this.nextPosition.z, -2.05, 2.05);
		this.#keepHeldPieceAboveTables(piece);
		const deltaSeconds = (now - this.lastDragTime) / 1000;
		const safeDeltaSeconds = THREE.MathUtils.clamp(deltaSeconds, 1 / 120, 0.05);
		const filterAlpha = 1 - Math.exp(-HOLD_TARGET_FILTER_RATE * safeDeltaSeconds);
		this.holdTargetPosition.lerp(this.nextPosition, filterAlpha);
		this.#moveHeldRotation(hand, safeDeltaSeconds);
		piece.body.wakeUp();
		piece.body.aabbNeedsUpdate = true;
		this.lastDragTime = now;
	}

	#applyHoldMotor() {
		if (!this.holdTargetReady || !this.state.selectedPieceId) return;
		const piece = this.state.pieces.find(item => item.id === this.state.selectedPieceId);
		if (!piece || piece.status !== 'held') return;
		const body = piece.body;
		const mass = Math.max(body.mass, 0.05);
		const damping = 2 * Math.sqrt(HOLD_SPRING_STIFFNESS * mass);
		const force = new CANNON.Vec3(
			HOLD_SPRING_STIFFNESS * (this.holdTargetPosition.x - body.position.x) - damping * body.velocity.x,
			HOLD_SPRING_STIFFNESS * (this.holdTargetPosition.y - body.position.y) - damping * body.velocity.y + mass * 9.82,
			HOLD_SPRING_STIFFNESS * (this.holdTargetPosition.z - body.position.z) - damping * body.velocity.z
		);
		limitBodyVector(force, HOLD_MAX_FORCE);
		// Sin punto de aplicación: la fuerza pasa por el centro y no añade torque accidental.
		body.applyForce(force);

		const currentRotation = new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
		this.rotationErrorQuaternion.copy(this.holdTargetQuaternion).multiply(currentRotation.invert()).normalize();
		if (this.rotationErrorQuaternion.w < 0) this.rotationErrorQuaternion.set(
			-this.rotationErrorQuaternion.x, -this.rotationErrorQuaternion.y,
			-this.rotationErrorQuaternion.z, -this.rotationErrorQuaternion.w
		);
		const vectorLength = Math.hypot(this.rotationErrorQuaternion.x, this.rotationErrorQuaternion.y, this.rotationErrorQuaternion.z);
		if (vectorLength > 0.0001) {
			const angle = 2 * Math.atan2(vectorLength, this.rotationErrorQuaternion.w);
			const desiredSpeed = Math.min(HOLD_MAX_ANGULAR_SPEED, angle * HOLD_ROTATION_GAIN);
			const blend = 0.14;
			body.angularVelocity.x += (this.rotationErrorQuaternion.x / vectorLength * desiredSpeed - body.angularVelocity.x) * blend;
			body.angularVelocity.y += (this.rotationErrorQuaternion.y / vectorLength * desiredSpeed - body.angularVelocity.y) * blend;
			body.angularVelocity.z += (this.rotationErrorQuaternion.z / vectorLength * desiredSpeed - body.angularVelocity.z) * blend;
		} else {
			body.angularVelocity.scale(0.86, body.angularVelocity);
		}
	}

	#releaseSelected(now) {
		const piece = this.state.pieces.find(item => item.id === this.state.selectedPieceId);
		this.state.selectedPieceId = null;
		this.state.selectedBy = null;
		this.holdTargetReady = false;
		if (!piece || piece.classified) return;
		this.#setBodyType(piece.body, CANNON.Body.DYNAMIC, piece.massKg);
		limitBodyVector(piece.body.velocity, THROW_SPEED_LIMIT);
		limitBodyVector(piece.body.angularVelocity, THROW_ANGULAR_SPEED_LIMIT);
		piece.body.aabbNeedsUpdate = true;
		piece.body.wakeUp();
		piece.status = 'released';
		piece.restingSince = null;
		piece.material.emissive.set('#000000');
		setMessage(this.state, 'Figura liberada: rebota y se estabiliza por colisiones físicas.', 'info', now);
	}

	#releaseForTrackingLoss() {
		const piece = this.state.pieces.find(item => item.id === this.state.selectedPieceId);
		if (piece && !piece.classified) {
			this.#setBodyType(piece.body, CANNON.Body.DYNAMIC, piece.massKg);
			limitBodyVector(piece.body.velocity, THROW_SPEED_LIMIT);
			limitBodyVector(piece.body.angularVelocity, THROW_ANGULAR_SPEED_LIMIT);
			piece.body.aabbNeedsUpdate = true;
			piece.body.wakeUp();
			piece.status = 'released';
			piece.restingSince = null;
			piece.material.emissive.set('#000000');
		}
		this.state.selectedPieceId = null;
		this.state.selectedBy = null;
		this.holdTargetReady = false;
	}

	checkWrongBinSettling(now) {
		if (this.state.phase !== 'active' || this.state.remote.resetting) return;
		for (const piece of this.state.pieces) {
			if (piece.classified || piece.classificationPending || piece.classificationSyncError
				|| piece.status === 'held' || piece.status === 'available') continue;
			const bin = this.#findContainingBin(piece);
			const pyramidProfile = piece.categoryId === 'pyramid' ? PYRAMID_REST_PROFILE : null;
			const linearLimit = pyramidProfile?.linearSpeed ?? REST_LINEAR_SPEED;
			const angularLimit = pyramidProfile?.angularSpeed ?? REST_ANGULAR_SPEED;
			const confirmMs = pyramidProfile?.confirmMs ?? REST_CONFIRM_MS;
			const isSettled = piece.body.velocity.length() <= linearLimit
				&& piece.body.angularVelocity.length() <= angularLimit;
			if (!isSettled) {
				piece.restingSince = null;
				if (piece.status !== 'error') piece.status = 'released';
				continue;
			}
			piece.restingSince ??= now;
			if (piece.status !== 'error') piece.status = 'stabilizing';
			if (now - piece.restingSince < confirmMs) continue;
			if (bin?.id === piece.assignedBinId) {
				this.#queueClassification(piece, bin, now);
				continue;
			}
			// El aviso de error se muestra una sola vez, pero la pieza se sigue
			// evaluando: puede terminar de asentarse dentro de su recipiente.
			if (piece.wrongFeedbackShown) {
				piece.status = bin ? 'error' : piece.body.position.y < 0.24 ? 'recoverable' : 'error';
				continue;
			}
			piece.status = bin ? 'error' : piece.body.position.y < 0.24 ? 'recoverable' : 'error';
			piece.wrongFeedbackShown = true;
			piece.material.emissive.set('#9b2929');
			this.audio.playError();
			const locationMessage = bin
				? `Esa figura no corresponde a ${bin.name}.`
				: 'La figura quedó fuera de su recipiente.';
			const targetBin = this.state.bins.find(item => item.id === piece.assignedBinId);
			if (bin) {
				this.#queueClassification(piece, bin, now);
			} else {
				setMessage(this.state, `${locationMessage} Tómala de nuevo y llévala al recipiente ${targetBin?.name ?? piece.name}.`, 'error', now);
			}
		}
	}

	#queueClassification(piece, bin, now) {
		if (piece.classified || piece.classificationPending) return;
		const identity = getClassificationForPiece(piece);
		piece.classificationPending = true;
		piece.pendingBinId = bin.id;
		piece.status = 'sync-pending';
		piece.restingSince = null;
		setMessage(this.state, `${piece.name} estable. Esperando confirmación del servidor…`, 'info', now);
		try {
			const result = this.onClassificationSettled({
				pieceId: piece.id,
				codigo: identity.code,
				id_contenedor: getContainerIdForBin(bin.id)
			});
			Promise.resolve(result).catch(error => {
				setMessage(this.state, `La clasificación sigue pendiente: ${error.message}`, 'error');
			});
		} catch (error) {
			piece.classificationPending = false;
			piece.pendingBinId = null;
			piece.classificationSyncError = true;
			piece.status = 'error';
			setMessage(this.state, `No se pudo poner la clasificación en cola: ${error.message}`, 'error', now);
		}
	}

	#findContainingBin(piece) {
		const { x, y, z } = piece.body.position;
		piece.body.updateAABB();
		const pieceBottom = piece.body.aabb.lowerBound.y;
		return this.state.bins.find(bin => {
			// El margen contempla el contacto lateral sin aceptar piezas fuera de la caja.
			const centerAllowance = bin.innerHalf + piece.boundingRadius * 0.65;
			const insideFootprint = Math.abs(x - bin.position.x) <= centerAllowance
				&& Math.abs(z - bin.position.z) <= centerAllowance;
			const aboveContainerFloor = pieceBottom >= bin.floorY - 0.025;
			const belowRim = pieceBottom < bin.floorY + bin.wallHeight - 0.015;
			const restingOnAcceptedPiece = this.state.pieces.some(support => {
				if (support.id === piece.id || !support.classified || support.assignedBinId !== bin.id) return false;
				support.body.updateAABB();
				const horizontalDistance = Math.hypot(x - support.body.position.x, z - support.body.position.z);
				const supportTop = support.body.aabb.upperBound.y;
				return horizontalDistance <= (piece.boundingRadius + support.boundingRadius) * 1.35
					&& Math.abs(pieceBottom - supportTop) <= 0.075;
			});
			// Acepta una pila anclada a una pieza ya depositada, aunque rebase la boca.
			const insideHeight = aboveContainerFloor && (belowRim || restingOnAcceptedPiece);
			return insideFootprint && insideHeight;
		});
	}

	confirmClassification(pieceId, event, now = performance.now()) {
		const piece = this.state.pieces.find(item => item.id === pieceId);
		if (!piece || !piece.classificationPending || piece.classified) return false;
		const attemptedBinId = piece.pendingBinId;
		piece.classificationPending = false;
		piece.pendingBinId = null;
		this.state.score.attempts += 1;
		this.#syncTimerFromServer(event.tiempo_transcurrido_ms, now);
		if (event.es_correcto) {
			this.#classifyPiece(piece, event, now);
		} else {
			this.state.score.errors += 1;
			piece.status = 'error';
			piece.wrongFeedbackShown = true;
			piece.material.emissive.set('#9b2929');
			const bin = this.state.bins.find(item => item.id === attemptedBinId);
			const targetBin = this.state.bins.find(item => item.id === piece.assignedBinId);
			setMessage(this.state, `Error confirmado por el servidor: esa figura no corresponde a ${bin?.name ?? 'ese recipiente'}. Tómala y vuelve a intentarlo en ${targetBin?.name ?? 'su recipiente'}.`, 'error', now);
		}
		return true;
	}

	confirmAttemptFinalized(summary, now = performance.now()) {
		this.synchronizeTimer(summary.tiempo_transcurrido_ms, now);
		this.state.timer.running = false;
		this.state.phase = 'complete';
		this.audio.playFinish();
		setMessage(this.state, `Servidor confirmó el resultado final en ${formatTime(this.state.timer.elapsedMs)}. Clasificaste las veinte figuras.`, 'success', now);
	}

	synchronizeTimer(serverElapsed, now = performance.now()) {
		this.#syncTimerFromServer(serverElapsed, now);
	}

	#syncTimerFromServer(serverElapsed, now) {
		const elapsed = Number(serverElapsed);
		if (!Number.isFinite(elapsed) || elapsed < 0) return;
		this.state.timer.elapsedMs = elapsed;
		this.state.timer.lastTick = now;
	}

	#classifyPiece(piece, event, now) {
		if (piece.classified || piece.counted) return;
		piece.classified = true;
		piece.counted = true;
		piece.status = 'classified';
		piece.wrongFeedbackShown = false;
		piece.recoveryMarker.visible = false;
		piece.material.emissive.set('#277a4e');
		piece.body.velocity.set(0, 0, 0);
		piece.body.angularVelocity.set(0, 0, 0);
		this.#setBodyType(piece.body, CANNON.Body.STATIC, 0);
		const progress = getProgress(this.state);
		this.audio.playSuccess();
		const elapsedMs = Number(event.tiempo_transcurrido_ms);
		if (getCategoryProgress(this.state, piece.categoryId) === 5 && this.state.score.binFinishMs[piece.categoryId] === null) {
			this.state.score.binFinishMs[piece.categoryId] = elapsedMs;
		}
		if (progress === this.state.pieces.length) {
			this.state.phase = 'finalizing';
			setMessage(this.state, 'Veinte aciertos confirmados. Esperando la confirmación de finalización del servidor…', 'info', now);
			return;
		}
		setMessage(this.state, `${piece.name} en su recipiente correcto. Progreso: ${progress}/20.`, 'success', now);
	}

	#keepHeldPieceAboveTables(piece) {
		for (const table of this.state.tables) {
			const horizontalReach = table.size / 2 + piece.boundingRadius;
			const overlapsTop = Math.abs(this.nextPosition.x - table.x) <= horizontalReach
				&& Math.abs(this.nextPosition.z - table.z) <= horizontalReach;
			if (!overlapsTop) continue;
			const minimumCenterY = table.topY + piece.halfHeight + 0.006;
			if (this.nextPosition.y < minimumCenterY) this.nextPosition.y = minimumCenterY;
		}
	}

	#moveHeldRotation(hand, deltaSeconds) {
		if (!hand.handOrientation) return;
		this.nextQuaternion.copy(hand.handOrientation).multiply(this.grabRotationOffset).normalize();
		const alpha = 1 - Math.exp(-HOLD_TARGET_FILTER_RATE * deltaSeconds);
		this.holdTargetQuaternion.slerp(this.nextQuaternion, alpha).normalize();
	}

	dispose() {
		this.physicsWorld.removeEventListener('preStep', this.preStepHandler);
		this.holdTargetReady = false;
	}

	#setBodyType(body, type, mass) {
		body.type = type;
		body.mass = mass;
		body.updateMassProperties();
		body.aabbNeedsUpdate = true;
		this.physicsWorld.broadphase.dirty = true;
	}

	#pauseTimer(now) {
		this.advanceTimer(now);
		this.state.timer.running = false;
	}

	#setHoverState(controlId, pieceId) {
		this.panel.setHovered(controlId);
		if (this.hoveredPieceId && this.hoveredPieceId !== this.state.selectedPieceId) {
			const previous = this.state.pieces.find(item => item.id === this.hoveredPieceId);
			if (previous && !previous.classified && !previous.wrongFeedbackShown) previous.material.emissive.set('#000000');
		}
		if (pieceId && pieceId !== this.state.selectedPieceId) {
			const current = this.state.pieces.find(item => item.id === pieceId);
			if (current && !current.classified && !current.wrongFeedbackShown) current.material.emissive.set('#384b42');
		}
		this.hoveredPieceId = pieceId;
	}
}
