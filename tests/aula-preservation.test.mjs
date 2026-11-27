import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createSalonArchitectureColliders, loadSalonArchitecture } from '../src/scene/salonArchitecture.js';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('integration preserves settling settings and physics constants', async () => {
	const [interaction, physics] = await Promise.all([
		read('../src/interaction/interactionController.js'),
		read('../src/physics/physicsWorld.js')
	]);
	assert.match(interaction, /REST_LINEAR_SPEED = 0\.17/);
	assert.match(interaction, /REST_ANGULAR_SPEED = 0\.32/);
	assert.match(interaction, /REST_CONFIRM_MS = 700/);
	assert.match(interaction, /confirmMs: 520/);
	assert.match(physics, /gravity: new CANNON\.Vec3\(0, -9\.82, 0\)/);
	assert.match(physics, /PHYSICS_STEP_SECONDS = 1 \/ 60/);
});

test('scene keeps categories, stations, bins and pieces', async () => {
	const scene = await read('../src/scene/labScene.js');
	for (const category of ['cube', 'sphere', 'pyramid', 'hex-prism']) assert.ok(scene.includes(`id: '${category}'`));
	assert.match(scene, /const STATIONS = Object\.freeze\(\[/);
	assert.match(scene, /const OBJECT_SLOTS = Object\.freeze\(\[/);
	assert.match(scene, /function createStations\(/);
	assert.match(scene, /function createBins\(/);
	assert.match(scene, /function createPieces\(/);
});

test('Salon.glb loads from a relative URL through the mapped GLTFLoader', async () => {
	const [main, html, scene] = await Promise.all([
		read('../src/main.js'), read('../index.html'), read('../src/scene/labScene.js')
	]);
	const models = await Promise.all([
		stat(new URL('../assets/models/Salon.skp', import.meta.url)),
		stat(new URL('../assets/models/Salon.glb', import.meta.url))
	]);
	assert.ok(models.every(file => file.isFile() && file.size > 0));
	assert.match(scene, /new URL\('\.\.\/\.\.\/assets\/models\/Salon\.glb', import\.meta\.url\)/);
	assert.match(scene, /from 'three\/addons\/loaders\/GLTFLoader\.js'/);
	assert.match(scene, /loader\.loadAsync\(SALON_MODEL_URL\.href/);
	assert.match(scene, /model\.position\.set\(-sourceFloorCenter\.x, -sourceFloorTopY, -sourceFloorCenter\.z\)/);
	assert.doesNotMatch(scene, /model\.rotation\.x =/);
	assert.match(main, /await createLabScene\(elements\.preview\)/);
	assert.ok(html.includes('./src/main.js'));
	assert.equal(new URL('../../assets/models/Salon.glb', 'https://llanderalarteaga.github.io/vr-aula/src/scene/labScene.js').href, 'https://llanderalarteaga.github.io/vr-aula/assets/models/Salon.glb');
	assert.match(scene, /No se pudo cargar Salon\.glb/);
	assert.match(scene, /Cargando Salon\.glb/);
});

function identityMatrix() {
	return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function multiplyMatrix(a, b) {
	const result = Array(16).fill(0);
	for (let column = 0; column < 4; column += 1) {
		for (let row = 0; row < 4; row += 1) {
			for (let index = 0; index < 4; index += 1) result[column * 4 + row] += a[index * 4 + row] * b[column * 4 + index];
		}
	}
	return result;
}

function nodeMatrix(node) {
	if (node.matrix) return node.matrix;
	const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
	const [sx, sy, sz] = node.scale ?? [1, 1, 1];
	const [tx, ty, tz] = node.translation ?? [0, 0, 0];
	return [
		(1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
		(2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
		(2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
		tx, ty, tz, 1
	];
}

function includePoint(bounds, matrix, point) {
	const [x, y, z] = point;
	const transformed = [
		matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
		matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
		matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]
	];
	for (let axis = 0; axis < 3; axis += 1) {
		bounds.min[axis] = Math.min(bounds.min[axis], transformed[axis]);
		bounds.max[axis] = Math.max(bounds.max[axis], transformed[axis]);
	}
}

function emptyBounds() {
	return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

function mergeBounds(target, source) {
	for (let axis = 0; axis < 3; axis += 1) {
		target.min[axis] = Math.min(target.min[axis], source.min[axis]);
		target.max[axis] = Math.max(target.max[axis], source.max[axis]);
	}
	return target;
}

function subtreeBounds(gltf, nodeIndex, parentWorld) {
	const node = gltf.nodes[nodeIndex];
	const world = multiplyMatrix(parentWorld, nodeMatrix(node));
	const bounds = emptyBounds();
	for (const primitive of gltf.meshes[node.mesh]?.primitives ?? []) {
		const accessor = gltf.accessors[primitive.attributes.POSITION];
		for (let mask = 0; mask < 8; mask += 1) {
			includePoint(bounds, world, [0, 1, 2].map(axis => mask & (1 << axis) ? accessor.max[axis] : accessor.min[axis]));
		}
	}
	for (const child of node.children ?? []) mergeBounds(bounds, subtreeBounds(gltf, child, world));
	return bounds;
}

function translateBounds(bounds, offset) {
	return {
		min: bounds.min.map((value, axis) => value + offset[axis]),
		max: bounds.max.map((value, axis) => value + offset[axis])
	};
}

function boundsSize(bounds) {
	return bounds.max.map((value, axis) => value - bounds.min[axis]);
}

function closeVector(actual, expected, tolerance = 0.002) {
	assert.equal(actual.length, expected.length);
	for (let axis = 0; axis < actual.length; axis += 1) assert.ok(Math.abs(actual[axis] - expected[axis]) <= tolerance, `${actual} differs from ${expected}`);
}

test('GLB node transforms produce an upright, centered Y-up room with its floor at Y=0', async () => {
	const [bytes, scene, main, session, panel] = await Promise.all([
		readFile(new URL('../assets/models/Salon.glb', import.meta.url)),
		read('../src/scene/labScene.js'), read('../src/main.js'), read('../src/xr/session.js'), read('../src/ui/vrPanel.js')
	]);
	assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
	const jsonLength = bytes.readUInt32LE(12);
	const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
	const names = gltf.nodes.map(node => node.name).filter(Boolean);
	for (const name of ['piso_piso', 'pared_sur_pared_sur', 'pared_norte_pared_norte', 'pared_oeste_pared_oeste', 'pared_este_pared_este', 'pizarron_pizarron']) assert.ok(names.includes(name));
	assert.ok(gltf.images.every(image => image.bufferView !== undefined), 'textures are embedded in GLB');

	const sceneRootIndex = gltf.scenes[gltf.scene ?? 0].nodes[0];
	const sceneRootWorld = nodeMatrix(gltf.nodes[sceneRootIndex]);
	const sourceModelBounds = subtreeBounds(gltf, sceneRootIndex, identityMatrix());
	const floorIndex = gltf.nodes.findIndex(node => node.name === 'piso_piso');
	const sourceFloor = subtreeBounds(gltf, floorIndex, sceneRootWorld);
	closeVector(boundsSize(sourceFloor), [7.5, 0, 8.6]);
	closeVector([sourceFloor.min[1], sourceFloor.max[1]], [0, 0]);

	const wallIndices = ['pared_sur_pared_sur', 'pared_norte_pared_norte', 'pared_oeste_pared_oeste', 'pared_este_pared_este']
		.map(name => gltf.nodes.findIndex(node => node.name === name));
	const sourceWallBounds = wallIndices.map(index => subtreeBounds(gltf, index, sceneRootWorld));
	const sourceArchitecture = sourceWallBounds.reduce(mergeBounds, structuredClone(sourceFloor));
	closeVector(sourceArchitecture.min, [0, 0, -8.6]);
	closeVector(sourceArchitecture.max, [7.5, 3.2, 0]);
	assert.ok(sourceArchitecture.max[1] > sourceArchitecture.min[1], 'root matrix already maps wall height to positive Y');

	const floorCenter = sourceFloor.min.map((value, axis) => (value + sourceFloor.max[axis]) / 2);
	const modelOffset = [-floorCenter[0], -sourceFloor.max[1], -floorCenter[2]];
	const alignedFloor = translateBounds(sourceFloor, modelOffset);
	const alignedArchitecture = translateBounds(sourceArchitecture, modelOffset);
	const alignedModelBounds = translateBounds(sourceModelBounds, modelOffset);
	closeVector(alignedFloor.min, [-3.75, 0, -4.3]);
	closeVector(alignedFloor.max, [3.75, 0, 4.3]);
	closeVector(alignedArchitecture.min, [-3.75, 0, -4.3]);
	closeVector(alignedArchitecture.max, [3.75, 3.2, 4.3]);
	closeVector(alignedModelBounds.min, [-4.3385, 0, -4.3], 0.003);
	closeVector(alignedModelBounds.max, [3.75, 3.2, 5.0725], 0.003);

	assert.match(scene, /model\.updateMatrixWorld\(true\)/);
	assert.match(scene, /new THREE\.Box3\(\)\.setFromObject\(floor\)/);
	assert.match(scene, /new THREE\.Box3\(\)\.setFromObject\(model\)/);
	assert.match(scene, /model\.position\.set\(-sourceFloorCenter\.x, -sourceFloorTopY, -sourceFloorCenter\.z\)/);
	assert.doesNotMatch(scene, /model\.rotation\.x\s*=/, 'do not apply a second axis rotation');
	assert.match(scene, /floorSurfaceY - floorThickness \/ 2/);
	assert.match(scene, /new CANNON\.Vec3\(wallSize\.x \/ 2, wallSize\.y \/ 2, wallSize\.z \/ 2\)/);
	assert.match(scene, /console\.groupCollapsed\('\[vr-aula\] Diagnostico Salon\.glb/);
	assert.match(scene, /renderer\.xr\.setReferenceSpaceType\('local-floor'\)/);
	assert.match(main, /Posici\u00f3n del visor XR en local-floor/);
	assert.match(session, /optionalFeatures: \['local-floor'\]/);
	assert.match(panel, /group\.position\.set\(-1, 1\.48, 0\.3\)/);
	assert.match(scene, /camera\.position\.set\(0\.1, 1\.6, 2\.4\)/);
	const stationsBlock = scene.match(/const STATIONS = Object\.freeze\(\[([\s\S]*?)\]\);/)?.[1] ?? '';
	const stationCoordinates = [...stationsBlock.matchAll(/\{ id: '[^']+', x: (-?[\d.]+), z: (-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])]);
	assert.equal(stationCoordinates.length, 4);
	for (const [x, z] of stationCoordinates) assert.ok(Math.abs(x) + 0.68 / 2 < 3.75 && Math.abs(z) + 0.68 / 2 < 4.3);
	const binsBlock = scene.match(/const positions = \[([\s\S]*?)\];/)?.[1] ?? '';
	const binCoordinates = [...binsBlock.matchAll(/\{ x: (-?[\d.]+), z: (-?[\d.]+) \}/g)].map(match => [Number(match[1]), Number(match[2])]);
	assert.equal(binCoordinates.length, 4);
	for (const [x, z] of binCoordinates) assert.ok(Math.abs(x) + 0.3 < 3.75 && Math.abs(z) + 0.3 < 4.3);
	for (const [x, z] of [[-1, 0.3], [0, 0], [0.1, 2.4]]) assert.ok(Math.abs(x) < 3.75 && Math.abs(z) < 4.3);
});

test('runtime scene initialization forwards measured Salon.glb bounds into collider construction', async () => {
	const scene = await read('../src/scene/labScene.js');
	const architecture = {
		floorBounds: {
			getSize: () => ({ x: 7.5, y: 0.1, z: 8.6 }),
			getCenter: () => ({ x: 0, y: -0.05, z: 0 })
		},
		floorSurfaceY: 0,
		wallBounds: [{ bounds: { getSize: () => ({ x: 7.5, y: 3.2, z: 0.1 }), getCenter: () => ({ x: 0, y: 1.6, z: -4.25 }) } }]
	};
	const sceneObject = { name: 'loaded Salon.glb scene' };
	const world = { name: 'physics world' };
	const material = { name: 'surface material' };
	let loadedScene;
	const loadedArchitecture = await loadSalonArchitecture(sceneObject, async input => {
		loadedScene = input;
		return architecture;
	});
	assert.equal(loadedScene, sceneObject);
	assert.equal(loadedArchitecture, architecture);

	let receivedArguments;
	const colliders = (actualWorld, actualMaterial, actualArchitecture) => {
		receivedArguments = [actualWorld, actualMaterial, actualArchitecture];
		// Exercise the same measured-bound operations used by createSalonColliders.
		assert.equal(actualArchitecture.floorBounds.getSize().x, 7.5);
		assert.equal(actualArchitecture.floorBounds.getSize().z, 8.6);
		assert.equal(actualArchitecture.floorSurfaceY, 0);
	};
	assert.equal(createSalonArchitectureColliders(world, material, loadedArchitecture, colliders), architecture);
	assert.deepEqual(receivedArguments, [world, material, architecture]);

	let collidersCalled = false;
	await assert.rejects(loadSalonArchitecture(sceneObject, async () => undefined), /no devolvió sus medidas arquitectónicas/);
	assert.throws(() => createSalonArchitectureColliders(world, material, undefined, () => { collidersCalled = true; }), /no devolvió sus medidas arquitectónicas/);
	assert.equal(collidersCalled, false, 'collider creation must stop when loaded architecture is missing');

	assert.match(scene, /const salonGeometry = await loadSalonArchitecture\(scene, loadSalonModel\)/);
	assert.match(scene, /createSalonArchitectureColliders\(physicsWorld, physicsMaterials\.surface, salonGeometry, createSalonColliders\)/);
	assert.match(scene, /model\.position\.set\(-sourceFloorCenter\.x, -sourceFloorTopY, -sourceFloorCenter\.z\)/);
	assert.doesNotMatch(scene, /model\.rotation\.x =/);
});

test('reset waits for pending events and cancellation before resetting the scene', async () => {
	const main = await read('../src/main.js');
	const reset = main.slice(main.indexOf('async function resetChallenge'), main.indexOf('function disposeApp'));
	assert.ok(reset.indexOf('monitoringSession.retryPending()') < reset.indexOf('interaction.reset('));
	assert.ok(reset.indexOf('await monitoringSession.cancelActive()') < reset.indexOf('interaction.reset('));
	assert.match(reset, /pendingCount/);
});
