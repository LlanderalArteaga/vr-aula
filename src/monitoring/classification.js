const CATEGORY_CONTRACT = Object.freeze({
	sphere: Object.freeze({ prefix: 'ESF', containerId: 1, objectName: 'Esfera', containerName: 'Esferas' }),
	cube: Object.freeze({ prefix: 'CUB', containerId: 2, objectName: 'Cubo', containerName: 'Cubos' }),
	pyramid: Object.freeze({ prefix: 'PIR', containerId: 3, objectName: 'Pirámide', containerName: 'Pirámides' }),
	'hex-prism': Object.freeze({ prefix: 'HEX', containerId: 4, objectName: 'Prisma hexagonal', containerName: 'Prismas hexagonales' })
});

export function getClassificationForPiece(piece) {
	const contract = CATEGORY_CONTRACT[piece?.categoryId];
	const match = /-(\d+)$/.exec(String(piece?.id ?? ''));
	const number = match ? Number(match[1]) : NaN;
	if (!contract || !Number.isInteger(number) || number < 1 || number > 5) {
		throw new TypeError('La pieza no tiene una identidad de clasificación válida.');
	}
	return Object.freeze({ code: `${contract.prefix}-${String(number).padStart(2, '0')}`, expectedContainerId: contract.containerId });
}

export function getContainerIdForBin(binId) {
	const contract = CATEGORY_CONTRACT[binId];
	if (!contract) throw new TypeError('El recipiente no tiene una correspondencia válida con el esquema.');
	return contract.containerId;
}

export function getContainerNameForId(containerId) {
	const contract = Object.values(CATEGORY_CONTRACT).find(item => item.containerId === Number(containerId));
	return contract?.containerName ?? null;
}

export function getObjectNameForCode(code) {
	const prefix = /^([A-Z]+)-\d{2}$/.exec(String(code ?? ''))?.[1];
	const contract = Object.values(CATEGORY_CONTRACT).find(item => item.prefix === prefix);
	return contract?.objectName ?? null;
}

