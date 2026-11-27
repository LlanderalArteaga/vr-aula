import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createTextPlane } from '../ui/canvasUi.js';
import { createSalonArchitectureColliders, loadSalonArchitecture } from './salonArchitecture.js';
import {
	CANNON,
	createBoxBody,
	createPyramidShape,
	createPhysicsWorld,
	createRoundPrismShape,
	resetDynamicBody,
	stepPhysics,
	syncPhysicsMeshes
} from '../physics/physicsWorld.js';

export const TABLETOP_Y = 0.75;
const TABLE_SIZE = 0.68;
export const SALON_MODEL_URL = new URL('../../assets/models/Salon.glb', import.meta.url);
export const SALON_DIMENSIONS_METERS = Object.freeze({ width: 7.5, depth: 8.6, height: 3.2 });
const OBJECT_MASS_KG = 0.18;
const CATEGORY_SPECS = Object.freeze([
	{ id: 'cube', name: 'CUBO', color: 0xe7a36d, geometry: () => new THREE.BoxGeometry(0.13, 0.13, 0.13), shape: () => new CANNON.Box(new CANNON.Vec3(0.065, 0.065, 0.065)), halfHeight: 0.065, radius: 0.092 },
	{ id: 'sphere', name: 'ESFERA', color: 0x74c8dc, geometry: () => new THREE.SphereGeometry(0.071, 16, 12), shape: () => new CANNON.Sphere(0.071), halfHeight: 0.071, radius: 0.071 },
	{ id: 'pyramid', name: 'PIRÁMIDE', color: 0xc0a0f2, geometry: () => new THREE.ConeGeometry(0.078, 0.15, 4), shape: () => createPyramidShape(0.078, 0.15), halfHeight: 0.075, radius: 0.078 },
	{ id: 'hex-prism', name: 'PRISMA HEXAGONAL', color: 0xf0cf76, geometry: () => new THREE.CylinderGeometry(0.073, 0.073, 0.15, 6), shape: () => createRoundPrismShape(0.073, 0.15, 6), halfHeight: 0.075, radius: 0.073 }
]);

const STATIONS = Object.freeze([
	// En arco delante del punto inicial: dos mesas a cada lado y pasillo libre al centro.
	{ id: 'front-left', x: -0.98, z: -1.18, rotation: -0.18 },
	{ id: 'near-left', x: -0.82, z: -0.30, rotation: -0.12 },
	{ id: 'near-right', x: 0.82, z: -0.30, rotation: 0.12 },
	{ id: 'front-right', x: 0.98, z: -1.18, rotation: 0.18 }
]);

const OBJECT_SLOTS = Object.freeze([
	{ x: -0.22, z: -0.11 }, { x: 0, z: -0.11 }, { x: 0.22, z: -0.11 },
	{ x: -0.11, z: 0.15 }, { x: 0.11, z: 0.15 }
]);

export async function createLabScene(previewElement) {
	if (!previewElement) throw new Error('No se encontró el contenedor de la vista previa 3D.');
	const scene = new THREE.Scene();
	// Ambiente opaco creado en Three.js: no usa cámara ni passthrough.
	scene.background = new THREE.Color('#526b68');
	scene.fog = new THREE.Fog('#526b68', 10, 19);
	const camera = new THREE.PerspectiveCamera(54, 1, 0.05, 18);
	camera.position.set(0.1, 1.6, 2.4);
	camera.lookAt(0.05, 0.7, -0.9);
	console.info('[vr-aula] Camara de escritorio (m):', { position: camera.position.toArray(), target: [0.05, 0.7, -0.9] });
	addLights(scene);
	const salonGeometry = await loadSalonArchitecture(scene, loadSalonModel);

	const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
	renderer.setSize(previewElement.clientWidth || 640, previewElement.clientHeight || 340, false);
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.1;
	renderer.xr.enabled = true;
	renderer.xr.setReferenceSpaceType('local-floor');
	previewElement.appendChild(renderer.domElement);

	const physicsWorld = createPhysicsWorld();
	const physicsMaterials = createPhysicsMaterials(physicsWorld);
	createSalonArchitectureColliders(physicsWorld, physicsMaterials.surface, salonGeometry, createSalonColliders);
	const stations = createStations(scene, physicsWorld, physicsMaterials.surface);
	const bins = createBins(scene, physicsWorld, physicsMaterials.surface);
	const pieces = createPieces(scene, physicsWorld, physicsMaterials.object);
	let previousLayoutSignature = '';
	const resetLayout = () => {
		let signature = '';
		let attempts = 0;
		do {
			resetPieceLayout(pieces, stations);
			signature = getLayoutSignature(pieces);
			attempts += 1;
		} while (signature === previousLayoutSignature && attempts < 4);
		if (signature === previousLayoutSignature) {
			const firstPiece = pieces[0];
			firstPiece.startPosition.x += 0.01;
			resetDynamicBody(firstPiece.body, firstPiece.startPosition, firstPiece.startQuaternion);
			signature = getLayoutSignature(pieces);
		}
		previousLayoutSignature = signature;
	};
	const resizeObserver = new ResizeObserver(() => {
		const width = Math.max(1, previewElement.clientWidth);
		const height = Math.max(1, previewElement.clientHeight);
		renderer.setSize(width, height, false);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
	});
	resizeObserver.observe(previewElement);

	const app = {
		scene, camera, renderer, physicsWorld, stations, bins, pieces,
		stepPhysics(deltaSeconds) {
			stepPhysics(physicsWorld, deltaSeconds);
			syncPhysicsMeshes(pieces);
			updateRecoveryMarkers(pieces);
		},
		resetLayout,
		disposeLayout() { resizeObserver.disconnect(); }
	};
	resetLayout();
	return app;
}

async function loadSalonModel(scene) {
	const loadingText = document.querySelector('#loading-state span:last-child');
	const loader = new GLTFLoader();
	let gltf;
	try {
		gltf = await loader.loadAsync(SALON_MODEL_URL.href, event => {
			if (!event.total || !loadingText) return;
			const progress = Math.min(99, Math.round(event.loaded / event.total * 100));
			loadingText.textContent = `Cargando Salon.glb... ${progress}%`;
		});
	} catch (error) {
		throw new Error(`No se pudo cargar Salon.glb desde ${SALON_MODEL_URL.pathname}. Comprueba que el archivo este publicado junto al aula. ${error.message}`);
	}
	const model = gltf.scene;
	model.updateMatrixWorld(true);
	const floor = model.getObjectByName('piso_piso');
	if (!floor) throw new Error('Salon.glb no contiene el nodo esperado piso_piso.');
	const sourceFloorBounds = new THREE.Box3().setFromObject(floor);
	if (sourceFloorBounds.isEmpty()) throw new Error('No se pudieron medir los limites de piso_piso.');
	const sourceFloorSize = sourceFloorBounds.getSize(new THREE.Vector3());
	if (Math.abs(sourceFloorSize.x - SALON_DIMENSIONS_METERS.width) > 0.02 || Math.abs(sourceFloorSize.z - SALON_DIMENSIONS_METERS.depth) > 0.02) {
		throw new Error(`La orientacion/dimension medida del piso no coincide con ${SALON_DIMENSIONS_METERS.width} x ${SALON_DIMENSIONS_METERS.depth} m.`);
	}
	const sourceFloorCenter = sourceFloorBounds.getCenter(new THREE.Vector3());
	const sourceFloorTopY = sourceFloorBounds.max.y;
	// El nodo raiz glTF ya convierte el eje vertical de SketchUp a +Y. No aplicar otra rotacion.
	model.position.set(-sourceFloorCenter.x, -sourceFloorTopY, -sourceFloorCenter.z);
	model.updateMatrixWorld(true);
	const modelBounds = new THREE.Box3().setFromObject(model);
	const floorBounds = new THREE.Box3().setFromObject(floor);
	const floorSurfaceY = floorBounds.max.y;
	const wallBounds = ['pared_sur_pared_sur', 'pared_norte_pared_norte', 'pared_oeste_pared_oeste', 'pared_este_pared_este']
		.map(name => {
			const wall = model.getObjectByName(name);
			if (!wall) throw new Error(`Salon.glb no contiene el nodo esperado ${name}.`);
			return { name, bounds: new THREE.Box3().setFromObject(wall) };
		});
	const architectureBounds = floorBounds.clone();
	for (const wall of wallBounds) architectureBounds.union(wall.bounds);
	model.traverse(object => {
		if (!object.isMesh) return;
		object.castShadow = false;
		object.receiveShadow = true;
	});
	model.name = 'SalonSketchUp';
	scene.add(model);
	logSalonDiagnostics(model, modelBounds, architectureBounds, floorBounds, floorSurfaceY, wallBounds);
	return { modelBounds, architectureBounds, floorBounds, floorSurfaceY, wallBounds };
}

function logSalonDiagnostics(model, modelBounds, architectureBounds, floorBounds, floorSurfaceY, wallBounds) {
	const size = modelBounds.getSize(new THREE.Vector3());
	const architectureSize = architectureBounds.getSize(new THREE.Vector3());
	const floorCenter = floorBounds.getCenter(new THREE.Vector3());
	const rootNode = model.children[0];
	console.groupCollapsed('[vr-aula] Diagnostico Salon.glb (Box3 mundial)');
	console.info('Limites de todo el GLB (m):', modelBounds.min.toArray(), modelBounds.max.toArray());
	console.info('Dimensiones de todo el GLB (m):', size.toArray());
	console.info('Limites arquitectonicos piso/paredes (m):', architectureBounds.min.toArray(), architectureBounds.max.toArray());
	console.info('Dimensiones arquitectonicas (m):', architectureSize.toArray());
	console.info('Piso: bounds, centro X/Z y superficie superior Y (m):', {
		min: floorBounds.min.toArray(), max: floorBounds.max.toArray(),
		centerXZ: [floorCenter.x, floorCenter.z], topY: floorSurfaceY
	});
	console.info('Transformaciones GLTF y de centrado:', {
		gltfRootMatrix: rootNode?.matrix.elements,
		modelPosition: model.position.toArray(),
		modelRotationRadians: model.rotation.toArray().slice(0, 3),
		modelRotationDegrees: model.rotation.toArray().slice(0, 3).map(value => THREE.MathUtils.radToDeg(value))
	});
	console.table(wallBounds.map(({ name, bounds }) => ({
		pared: name,
		min: bounds.min.toArray().map(value => Number(value.toFixed(3))).join(', '),
		max: bounds.max.toArray().map(value => Number(value.toFixed(3))).join(', '),
		dimensiones: bounds.getSize(new THREE.Vector3()).toArray().map(value => Number(value.toFixed(3))).join(', ')
	})));
	console.groupEnd();
}

function addLights(scene) {
	scene.add(new THREE.HemisphereLight(0xe5f6ef, 0x53635b, 2.15));
	const key = new THREE.DirectionalLight(0xffedcf, 2.25);
	key.position.set(-2.5, 4, 2.5);
	scene.add(key);
	const fill = new THREE.DirectionalLight(0x8cdbd2, 1.0);
	fill.position.set(2, 2.5, -2);
	scene.add(fill);
}

function createPhysicsMaterials(world) {
	const surface = new CANNON.Material('laboratory-surface');
	const object = new CANNON.Material('laboratory-object');
	world.defaultContactMaterial.friction = 0.58;
	world.defaultContactMaterial.restitution = 0.3;
	world.addContactMaterial(new CANNON.ContactMaterial(object, surface, { friction: 0.66, restitution: 0.28 }));
	world.addContactMaterial(new CANNON.ContactMaterial(object, object, { friction: 0.48, restitution: 0.36 }));
	return { surface, object };
}

function createSalonColliders(world, surfaceMaterial, salonGeometry) {
	const floorSize = salonGeometry.floorBounds.getSize(new THREE.Vector3());
	const floorCenter = salonGeometry.floorBounds.getCenter(new THREE.Vector3());
	const floorThickness = 0.1;
	createBoxBody(world, {
		position: { x: floorCenter.x, y: salonGeometry.floorSurfaceY - floorThickness / 2, z: floorCenter.z },
		halfExtents: new CANNON.Vec3(floorSize.x / 2, floorThickness / 2, floorSize.z / 2),
		material: surfaceMaterial
	});
	for (const { bounds } of salonGeometry.wallBounds) {
		const wallSize = bounds.getSize(new THREE.Vector3());
		const wallCenter = bounds.getCenter(new THREE.Vector3());
		createBoxBody(world, {
			position: wallCenter,
			halfExtents: new CANNON.Vec3(wallSize.x / 2, wallSize.y / 2, wallSize.z / 2),
			material: surfaceMaterial
		});
	}
}

function createStations(scene, world, surfaceMaterial) {
	const topMaterial = new THREE.MeshStandardMaterial({ color: '#293941', roughness: 0.68, metalness: 0.08 });
	const legMaterial = new THREE.MeshStandardMaterial({ color: '#26343a', roughness: 0.8 });
	return STATIONS.map((station, index) => {
		const group = new THREE.Group();
		group.position.set(station.x, 0, station.z);
		group.rotation.y = station.rotation;
		const top = new THREE.Mesh(new THREE.BoxGeometry(TABLE_SIZE, 0.07, TABLE_SIZE), topMaterial);
		top.position.y = TABLETOP_Y - 0.035;
		group.add(top);
		createBoxBody(world, {
			position: { x: station.x, y: TABLETOP_Y - 0.035, z: station.z },
			halfExtents: new CANNON.Vec3(TABLE_SIZE / 2, 0.035, TABLE_SIZE / 2), material: surfaceMaterial
		});
		for (const x of [-0.36, 0.36]) {
			for (const z of [-0.36, 0.36]) {
				const leg = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.70, 0.065), legMaterial);
				leg.position.set(x, 0.35, z);
				group.add(leg);
				const worldPoint = rotateLocalPoint(station, x, z);
				createBoxBody(world, {
					position: { x: worldPoint.x, y: 0.35, z: worldPoint.z },
					halfExtents: new CANNON.Vec3(0.0325, 0.35, 0.0325), material: surfaceMaterial
				});
			}
		}
		const label = createTextPlane(`MESA ${index + 1}`, { worldWidth: 0.34, worldHeight: 0.06, fontSize: 34, background: 'rgba(12, 20, 26, 0.96)', color: '#e8efeb' });
		label.position.set(0, TABLETOP_Y + 0.12, -0.35);
		group.add(label);
		scene.add(group);
		return { ...station, id: `table-${index + 1}`, size: TABLE_SIZE, topY: TABLETOP_Y, group };
	});
}

function createBins(scene, world, surfaceMaterial) {
	const positions = [
		// Detrás del usuario: basta girarse para depositar las figuras.
		{ x: -0.90, z: 0.78 }, { x: -0.30, z: 0.78 },
		{ x: 0.30, z: 0.78 }, { x: 0.90, z: 0.78 }
	];
	return CATEGORY_SPECS.map((category, index) => {
		const position = positions[index];
		const group = new THREE.Group();
		group.position.set(position.x, 0, position.z);
		const standMaterial = new THREE.MeshStandardMaterial({ color: '#283940', roughness: 0.78 });
		const innerHalf = category.id === 'pyramid' ? 0.17 : 0.19;
		const wallHeight = category.id === 'pyramid' ? 0.36 : 0.38;
		const wallThickness = 0.025;
		const outerHalf = innerHalf + wallThickness;
		const standSize = outerHalf * 2 + 0.04;
		const stand = new THREE.Mesh(new THREE.BoxGeometry(standSize, 0.39, standSize), standMaterial);
		stand.position.y = 0.195;
		group.add(stand);
		createBoxBody(world, {
			position: { x: position.x, y: 0.195, z: position.z },
			halfExtents: new CANNON.Vec3(standSize / 2, 0.195, standSize / 2), material: surfaceMaterial
		});

		const baseY = 0.39;
		const baseThickness = 0.04;
		const bodyMaterial = new THREE.MeshStandardMaterial({ color: category.color, roughness: 0.42, metalness: 0.08, transparent: true, opacity: 0.78, side: THREE.DoubleSide });
		addBinPart(group, world, surfaceMaterial, bodyMaterial, position, 0, baseY + baseThickness / 2, 0, innerHalf * 2 + wallThickness * 2, baseThickness, innerHalf * 2 + wallThickness * 2);
		addBinPart(group, world, surfaceMaterial, bodyMaterial, position, -outerHalf, baseY + baseThickness + wallHeight / 2, 0, wallThickness, wallHeight, innerHalf * 2 + wallThickness * 2);
		addBinPart(group, world, surfaceMaterial, bodyMaterial, position, outerHalf, baseY + baseThickness + wallHeight / 2, 0, wallThickness, wallHeight, innerHalf * 2 + wallThickness * 2);
		addBinPart(group, world, surfaceMaterial, bodyMaterial, position, 0, baseY + baseThickness + wallHeight / 2, -outerHalf, innerHalf * 2, wallHeight, wallThickness);
		addBinPart(group, world, surfaceMaterial, bodyMaterial, position, 0, baseY + baseThickness + wallHeight / 2, outerHalf, innerHalf * 2, wallHeight, wallThickness);

		const label = createTextPlane(category.name, { worldWidth: category.id === 'hex-prism' ? 0.42 : 0.32, worldHeight: 0.065, fontSize: 29, background: 'rgba(12, 20, 26, 0.96)', color: '#f6f3e9' });
		label.position.set(0, baseY + baseThickness + wallHeight + 0.08, 0);
		group.add(label);
		scene.add(group);
		return { id: category.id, name: category.name, color: category.color, group, position: new THREE.Vector3(position.x, baseY, position.z), innerHalf, wallHeight, floorY: baseY + baseThickness };
	});
}

function addBinPart(group, world, surfaceMaterial, visualMaterial, binPosition, localX, y, localZ, width, height, depth) {
	const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), visualMaterial);
	mesh.position.set(localX, y, localZ);
	group.add(mesh);
	createBoxBody(world, {
		position: { x: binPosition.x + localX, y, z: binPosition.z + localZ },
		halfExtents: new CANNON.Vec3(width / 2, height / 2, depth / 2), material: surfaceMaterial
	});
}

function createPieces(scene, world, objectMaterial) {
	const pieces = [];
	const recoveryRingGeometry = new THREE.TorusGeometry(0.13, 0.009, 6, 24);
	const recoveryBeamGeometry = new THREE.CylinderGeometry(0.008, 0.008, 0.52, 6);
	const recoveryMaterial = new THREE.MeshBasicMaterial({ color: '#75f5d0', transparent: true, opacity: 0.86 });
	for (const category of CATEGORY_SPECS) {
		for (let index = 0; index < 5; index += 1) {
			const root = new THREE.Group();
			const material = new THREE.MeshStandardMaterial({ color: category.color, roughness: 0.36, metalness: 0.06, emissive: '#000000', emissiveIntensity: 0.35 });
			const mesh = new THREE.Mesh(category.geometry(), material);
			mesh.castShadow = false;
			mesh.receiveShadow = true;
			mesh.userData.pieceId = `${category.id}-${index + 1}`;
			root.add(mesh);
			scene.add(root);
			const recoveryMarker = new THREE.Group();
			const ring = new THREE.Mesh(recoveryRingGeometry, recoveryMaterial);
			ring.rotation.x = -Math.PI / 2;
			const beam = new THREE.Mesh(recoveryBeamGeometry, recoveryMaterial);
			beam.position.y = 0.27;
			recoveryMarker.add(ring, beam);
			recoveryMarker.visible = false;
			scene.add(recoveryMarker);
			const body = new CANNON.Body({
				mass: OBJECT_MASS_KG,
				material: objectMaterial,
				shape: category.shape(),
				linearDamping: 0.025,
				angularDamping: 0.12,
				allowSleep: true,
				sleepSpeedLimit: 0.12,
				sleepTimeLimit: 0.65
			});
			body.updateMassProperties();
			world.addBody(body);
			pieces.push({
				id: `${category.id}-${index + 1}`,
				name: category.name,
				categoryId: category.id,
				category,
				status: 'available',
				root,
				recoveryMarker,
				mesh,
				material,
				body,
				massKg: OBJECT_MASS_KG,
				halfHeight: category.halfHeight,
				boundingRadius: category.radius,
				homeTableId: null,
				assignedBinId: category.id,
				classified: false,
				counted: false,
				classificationPending: false,
				classificationSyncError: false,
				restingSince: null,
				wrongFeedbackShown: false,
				startPosition: new THREE.Vector3(),
				startQuaternion: new THREE.Quaternion()
			});
		}
	}
	return pieces;
}

function resetPieceLayout(pieces, stations) {
	const shuffledPieces = shuffle([...pieces]);
	let cursor = 0;
	for (const station of stations) {
		const slots = shuffle([...OBJECT_SLOTS]);
		const quarterTurns = Math.floor(Math.random() * 4);
		for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
			const piece = shuffledPieces[cursor++];
			const slot = rotateSlot(slots[slotIndex], quarterTurns);
			const localX = slot.x + (Math.random() - 0.5) * 0.018;
			const localZ = slot.z + (Math.random() - 0.5) * 0.018;
			const worldPoint = rotateLocalPoint(station, localX, localZ);
			const position = new THREE.Vector3(worldPoint.x, TABLETOP_Y + piece.halfHeight + 0.018, worldPoint.z);
			const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.random() * Math.PI * 2, 0));
			piece.homeTableId = station.id;
			piece.status = 'available';
			piece.classified = false;
			piece.counted = false;
			piece.classificationPending = false;
			piece.classificationSyncError = false;
			piece.restingSince = null;
			piece.wrongFeedbackShown = false;
			piece.recoveryMarker.visible = false;
			piece.material.emissive.set('#000000');
			piece.body.type = CANNON.Body.DYNAMIC;
			piece.body.mass = piece.massKg;
			piece.body.updateMassProperties();
			piece.startPosition.copy(position);
			piece.startQuaternion.copy(quaternion);
			resetDynamicBody(piece.body, position, quaternion);
		}
	}
}

function updateRecoveryMarkers(pieces) {
	for (const piece of pieces) {
		const { x, y, z } = piece.body.position;
		const shouldShow = !piece.classified && piece.status !== 'held' && y < 0.24;
		piece.recoveryMarker.visible = shouldShow;
		if (shouldShow) piece.recoveryMarker.position.set(x, 0.012, z);
	}
}

function rotateSlot(slot, quarterTurns) {
	if (quarterTurns === 1) return { x: -slot.z, z: slot.x };
	if (quarterTurns === 2) return { x: -slot.x, z: -slot.z };
	if (quarterTurns === 3) return { x: slot.z, z: -slot.x };
	return slot;
}

function rotateLocalPoint(station, x, z) {
	const cosine = Math.cos(station.rotation);
	const sine = Math.sin(station.rotation);
	return {
		x: station.x + x * cosine + z * sine,
		z: station.z - x * sine + z * cosine
	};
}

function shuffle(items) {
	for (let index = items.length - 1; index > 0; index -= 1) {
		const swapIndex = Math.floor(Math.random() * (index + 1));
		[items[index], items[swapIndex]] = [items[swapIndex], items[index]];
	}
	return items;
}

function getLayoutSignature(pieces) {
	return pieces
		.slice()
		.sort((first, second) => first.id.localeCompare(second.id))
		.map(piece => `${piece.id}:${piece.homeTableId}:${piece.startPosition.x.toFixed(3)},${piece.startPosition.z.toFixed(3)},${piece.startQuaternion.y.toFixed(3)},${piece.startQuaternion.w.toFixed(3)}`)
		.join('|');
}
