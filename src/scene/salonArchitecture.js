/**
 * Checks and forwards the world-space measurements produced after Salon.glb
 * has been loaded and aligned. This keeps collider construction dependent on
 * measured architecture instead of silently falling back to arbitrary bounds.
 */
export function requireSalonArchitecture(architecture) {
	if (!architecture || typeof architecture !== 'object') {
		throw new Error('La carga de Salon.glb no devolvió sus medidas arquitectónicas.');
	}
	if (!architecture.floorBounds || typeof architecture.floorBounds.getSize !== 'function' || typeof architecture.floorBounds.getCenter !== 'function') {
		throw new Error('Salon.glb no devolvió los límites medidos del piso.');
	}
	if (!Number.isFinite(architecture.floorSurfaceY) || !Array.isArray(architecture.wallBounds) || architecture.wallBounds.length === 0) {
		throw new Error('Salon.glb no devolvió la cota del piso y los límites de sus paredes.');
	}
	return architecture;
}

export async function loadSalonArchitecture(scene, loadModel) {
	const architecture = await loadModel(scene);
	return requireSalonArchitecture(architecture);
}

export function createSalonArchitectureColliders(world, surfaceMaterial, architecture, createColliders) {
	const measuredArchitecture = requireSalonArchitecture(architecture);
	createColliders(world, surfaceMaterial, measuredArchitecture);
	return measuredArchitecture;
}
