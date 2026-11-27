import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('la integración conserva parámetros de reposo y no toca el módulo de física', async () => {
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

test('la escena conserva categorías, mesas y distribución existentes', async () => {
	const scene = await read('../src/scene/labScene.js');
	for (const category of ['cube', 'sphere', 'pyramid', 'hex-prism']) assert.ok(scene.includes(`id: '${category}'`));
	assert.match(scene, /const STATIONS = Object\.freeze\(\[/);
	assert.match(scene, /const OBJECT_SLOTS = Object\.freeze\(\[/);
	assert.match(scene, /const ROOM_SIZE = 7\.2/);
});

test('los modelos SketchUp y GLB existen y la integración no agrega su carga a la escena', async () => {
	const [main, html] = await Promise.all([read('../src/main.js'), read('../index.html')]);
	const models = await Promise.all([
		stat(new URL('../assets/models/Salon.skp', import.meta.url)),
		stat(new URL('../assets/models/Salon.glb', import.meta.url))
	]);
	assert.ok(models.every(file => file.isFile() && file.size > 0));
	assert.ok(main.includes("createLabScene(elements.preview)"));
	assert.ok(html.includes("./src/main.js"));
	assert.doesNotMatch(main, /Salon\.(skp|glb)|GLTFLoader|loadAsync/);
});

test('el reinicio no limpia la escena antes de resolver la cola y cancelar el intento', async () => {
	const main = await read('../src/main.js');
	const reset = main.slice(main.indexOf('async function resetChallenge'), main.indexOf('function disposeApp'));
	assert.ok(reset.indexOf('monitoringSession.retryPending()') < reset.indexOf('interaction.reset('));
	assert.ok(reset.indexOf('await monitoringSession.cancelActive()') < reset.indexOf('interaction.reset('));
	assert.match(reset, /pendingCount/);
});

