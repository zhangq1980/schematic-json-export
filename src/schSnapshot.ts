/** Schematic primitive snapshot / field accessors (shared by review + execute). */
import { DEFAULTS, REVIEW_PIN_READ_TIMEOUT_MS, REVIEW_READ_TIMEOUT_MS } from './constants';
import { compactJsonObject, getErrorMessage, isPromiseLike, numberValue, stringValue, toJsonObject, toJsonValue } from './jsonUtils';
import { logError, logInfo, serializeError } from './pluginLog';
import type { JsonValue, NetApi, NetlistApi, Point, PrimitiveCollectionApi } from './types';
import { withTimeout } from './asyncUtil';


export async function collectComponentSnapshots(errors: Array<Record<string, JsonValue>>): Promise<Array<Record<string, JsonValue>>> {
	const api = requirePrimitiveApi('sch_PrimitiveComponent');
	if (!api.getAll) return [];
	try {
		const items = await withTimeout(api.getAll(), REVIEW_READ_TIMEOUT_MS, 'components getAll');
		const list = Array.isArray(items) ? items : [];
		logInfo('exportReview.collect.ok', { label: 'components', count: list.length });
		return list.map((item, index) => snapshotPrimitive(item, 'components', index));
	}
	catch (error) {
		const message = getErrorMessage(error);
		errors.push({
			type: 'primitive-read-failed',
			label: 'components',
			message,
		});
		logError('exportReview.components.failed', { error: serializeError(error) });
		return [];
	}
}

export async function collectPrimitiveSnapshots(label: string, getter: () => Promise<unknown[]>, errors: Array<Record<string, JsonValue>>): Promise<Array<Record<string, JsonValue>>> {
	try {
		const items = await withTimeout(getter(), REVIEW_READ_TIMEOUT_MS, `${label} getAll`);
		const list = Array.isArray(items) ? items : [];
		logInfo('exportReview.collect.ok', { label, count: list.length });
		return list.map((item, index) => snapshotPrimitive(item, label, index));
	}
	catch (error) {
		const message = getErrorMessage(error);
		errors.push({
			type: 'primitive-read-failed',
			label,
			message,
		});
		logError('exportReview.collect.failed', { label, error: serializeError(error) });
		return [];
	}
}

export async function collectComponentPins(componentSnapshots: Array<Record<string, JsonValue>>, errors: Array<Record<string, JsonValue>>): Promise<Array<Record<string, JsonValue>>> {
	const api = getPrimitiveApi('sch_PrimitiveComponent');
	if (!api?.getAllPinsByPrimitiveId) return [];

	const pins: Array<Record<string, JsonValue>> = [];
	for (const component of componentSnapshots.filter(snapshot => !isNetLabelSnapshot(snapshot))) {
		const primitiveId = getSnapshotString(component, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']);
		if (!primitiveId) continue;
		try {
			const pinItems = await withTimeout(
				api.getAllPinsByPrimitiveId(primitiveId),
				REVIEW_PIN_READ_TIMEOUT_MS,
				`pins ${primitiveId}`,
			);
			for (const pin of pinItems || []) {
				pins.push({
					parentPrimitiveId: primitiveId,
					parentRef: getSnapshotString(component, ['designator', 'Designator', 'ref']),
					...snapshotPrimitive(pin, 'componentPin', pins.length),
				});
			}
		}
		catch (error) {
			errors.push({
				type: 'pin-read-failed',
				primitiveId,
				message: getErrorMessage(error),
			});
			logError('exportReview.pins.failed', { primitiveId, error: serializeError(error) });
		}
	}
	return pins;
}

export async function readNetNames(errors: Array<Record<string, JsonValue>>): Promise<string[]> {
	const api = getDynamicApi<NetApi>('sch_Net');
	if (!api?.getAllNetsName) return [];
	try {
		const names = await withTimeout(api.getAllNetsName(), REVIEW_READ_TIMEOUT_MS, 'net names');
		return Array.isArray(names) ? names.filter(name => typeof name === 'string') : [];
	}
	catch (error) {
		errors.push({
			type: 'net-names-read-failed',
			message: getErrorMessage(error),
		});
		logError('exportReview.netNames.failed', { error: serializeError(error) });
		return [];
	}
}

export async function readNetDetails(errors: Array<Record<string, JsonValue>>): Promise<JsonValue[]> {
	const api = getDynamicApi<NetApi>('sch_Net');
	if (!api?.getAllNets) return [];
	try {
		const nets = await withTimeout(api.getAllNets(), REVIEW_READ_TIMEOUT_MS, 'net details');
		return (Array.isArray(nets) ? nets : []).map(item => toJsonValue(item));
	}
	catch (error) {
		errors.push({
			type: 'net-details-read-failed',
			message: getErrorMessage(error),
		});
		logError('exportReview.netDetails.failed', { error: serializeError(error) });
		return [];
	}
}

export async function readNetlistText(errors: Array<Record<string, JsonValue>>): Promise<string> {
	const api = getDynamicApi<NetlistApi>('sch_Netlist');
	if (!api?.getNetlist) return '';
	const attempts = ['JLCEDA', 'EasyEDA', 'Protel2'];
	const failures: string[] = [];
	for (const type of attempts) {
		try {
			const result = await withTimeout(api.getNetlist(type), DEFAULTS.deviceTimeoutMs, `netlist export ${type}`);
			if (result) return result;
		}
		catch (error) {
			failures.push(`${type}: ${getErrorMessage(error)}`);
		}
	}
	logInfo('exportReview.netlist.unavailable', { failures });
	return '';
}

export function getPrimitiveApi(name: string): PrimitiveCollectionApi | undefined {
	return getDynamicApi<PrimitiveCollectionApi>(name);
}

export function requirePrimitiveApi(name: string): PrimitiveCollectionApi {
	const api = getPrimitiveApi(name);
	if (!api?.getAll) {
		throw new Error(`${name}.getAll is unavailable.`);
	}
	return api;
}

export function getDynamicApi<T extends object>(name: string): T | undefined {
	const value = (eda as unknown as Record<string, unknown>)[name];
	if (!value || typeof value !== 'object') return undefined;
	return value as T;
}

export function snapshotPrimitive(value: unknown, kind: string, index: number): Record<string, JsonValue> {
	const own = toJsonObject(value);
	const state = collectStateValues(value);
	return {
		kind,
		index,
		...own,
		state,
	};
}

export function collectStateValues(value: unknown): Record<string, JsonValue> {
	if (!value || (typeof value !== 'object' && typeof value !== 'function')) return {};
	const methods = new Set<string>();
	let cursor: object | null = value;
	while (cursor && cursor !== Object.prototype) {
		for (const name of Object.getOwnPropertyNames(cursor)) {
			if (name.startsWith('getState_')) methods.add(name);
		}
		cursor = Object.getPrototypeOf(cursor);
	}

	const record = value as Record<string, unknown>;
	const state: Record<string, JsonValue> = {};
	for (const name of Array.from(methods).sort()) {
		const fn = record[name];
		if (typeof fn !== 'function') continue;
		const key = name.replace(/^getState_/, '');
		try {
			const result = (fn as (this: unknown) => unknown).call(value);
			state[key] = isPromiseLike(result) ? '[Promise]' : toJsonValue(result);
		}
		catch (error) {
			state[`${key}Error`] = getErrorMessage(error);
		}
	}
	return state;
}

export function isSheetSnapshot(snapshot: Record<string, JsonValue>): boolean {
	return getSnapshotString(snapshot, ['componentType', 'ComponentType']) === 'sheet';
}

export function toSheetReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
		name: getNestedSnapshotString(snapshot, [['component', 'name'], ['state', 'Component', 'name']]),
		x: getSnapshotNumber(snapshot, ['x', 'X']),
		y: getSnapshotNumber(snapshot, ['y', 'Y']),
		rawIndex: snapshot.index,
	});
}

export function toComponentReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	const name = getSnapshotString(snapshot, ['name', 'Name', 'symbolName']);
	const manufacturerPart = getSnapshotString(snapshot, ['manufacturerId', 'ManufacturerId']);
	const supplierId = getSnapshotString(snapshot, ['supplierId', 'SupplierId']);
	const value = resolveComponentValue(snapshot, name, manufacturerPart);
	return compactJsonObject({
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
		ref: getSnapshotString(snapshot, ['designator', 'Designator', 'ref']),
		name: isExpressionPlaceholder(name) ? '' : name,
		value,
		valueExpression: isExpressionPlaceholder(name) ? name : '',
		componentType: getSnapshotString(snapshot, ['componentType', 'ComponentType']),
		x: getSnapshotNumber(snapshot, ['x', 'X']),
		y: getSnapshotNumber(snapshot, ['y', 'Y']),
		rotation: getSnapshotNumber(snapshot, ['rotation', 'Rotation']),
		lcsc: supplierId,
		supplier: getSnapshotString(snapshot, ['supplier', 'Supplier']),
		manufacturer: getSnapshotString(snapshot, ['manufacturer', 'Manufacturer']),
		manufacturerPart,
		componentName: getNestedSnapshotString(snapshot, [['component', 'name'], ['state', 'Component', 'name']]),
		symbolName: getNestedSnapshotString(snapshot, [['symbol', 'name'], ['state', 'Symbol', 'name']]),
		footprintName: getNestedSnapshotString(snapshot, [['footprint', 'name'], ['state', 'Footprint', 'name']]),
		componentUuid: getNestedSnapshotString(snapshot, [['component', 'uuid'], ['state', 'Component', 'uuid']]),
		symbolUuid: getNestedSnapshotString(snapshot, [['symbol', 'uuid'], ['state', 'Symbol', 'uuid']]),
		footprintUuid: getNestedSnapshotString(snapshot, [['footprint', 'uuid'], ['state', 'Footprint', 'uuid']]),
		addIntoBom: getSnapshotBoolean(snapshot, ['addIntoBom', 'AddIntoBom']),
		addIntoPcb: getSnapshotBoolean(snapshot, ['addIntoPcb', 'AddIntoPcb']),
		rawIndex: snapshot.index,
	});
}

export function toNetLabelReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
		net: getSnapshotString(snapshot, ['net', 'Net']),
		kind: inferNetLabelKind(snapshot),
		componentType: getSnapshotString(snapshot, ['componentType', 'ComponentType']),
		x: getSnapshotNumber(snapshot, ['x', 'X']),
		y: getSnapshotNumber(snapshot, ['y', 'Y']),
		rotation: getSnapshotNumber(snapshot, ['rotation', 'Rotation']),
		componentName: getNestedSnapshotString(snapshot, [['component', 'name'], ['state', 'Component', 'name']]),
		symbolName: getNestedSnapshotString(snapshot, [['symbol', 'name'], ['state', 'Symbol', 'name']]),
		componentUuid: getNestedSnapshotString(snapshot, [['component', 'uuid'], ['state', 'Component', 'uuid']]),
		symbolUuid: getNestedSnapshotString(snapshot, [['symbol', 'uuid'], ['state', 'Symbol', 'uuid']]),
		libraryUuid: getNestedSnapshotString(snapshot, [['component', 'libraryUuid'], ['state', 'Component', 'libraryUuid']]),
		rawIndex: snapshot.index,
	});
}

export function toWireReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	const line = getSnapshotValue(snapshot, ['line', 'Line']);
	return compactJsonObject({
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
		net: getSnapshotString(snapshot, ['net', 'Net']),
		line,
		points: lineToPoints(line),
		color: getSnapshotString(snapshot, ['color', 'Color']),
		lineWidth: getSnapshotNumber(snapshot, ['lineWidth', 'LineWidth']),
		lineType: getSnapshotValue(snapshot, ['lineType', 'LineType']),
		rawIndex: snapshot.index,
	});
}

export function toPinReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	const parentRef = getSnapshotString(snapshot, ['parentRef']);
	const parentPrimitiveId = getSnapshotString(snapshot, ['parentPrimitiveId']);
	const pinName = getSnapshotString(snapshot, ['pinName', 'PinName']);
	const pinNumber = getSnapshotString(snapshot, ['pinNumber', 'PinNumber']);
	const parentKey = parentRef || (parentPrimitiveId ? `unref:${parentPrimitiveId.slice(0, 8)}` : '');
	return compactJsonObject({
		parentPrimitiveId,
		parentRef,
		pinNumber,
		pinName,
		pinKey: parentKey ? `${parentKey}.${pinName || pinNumber}` : '',
		pinType: getSnapshotString(snapshot, ['pinType', 'PinType', 'pinType']),
		net: getSnapshotString(snapshot, ['net', 'Net', 'netName', 'NetName', 'globalNetName', 'GlobalNetName']),
		x: getSnapshotNumber(snapshot, ['x', 'X']),
		y: getSnapshotNumber(snapshot, ['y', 'Y']),
		rotation: getSnapshotNumber(snapshot, ['rotation', 'Rotation']),
		pinLength: getSnapshotNumber(snapshot, ['pinLength', 'PinLength']),
		noConnected: getSnapshotBoolean(snapshot, ['noConnected', 'NoConnected']),
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
	});
}

export function disambiguatePinKeys(pins: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	const keyCounts = new Map<string, number>();
	for (const pin of pins) {
		const pinKey = stringValue(pin.pinKey);
		if (pinKey) keyCounts.set(pinKey, (keyCounts.get(pinKey) || 0) + 1);
	}
	return pins.map(pin => {
		const pinKey = stringValue(pin.pinKey);
		if (!pinKey || (keyCounts.get(pinKey) || 0) <= 1) return pin;
		const pinNumber = stringValue(pin.pinNumber);
		const primitiveId = stringValue(pin.primitiveId);
		const suffix = pinNumber || primitiveId.slice(-4);
		return compactJsonObject({
			...pin,
			pinKey: suffix ? `${pinKey}#${suffix}` : pinKey,
			pinAlias: pinKey,
		});
	});
}

export function toTextReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
		content: getSnapshotString(snapshot, ['content', 'Content', 'text', 'Text']),
		x: getSnapshotNumber(snapshot, ['x', 'X']),
		y: getSnapshotNumber(snapshot, ['y', 'Y']),
		rotation: getSnapshotNumber(snapshot, ['rotation', 'Rotation']),
		rawIndex: snapshot.index,
	});
}

export function toAttributeReview(snapshot: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		primitiveId: getSnapshotString(snapshot, ['primitiveId', 'PrimitiveId', 'primitiveIdFromGetter']),
		parentPrimitiveId: getSnapshotString(snapshot, ['parentPrimitiveId', 'ParentPrimitiveId']),
		name: getSnapshotString(snapshot, ['name', 'Name']),
		value: getSnapshotString(snapshot, ['value', 'Value']),
		x: getSnapshotNumber(snapshot, ['x', 'X']),
		y: getSnapshotNumber(snapshot, ['y', 'Y']),
		rawIndex: snapshot.index,
	});
}

export function isNetLabelSnapshot(snapshot: Record<string, JsonValue>): boolean {
	const componentType = getSnapshotString(snapshot, ['componentType', 'ComponentType']).toLowerCase();
	// Native netflag/netport must stay classified even when net text is blank — otherwise hygiene misses them.
	if (
		componentType === 'netflag'
		|| componentType === 'netport'
		|| componentType === 'offpageconnector'
		|| componentType === 'off_page_connector'
		|| componentType === 'off-page-connector'
	) {
		return true;
	}
	const net = getSnapshotString(snapshot, ['net', 'Net']);
	const designator = getSnapshotString(snapshot, ['designator', 'Designator']);
	const text = [
		componentType,
		getSnapshotString(snapshot, ['name', 'Name', 'symbolName']),
		JSON.stringify(snapshot.symbol || ''),
	].join(' ');
	const looksLikeNetGlyph = /net|flag|port|power|ground|gnd|vcc|vdd/i.test(text);
	if (!designator && looksLikeNetGlyph) return true;
	if (!net) return false;
	return !designator || looksLikeNetGlyph;
}

export function inferNetLabelKind(snapshot: Record<string, JsonValue>): string {
	const net = getSnapshotString(snapshot, ['net', 'Net']);
	const text = [
		net,
		getSnapshotString(snapshot, ['componentType', 'ComponentType']),
		getSnapshotString(snapshot, ['name', 'Name', 'symbolName']),
		getNestedSnapshotString(snapshot, [['component', 'name'], ['state', 'Component', 'name']]),
	].join(' ');
	if (/agnd|analog/i.test(text)) return 'analogGround';
	if (/pgnd|protect/i.test(text)) return 'protectGround';
	if (/gnd|ground/i.test(text)) return 'ground';
	if (/port|input|output|bidirectional|\bin\b|\bout\b|\bbi\b/i.test(text)) return 'port';
	return 'power';
}

export function getSnapshotValue(snapshot: Record<string, JsonValue>, keys: string[]): JsonValue | undefined {
	const state = snapshot.state && typeof snapshot.state === 'object' && !Array.isArray(snapshot.state)
		? snapshot.state as Record<string, JsonValue>
		: {};
	for (const key of keys) {
		if (snapshot[key] !== undefined && snapshot[key] !== null) return snapshot[key];
		if (state[key] !== undefined && state[key] !== null) return state[key];
	}
	return undefined;
}

export function getSnapshotString(snapshot: Record<string, JsonValue>, keys: string[]): string {
	const value = getSnapshotValue(snapshot, keys);
	return typeof value === 'string' ? value : '';
}

export function getSnapshotNumber(snapshot: Record<string, JsonValue>, keys: string[]): number | undefined {
	const value = getSnapshotValue(snapshot, keys);
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function getSnapshotBoolean(snapshot: Record<string, JsonValue>, keys: string[]): boolean | undefined {
	const value = getSnapshotValue(snapshot, keys);
	return typeof value === 'boolean' ? value : undefined;
}

export function getNestedSnapshotString(snapshot: Record<string, JsonValue>, paths: string[][]): string {
	for (const path of paths) {
		const value = getNestedValue(snapshot, path);
		if (typeof value === 'string') return value;
	}
	return '';
}

export function getNestedValue(value: JsonValue | Record<string, JsonValue> | undefined, path: string[]): JsonValue | undefined {
	let current: JsonValue | Record<string, JsonValue> | undefined = value;
	for (const segment of path) {
		if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
		current = (current as Record<string, JsonValue>)[segment];
	}
	return current as JsonValue | undefined;
}

export function resolveComponentValue(snapshot: Record<string, JsonValue>, name: string, manufacturerPart: string): string {
	const candidates = [
		getNestedSnapshotString(snapshot, [['otherProperty', 'Value'], ['state', 'OtherProperty', 'Value']]),
		getSnapshotString(snapshot, ['value', 'Value']),
		isExpressionPlaceholder(name) ? '' : name,
		getNestedSnapshotString(snapshot, [['component', 'name'], ['state', 'Component', 'name']]),
		manufacturerPart,
	];
	return candidates.find(candidate => candidate && !isExpressionPlaceholder(candidate)) || '';
}

export function isExpressionPlaceholder(value: string): boolean {
	return /^=\{[^}]+\}$/.test(value.trim());
}
export function lineToPoints(line: JsonValue | undefined): JsonValue | undefined {
	if (!Array.isArray(line)) return undefined;
	const numbers = line.filter((value): value is number => typeof value === 'number');
	if (numbers.length < 2) return [];
	const points: JsonValue[] = [];
	for (let index = 0; index + 1 < numbers.length; index += 2) {
		points.push({
			x: roundCoordinate(numbers[index]),
			y: roundCoordinate(numbers[index + 1]),
		});
	}
	return points;
}

export function getPointsFromReviewItem(item: Record<string, JsonValue>): Point[] {
	const points = item.points;
	if (!Array.isArray(points)) return [];
	return points
		.map(value => {
			if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
			const point = value as Record<string, JsonValue>;
			return typeof point.x === 'number' && typeof point.y === 'number'
				? { x: point.x, y: point.y }
				: undefined;
		})
		.filter((point): point is Point => Boolean(point));
}

export function getPinElectricalPoints(pin: Record<string, JsonValue>): Point[] {
	const base = getPointFromReviewItem(pin);
	if (!base) return [];
	const points: Point[] = [base];
	const pinLength = typeof pin.pinLength === 'number' && Number.isFinite(pin.pinLength) ? pin.pinLength : 0;
	if (pinLength <= 0) return points;
	const rotation = typeof pin.rotation === 'number' && Number.isFinite(pin.rotation) ? pin.rotation : 0;
	const rad = (rotation * Math.PI) / 180;
	// Cover both conventions: x/y as tip or body-side origin.
	points.push({
		x: roundCoordinate(base.x + pinLength * Math.cos(rad)),
		y: roundCoordinate(base.y + pinLength * Math.sin(rad)),
	});
	points.push({
		x: roundCoordinate(base.x - pinLength * Math.cos(rad)),
		y: roundCoordinate(base.y - pinLength * Math.sin(rad)),
	});
	return points;
}

export function getPointFromReviewItem(item: Record<string, JsonValue>): Point | undefined {
	const x = typeof item.x === 'number' ? item.x : undefined;
	const y = typeof item.y === 'number' ? item.y : undefined;
	return x !== undefined && y !== undefined ? { x, y } : undefined;
}

export function electricalPointKey(point: Point): string {
	// Coarser than display coords so pin tip ↔ wire endpoint still joins on schematic grid.
	const x = Math.round(point.x * 100) / 100;
	const y = Math.round(point.y * 100) / 100;
	return `${x},${y}`;
}

export function pointKey(point: Point): string {
	return `${roundCoordinate(point.x)},${roundCoordinate(point.y)}`;
}

export function samePoint(a: Point, b: Point): boolean {
	return pointKey(a) === pointKey(b);
}

export function roundCoordinate(value: number): number {
	return Math.round(value * 1000) / 1000;
}



