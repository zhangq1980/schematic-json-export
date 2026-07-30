/** Schematic board-state + review JSON builders (behavior-neutral extract). */
import { PLUGIN_VERSION } from './version';
import { compactJsonObject, getErrorMessage, isJsonObjectValue, numberValue, stringValue, uniqueStrings } from './jsonUtils';
import { logError, logInfo, serializeError } from './pluginLog';
import type { JsonValue, Point } from './types';
import { showProgress } from './uiNotify';
import {
	collectComponentPins, collectComponentSnapshots, collectPrimitiveSnapshots, disambiguatePinKeys,
	electricalPointKey, getPinElectricalPoints, getPointFromReviewItem, getPointsFromReviewItem,
	getSnapshotNumber, getSnapshotString, getSnapshotValue, isNetLabelSnapshot, isSheetSnapshot,
	lineToPoints, pointKey, readNetDetails, readNetlistText, readNetNames, requirePrimitiveApi,
	roundCoordinate, samePoint, toAttributeReview, toComponentReview, toNetLabelReview, toPinReview,
	toSheetReview, toTextReview, toWireReview,
} from './schSnapshot';


export async function buildSchematicBoardState(options: {
	includePins?: boolean;
	onProgress?: (progress: number, stage: string) => void;
} = {}): Promise<Record<string, JsonValue>> {
	const includePins = options.includePins !== false;
	const report = (progress: number, stage: string) => {
		if (options.onProgress) options.onProgress(progress, stage);
	};
	const errors: Array<Record<string, JsonValue>> = [];

	report(10, '读取元件…');
	const componentSnapshots = await collectComponentSnapshots(errors);
	const netLabelsFull = componentSnapshots.filter(isNetLabelSnapshot).map(toNetLabelReview);
	const componentsFull = componentSnapshots
		.filter(snapshot => !isNetLabelSnapshot(snapshot) && !isSheetSnapshot(snapshot))
		.map(toComponentReview);
	const components = componentsFull.map(slimComponentForReview);
	const netLabels = netLabelsFull.map(slimNetLabelForReview);

	report(45, '统计导线…');
	let wireCount = 0;
	try {
		const wiresRaw = await requirePrimitiveApi('sch_PrimitiveWire').getAll!();
		wireCount = Array.isArray(wiresRaw) ? wiresRaw.length : 0;
	}
	catch (error) {
		errors.push({ stage: 'wires', message: getErrorMessage(error) });
	}

	report(60, includePins ? '读取引脚…' : '跳过引脚…');
	let componentPins: Array<Record<string, JsonValue>> = [];
	if (includePins) {
		const pinSnapshots = await collectComponentPins(componentSnapshots, errors);
		componentPins = disambiguatePinKeys(pinSnapshots.map(toPinReview)).map(slimPinForReview);
		// Prefer netlist for pin nets (fast enough, better coverage than raw pin fields).
		try {
			const netlistText = await readNetlistText(errors);
			if (netlistText) {
				componentPins = assignPinNetsFromNetlist(componentPins, netlistText).map(slimPinForReview);
			}
		}
		catch (error) {
			errors.push({ stage: 'netlist', message: getErrorMessage(error) });
		}
	}

	const pinsByParent = new Map<string, Array<Record<string, JsonValue>>>();
	for (const pin of componentPins) {
		const parentRef = stringValue(pin.parentRef) || stringValue(pin.parentPrimitiveId) || '';
		const key = parentRef || '_unknown';
		const bucket = pinsByParent.get(key) || [];
		bucket.push(pin);
		pinsByParent.set(key, bucket);
	}

	const componentsWithPins = components.map(component => {
		const ref = stringValue(component.ref);
		const primitiveId = stringValue(component.primitiveId);
		const pins = pinsByParent.get(ref)
			|| (primitiveId ? pinsByParent.get(primitiveId) : undefined)
			|| [];
		return compactJsonObject({
			...component,
			pinCount: pins.length,
			pins,
		});
	});

	// Sort: designator natural-ish
	componentsWithPins.sort((a, b) => stringValue(a.ref).localeCompare(stringValue(b.ref), 'en', { numeric: true, sensitivity: 'base' }));

	const namedNets = uniqueStrings([
		...componentPins.map(pin => stringValue(pin.net)),
		...netLabels.map(label => stringValue(label.net)),
	]);

	report(100, '图纸状态就绪');
	return {
		kind: 'schematic-board-state',
		pluginVersion: PLUGIN_VERSION,
		capturedAt: new Date().toISOString(),
		summary: {
			components: componentsWithPins.length,
			pins: componentPins.length,
			netLabels: netLabels.length,
			wires: wireCount,
			namedNets: namedNets.length,
			pinsWithNet: componentPins.filter(pin => stringValue(pin.net)).length,
		},
		components: componentsWithPins,
		netLabels,
		errors: errors.slice(0, 30),
	};
}

export async function buildSchematicReviewJson(options: {
	mode?: ReviewExportMode;
	onProgress?: (progress: number, stage: string) => void;
} = {}): Promise<Record<string, JsonValue>> {
	const mode: ReviewExportMode = options.mode === 'full' ? 'full' : 'lite';
	const report = (progress: number, stage: string) => {
		if (options.onProgress) options.onProgress(progress, stage);
		else showProgress(progress, stage);
	};
	const errors: Array<Record<string, JsonValue>> = [];

	report(8, '读取元件…');
	const componentSnapshots = await collectComponentSnapshots(errors);
	report(22, '读取导线…');
	const wireSnapshots = await collectPrimitiveSnapshots(
		'wires',
		() => requirePrimitiveApi('sch_PrimitiveWire').getAll!(),
		errors,
	);
	report(36, '读取文本与属性…');
	const textSnapshots = mode === 'full'
		? await collectPrimitiveSnapshots(
			'texts',
			() => requirePrimitiveApi('sch_PrimitiveText').getAll!(),
			errors,
		)
		: [];
	const attributeSnapshots = mode === 'full'
		? await collectPrimitiveSnapshots(
			'attributes',
			() => requirePrimitiveApi('sch_PrimitiveAttribute').getAll!(),
			errors,
		)
		: [];
	const busSnapshots = mode === 'full'
		? await collectPrimitiveSnapshots(
			'buses',
			() => requirePrimitiveApi('sch_PrimitiveBus').getAll!(),
			errors,
		)
		: [];
	report(50, '读取网络信息…');
	const netNames = await readNetNames(errors);
	const netDetails = mode === 'full' ? await readNetDetails(errors) : [];
	const netlistText = mode === 'full' ? await readNetlistText(errors) : '';
	report(68, '读取元件引脚…');
	const componentPinSnapshots = await collectComponentPins(componentSnapshots, errors);

	report(82, '整理连接关系…');
	const netLabelsFull = componentSnapshots.filter(isNetLabelSnapshot).map(toNetLabelReview);
	const sheets = componentSnapshots.filter(isSheetSnapshot).map(toSheetReview);
	const componentsFull = componentSnapshots
		.filter(snapshot => !isNetLabelSnapshot(snapshot) && !isSheetSnapshot(snapshot))
		.map(toComponentReview);
	let componentPinsFull = disambiguatePinKeys(componentPinSnapshots.map(toPinReview));
	const wires = wireSnapshots.map(toWireReview);
	const texts = textSnapshots.map(toTextReview);
	const attributes = attributeSnapshots.map(toAttributeReview);
	const connectivityAll = buildConnectivityReview(wires, componentPinsFull, netLabelsFull);
	// Compare/export need pin.net; connectivity has nets from wires/labels but pins previously omitted them.
	componentPinsFull = assignPinNetsFromConnectivity(componentPinsFull, connectivityAll);
	// If geometry connectivity left most pins unnamed, fall back to schematic netlist (authoritative ref-pin → net).
	{
		const totalPins = componentPinsFull.length;
		const withNet = componentPinsFull.filter(p => stringValue(p.net)).length;
		const coverage = totalPins ? withNet / totalPins : 1;
		if (totalPins > 0 && coverage < 0.6) {
			const netlistTextFallback = netlistText || await readNetlistText(errors);
			if (netlistTextFallback) {
				componentPinsFull = assignPinNetsFromNetlist(componentPinsFull, netlistTextFallback);
				const withNet2 = componentPinsFull.filter(p => stringValue(p.net)).length;
				logInfo('exportReview.pinNet.netlistFallback', {
					before: withNet,
					after: withNet2,
					total: totalPins,
					coverageBefore: Number(coverage.toFixed(3)),
				});
			}
		} else if (totalPins > 0) {
			// Still fill any remaining empty pins from netlist without overriding geometry hits.
			const netlistTextFill = netlistText || (withNet < totalPins ? await readNetlistText(errors) : '');
			if (netlistTextFill) {
				componentPinsFull = assignPinNetsFromNetlist(componentPinsFull, netlistTextFill);
			}
		}
	}
	const unconnectedPins = extractUnconnectedPins(connectivityAll);
	const connectivity = connectivityAll.filter(group => !isIsolatedPinGroup(group));
	const multipartGroups = inferMultipartGroups(componentsFull, componentPinsFull);
	const netsByName = buildNetsByName(connectivity);
	const islandWarnings = buildNetIslandWarnings(netsByName);
	const hygiene = buildWireNetHygieneFindings(wires, netLabelsFull, connectivityAll);
	const warnings = [
		...buildReviewWarnings(connectivity),
		...buildMultipartWarnings(multipartGroups),
		...islandWarnings,
		...hygiene.warnings,
	];
	const issues = [
		...buildReviewIssues(componentsFull, componentPinsFull, connectivity, unconnectedPins),
		...hygiene.issues,
	];
	const nets = uniqueStrings([
		...netNames,
		...wires.map(item => stringValue(item.net)),
		...netLabelsFull.map(item => stringValue(item.net)),
		...connectivity.map(item => stringValue(item.net)),
		...Object.keys(netsByName),
	]);

	const components = mode === 'lite'
		? componentsFull.map(slimComponentForReview)
		: componentsFull;
	const componentPins = mode === 'lite'
		? componentPinsFull.map(slimPinForReview)
		: componentPinsFull;
	const netLabels = mode === 'lite'
		? netLabelsFull.map(slimNetLabelForReview)
		: netLabelsFull;

	const namedNetCount = Object.keys(netsByName).length;
	const multiIslandNets = Object.values(netsByName).filter(item => numberValue(item.islands) > 1).length;

	const summary: Record<string, JsonValue> = {
		mode,
		components: components.length,
		sheets: sheets.length,
		netLabels: netLabels.length,
		wires: wires.length,
		texts: texts.length,
		attributes: attributes.length,
		buses: busSnapshots.length,
		pins: componentPins.length,
		connectivityGroups: connectivity.length,
		unconnectedPins: unconnectedPins.length,
		multipartGroups: multipartGroups.length,
		nets: nets.length,
		namedNets: namedNetCount,
		multiIslandNets,
		issues: issues.length,
		warnings: warnings.length,
		errors: errors.length,
		hasNetlistText: Boolean(netlistText),
		emptyNetWires: hygiene.stats.emptyNetWires,
		degenerateWires: hygiene.stats.degenerateWires,
		blankNetLabels: hygiene.stats.blankNetLabels,
		pinsOnUnnamedNet: hygiene.stats.pinsOnUnnamedNet,
	};

	const recommendedForAi = [
		'先看 summary、issues、warnings、unconnectedPins、netsByName。',
		'netsByName.islands > 1：同名网络被拆成多片，可能实际未连通。',
		'精简模式已省略 wires / connectivity / netlistText / rawSamples；完整模式仅用于排错。',
		'这是当前图纸的只读快照；改图后请重新导出。',
		'summary 里 emptyNetWires / blankNetLabels / degenerateWires > 0 应优先处理。',
		'适合：AI 审图、网表核对、外部脚本分析；不要把本文件当设计源。',
	];

	report(95, '组装 JSON…');

	const base: Record<string, JsonValue> = {
		schema: 'schematic-review-json',
		version: '0.5',
		mode,
		exportedAt: new Date().toISOString(),
		source: {
			tool: 'Schematic JSON Export',
			eda: 'JLCEDA/EasyEDA Pro',
			pluginVersion: PLUGIN_VERSION,
			scope: 'current schematic context; component API is requested with all pages when supported',
			rawPolicy: mode === 'lite'
				? 'lite: components/pins/nets/issues only; smaller and practical'
				: 'full: includes wires/connectivity/netlistText/rawSamples for debugging',
		},
		summary,
		recommendedForAi,
		netsByName,
		issues,
		warnings,
		unconnectedPins,
		multipartGroups,
		sheets,
		components,
		componentPins,
		netLabels,
		errors,
	};

	if (mode === 'full') {
		return {
			...base,
			nets,
			netDetails,
			connectivity,
			wires,
			texts,
			attributes,
			buses: busSnapshots,
			netlistText,
			rawSamples: {
				components: componentSnapshots.slice(0, 3),
				componentPins: componentPinSnapshots.slice(0, 3),
				wires: wireSnapshots.slice(0, 5),
				texts: textSnapshots.slice(0, 3),
				attributes: attributeSnapshots.slice(0, 3),
				buses: busSnapshots.slice(0, 3),
			},
		};
	}

	return base;
}

export type ReviewExportMode = 'lite' | 'full';

export function slimComponentForReview(component: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		primitiveId: stringValue(component.primitiveId),
		ref: stringValue(component.ref),
		name: stringValue(component.name),
		value: stringValue(component.value),
		componentType: stringValue(component.componentType),
		x: component.x,
		y: component.y,
		rotation: component.rotation,
		lcsc: stringValue(component.lcsc),
		manufacturerPart: stringValue(component.manufacturerPart),
		footprintName: stringValue(component.footprintName),
		symbolName: stringValue(component.symbolName),
	});
}

export function slimPinForReview(pin: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		parentPrimitiveId: stringValue(pin.parentPrimitiveId),
		parentRef: stringValue(pin.parentRef),
		pinNumber: stringValue(pin.pinNumber),
		pinName: stringValue(pin.pinName),
		pinKey: stringValue(pin.pinKey),
		pinType: stringValue(pin.pinType),
		net: stringValue(pin.net),
		x: pin.x,
		y: pin.y,
		noConnected: pin.noConnected === true ? true : undefined,
	});
}

export function slimNetLabelForReview(label: Record<string, JsonValue>): Record<string, JsonValue> {
	return compactJsonObject({
		primitiveId: stringValue(label.primitiveId),
		net: stringValue(label.net),
		kind: stringValue(label.kind),
		x: label.x,
		y: label.y,
	});
}

export function buildNetsByName(connectivity: Array<Record<string, JsonValue>>): Record<string, JsonValue> {
	const buckets = new Map<string, {
		islands: number;
		pins: Set<string>;
		wireIds: Set<string>;
		labelIds: Set<string>;
	}>();

	for (const group of connectivity) {
		const net = stringValue(group.net);
		if (!net) continue;
		let bucket = buckets.get(net);
		if (!bucket) {
			bucket = { islands: 0, pins: new Set(), wireIds: new Set(), labelIds: new Set() };
			buckets.set(net, bucket);
		}
		bucket.islands += 1;
		const pins = Array.isArray(group.pins) ? group.pins : [];
		for (const pin of pins) {
			if (typeof pin === 'string' && pin) bucket.pins.add(pin);
		}
		const wires = Array.isArray(group.wireIds) ? group.wireIds : [];
		for (const wire of wires) {
			if (typeof wire === 'string' && wire) bucket.wireIds.add(wire);
		}
		const labels = Array.isArray(group.labelIds) ? group.labelIds : [];
		for (const label of labels) {
			if (typeof label === 'string' && label) bucket.labelIds.add(label);
		}
	}

	const result: Record<string, JsonValue> = {};
	for (const [name, bucket] of Array.from(buckets.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
		result[name] = compactJsonObject({
			name,
			islands: bucket.islands,
			pinCount: bucket.pins.size,
			wireCount: bucket.wireIds.size,
			labelCount: bucket.labelIds.size,
			pins: Array.from(bucket.pins).sort(),
		});
	}
	return result;
}

export function buildNetIslandWarnings(netsByName: Record<string, JsonValue>): Array<Record<string, JsonValue>> {
	const warnings: Array<Record<string, JsonValue>> = [];
	for (const [name, raw] of Object.entries(netsByName)) {
		if (!isJsonObjectValue(raw)) continue;
		const islands = numberValue(raw.islands);
		if (islands <= 1) continue;
		warnings.push({
			type: 'same-net-name-but-disconnected-islands',
			severity: 'warning',
			net: name,
			islands,
			pinCount: numberValue(raw.pinCount),
			pins: raw.pins || [],
			message: `网络 ${name} 出现在 ${islands} 个互不连通的连接片上（同名但可能未真正连在一起）。`,
		});
	}
	return warnings;
}

export function buildReviewExportHighlights(reviewJson: Record<string, JsonValue>): string[] {
	const highlights: string[] = [];
	const summary = isJsonObjectValue(reviewJson.summary) ? reviewJson.summary : {};
	const unconnected = numberValue(summary.unconnectedPins) || numberValue(summary.unconnectedComponentPads);
	const issues = numberValue(summary.issues);
	const multiIsland = numberValue(summary.multiIslandNets);
	const missingOnPcb = numberValue(summary.crossRefMissingOnPcb);
	const powerNets = numberValue(summary.powerNets);
	if (issues > 0) highlights.push(`发现 ${issues} 个问题`);
	if (unconnected > 0) highlights.push(`${unconnected} 个未接引脚`);
	if (missingOnPcb > 0) highlights.push(`原理图有 ${missingOnPcb} 个件未在 PCB 找到`);
	if (powerNets > 0) highlights.push(`识别到 ${powerNets} 个电源类网络`);
	if (multiIsland > 0) highlights.push(`${multiIsland} 个网络存在同名断开（islands>1）`);
	const warnings = Array.isArray(reviewJson.warnings) ? reviewJson.warnings : [];
	for (const item of warnings.slice(0, 3)) {
		if (!isJsonObjectValue(item)) continue;
		const msg = stringValue(item.message);
		if (msg) highlights.push(msg);
	}
	return highlights.slice(0, 6);
}

export function assignPinNetsFromConnectivity(
	pins: Array<Record<string, JsonValue>>,
	connectivity: Array<Record<string, JsonValue>>,
): Array<Record<string, JsonValue>> {
	const netByPinKey = new Map<string, string>();
	for (const group of connectivity) {
		const net = stringValue(group.net);
		if (!net) continue;
		const groupPins = Array.isArray(group.pins) ? group.pins : [];
		for (const rawKey of groupPins) {
			const pinKey = typeof rawKey === 'string' ? rawKey : '';
			if (!pinKey || netByPinKey.has(pinKey)) continue;
			netByPinKey.set(pinKey, net);
		}
	}

	return pins.map(pin => {
		if (pin.noConnected === true) return pin;
		if (stringValue(pin.net)) return pin;
		const pinKey = stringValue(pin.pinKey);
		const net = pinKey ? (netByPinKey.get(pinKey) || '') : '';
		if (!net) return pin;
		return compactJsonObject({
			...pin,
			net,
		});
	});
}

/** Parse Protel-like netlist blocks: ( / NET / REF-PIN ... / ) �� Map("REF.PIN" �� net). */
export function parseProtelNetlistPinNets(netlistText: string): Map<string, string> {
	const out = new Map<string, string>();
	if (!netlistText) return out;
	const lines = netlistText.split(/\r?\n/);
	let i = 0;
	while (i < lines.length) {
		if (lines[i].trim() !== '(') { i += 1; continue; }
		i += 1;
		while (i < lines.length && !lines[i].trim()) i += 1;
		if (i >= lines.length) break;
		const net = lines[i].trim();
		i += 1;
		if (!net || net === '(' || net === ')') continue;
		while (i < lines.length) {
			const raw = lines[i].trim();
			i += 1;
			if (!raw) continue;
			if (raw === ')') break;
			if (raw === '(') break;
			// "C203-1 10ZLH... Passive" or "R201-1"
			const token = raw.split(/\s+/)[0] || '';
			const m = token.match(/^([A-Za-z]+\d+)[-_.]([A-Za-z0-9]+)$/);
			if (!m) continue;
			const ref = m[1].toUpperCase();
			const pin = m[2];
			const key = `${ref}.${pin}`;
			if (!out.has(key)) out.set(key, net);
			// also store REF-PIN form
			const dash = `${ref}-${pin}`;
			if (!out.has(dash)) out.set(dash, net);
		}
	}
	return out;
}

export function assignPinNetsFromNetlist(
	pins: Array<Record<string, JsonValue>>,
	netlistText: string,
): Array<Record<string, JsonValue>> {
	const map = parseProtelNetlistPinNets(netlistText);
	if (!map.size) return pins;
	return pins.map(pin => {
		if (pin.noConnected === true) return pin;
		if (stringValue(pin.net)) return pin;
		const ref = stringValue(pin.parentRef).toUpperCase();
		const pinNumber = stringValue(pin.pinNumber);
		const pinName = stringValue(pin.pinName);
		if (!ref) return pin;
		const candidates = [pinNumber, pinName].filter(Boolean);
		let net = '';
		for (const c of candidates) {
			net = map.get(`${ref}.${c}`) || map.get(`${ref}-${c}`) || '';
			if (net) break;
		}
		if (!net) return pin;
		return compactJsonObject({
			...pin,
			net,
		});
	});
}

export function buildConnectivityReview(wires: Array<Record<string, JsonValue>>, pins: Array<Record<string, JsonValue>>, netLabels: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	const dsu = new DisjointSet();
	const groupMeta = new Map<string, {
		wires: Set<string>;
		labels: Set<string>;
		pins: Set<string>;
		nets: Set<string>;
		points: Set<string>;
	}>();
	const ensureGroup = (pointKey: string) => {
		const root = dsu.find(pointKey);
		if (!groupMeta.has(root)) {
			groupMeta.set(root, {
				wires: new Set(),
				labels: new Set(),
				pins: new Set(),
				nets: new Set(),
				points: new Set(),
			});
		}
		return groupMeta.get(root)!;
	};

	for (const wire of wires) {
		const points = getPointsFromReviewItem(wire);
		for (const point of points) dsu.add(electricalPointKey(point));
		for (let index = 1; index < points.length; index += 1) {
			dsu.union(electricalPointKey(points[index - 1]), electricalPointKey(points[index]));
		}
	}

	for (const label of netLabels) {
		const point = getPointFromReviewItem(label);
		if (point) dsu.add(electricalPointKey(point));
	}
	for (const pin of pins) {
		const points = getPinElectricalPoints(pin);
		for (const point of points) dsu.add(electricalPointKey(point));
		for (let index = 1; index < points.length; index += 1) {
			dsu.union(electricalPointKey(points[0]), electricalPointKey(points[index]));
		}
	}

	for (const wire of wires) {
		const points = getPointsFromReviewItem(wire);
		if (!points.length) continue;
		const meta = ensureGroup(electricalPointKey(points[0]));
		meta.wires.add(stringValue(wire.primitiveId) || `wire#${String(wire.rawIndex || '')}`);
		const net = stringValue(wire.net);
		if (net) meta.nets.add(net);
		for (const point of points) meta.points.add(electricalPointKey(point));
	}

	for (const label of netLabels) {
		const point = getPointFromReviewItem(label);
		if (!point) continue;
		const meta = ensureGroup(electricalPointKey(point));
		meta.labels.add(stringValue(label.primitiveId) || stringValue(label.net));
		if (stringValue(label.net)) meta.nets.add(stringValue(label.net));
		meta.points.add(electricalPointKey(point));
	}

	for (const pin of pins) {
		const points = getPinElectricalPoints(pin);
		if (!points.length) continue;
		const meta = ensureGroup(electricalPointKey(points[0]));
		meta.pins.add(stringValue(pin.pinKey) || `${stringValue(pin.parentRef)}.${stringValue(pin.pinNumber)}`);
		for (const point of points) meta.points.add(electricalPointKey(point));
	}

	return Array.from(groupMeta.values())
		.map((meta, index) => {
			const nets = Array.from(meta.nets).sort();
			return compactJsonObject({
				id: `N${index + 1}`,
				net: nets[0] || '',
				netConflict: nets.length > 1 ? nets.join(', ') : '',
				pins: Array.from(meta.pins).sort(),
				wireIds: Array.from(meta.wires).sort(),
				labelIds: Array.from(meta.labels).sort(),
				points: Array.from(meta.points).sort(),
			});
		})
		.filter(group => {
			const pinsValue = group.pins;
			const wiresValue = group.wireIds;
			const labelsValue = group.labelIds;
			const pinsCount = Array.isArray(pinsValue) ? pinsValue.length : 0;
			const wiresCount = Array.isArray(wiresValue) ? wiresValue.length : 0;
			const labelsCount = Array.isArray(labelsValue) ? labelsValue.length : 0;
			return pinsCount + wiresCount + labelsCount > 0;
		});
}

export function extractUnconnectedPins(connectivity: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	return connectivity
		.filter(isIsolatedPinGroup)
		.map(group => {
			const pins = Array.isArray(group.pins) ? group.pins : [];
			return compactJsonObject({
				pin: typeof pins[0] === 'string' ? pins[0] : '',
				point: Array.isArray(group.points) && typeof group.points[0] === 'string' ? group.points[0] : '',
			});
		});
}

export function isIsolatedPinGroup(group: Record<string, JsonValue>): boolean {
	const pins = Array.isArray(group.pins) ? group.pins : [];
	const wires = Array.isArray(group.wireIds) ? group.wireIds : [];
	const labels = Array.isArray(group.labelIds) ? group.labelIds : [];
	return pins.length === 1 && wires.length === 0 && labels.length === 0 && !stringValue(group.net);
}

export function isPowerLikePin(pin: Record<string, JsonValue>): boolean {
	const pinName = stringValue(pin.pinName).toUpperCase();
	const pinType = stringValue(pin.pinType).toUpperCase();
	return pinType === 'POWER'
		|| /^(GND|AGND|PGND|VCC|VDD|VSS|VBAT|VREF|VREF\+|VREF-|AVDD|AVSS|DVDD|DVSS|V\+|V-|\+?3\.3V|\+?5V)$/.test(pinName);
}

export function isPassiveLikeUnconnectedPin(pin: Record<string, JsonValue>): boolean {
	const ref = stringValue(pin.parentRef);
	return /^(R|C|L|D|F|Q|Y|X|J)\w*/i.test(ref);
}

export function buildPinsByRef(pins: Array<Record<string, JsonValue>>): Map<string, Array<Record<string, JsonValue>>> {
	const pinsByRef = new Map<string, Array<Record<string, JsonValue>>>();
	for (const pin of pins) {
		const ref = stringValue(pin.parentRef);
		if (!ref) continue;
		const refPins = pinsByRef.get(ref) || [];
		refPins.push(pin);
		pinsByRef.set(ref, refPins);
	}
	return pinsByRef;
}

export function samePhysicalPartCandidate(a: Record<string, JsonValue>, b: Record<string, JsonValue>): boolean {
	const sharedKeys = [
		'componentUuid',
		'footprintUuid',
		'manufacturerPart',
		'manufacturerId',
		'value',
		'name',
	];
	return sharedKeys.some(key => {
		const left = stringValue(a[key]);
		const right = stringValue(b[key]);
		return Boolean(left && right && left.toUpperCase() === right.toUpperCase());
	});
}

export function inferMultipartGroups(components: Array<Record<string, JsonValue>>, pins: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	const componentByRef = new Map<string, Record<string, JsonValue>>();
	for (const component of components) {
		const ref = stringValue(component.ref);
		if (ref) componentByRef.set(ref, component);
	}

	const pinsByRef = buildPinsByRef(pins);
	const groups: Array<Record<string, JsonValue>> = [];
	const seen = new Set<string>();

	for (const component of components) {
		const ref = stringValue(component.ref);
		const match = /^(.+\D)(\d+)$/.exec(ref);
		if (!match) continue;

		const baseRef = match[1];
		const baseComponent = componentByRef.get(baseRef);
		if (!baseComponent || !samePhysicalPartCandidate(baseComponent, component)) continue;

		const groupKey = `${baseRef}\0${ref}`;
		if (seen.has(groupKey)) continue;
		seen.add(groupKey);

		const refs = [baseRef, ref];
		const groupPins = refs.flatMap(item => pinsByRef.get(item) || []);
		const pinNumbers = uniqueStrings(groupPins.map(pin => stringValue(pin.pinNumber)));
		const pinNames = uniqueStrings(groupPins.map(pin => stringValue(pin.pinName)));

		groups.push({
			type: 'suspected-multipart-component',
			physicalRef: baseRef,
			refs,
			value: stringValue(baseComponent.value || component.value),
			footprintName: stringValue(baseComponent.footprintName || component.footprintName),
			pinNumbers,
			pinNames,
			message: `Refs ${refs.join(' + ')} look like split schematic units for one physical component. Review as one multipart device, not two full packages.`,
		});
	}

	return groups;
}

export function buildMultipartWarnings(multipartGroups: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	return multipartGroups.map(group => ({
		type: 'suspected-multipart-component',
		severity: 'warning',
		physicalRef: stringValue(group.physicalRef),
		refs: group.refs || [],
		message: stringValue(group.message),
	}));
}

export function wirePointList(wire: Record<string, JsonValue>): Point[] {
	const fromPoints = Array.isArray(wire.points) ? wire.points : [];
	const parsed: Point[] = [];
	for (const item of fromPoints) {
		if (!item || typeof item !== 'object') continue;
		const row = item as Record<string, JsonValue>;
		const x = numberValue(row.x);
		const y = numberValue(row.y);
		if (Number.isFinite(x) && Number.isFinite(y)) parsed.push({ x, y });
	}
	if (parsed.length) return parsed;
	return lineToPoints(wire.line);
}

export function isDegenerateWireGeometry(wire: Record<string, JsonValue>): boolean {
	const points = wirePointList(wire);
	if (points.length < 2) return true;
	const first = points[0];
	return points.every(point => Math.abs(point.x - first.x) < 0.05 && Math.abs(point.y - first.y) < 0.05);
}

export function buildWireNetHygieneFindings(
	wires: Array<Record<string, JsonValue>>,
	netLabels: Array<Record<string, JsonValue>>,
	connectivity: Array<Record<string, JsonValue>>,
): {
	issues: Array<Record<string, JsonValue>>;
	warnings: Array<Record<string, JsonValue>>;
	stats: Record<string, number>;
} {
	const issues: Array<Record<string, JsonValue>> = [];
	const warnings: Array<Record<string, JsonValue>> = [];
	let emptyNetWires = 0;
	let degenerateWires = 0;
	let blankNetLabels = 0;
	let pinsOnUnnamedNet = 0;

	for (const wire of wires) {
		const net = stringValue(wire.net).trim();
		const degenerate = isDegenerateWireGeometry(wire);
		const points = wirePointList(wire);
		const point = points[0];
		const pointText = point ? `${point.x},${point.y}` : '';
		if (!net) {
			emptyNetWires += 1;
			issues.push(compactJsonObject({
				type: degenerate ? 'empty-degenerate-wire' : 'empty-net-wire',
				level: 'should_fix',
				primitiveId: stringValue(wire.primitiveId),
				point: pointText,
				degenerate,
				message: degenerate
					? `发现空白零长度导线（无网络名）@ ${pointText || '?'}，多为失效网标残线，应删除或补网名。`
					: `发现空白网络导线（net 为空）@ ${pointText || '?'}，审查必须报出。`,
			}));
		}
		else if (degenerate) {
			degenerateWires += 1;
			warnings.push(compactJsonObject({
				type: 'degenerate-wire',
				severity: 'warning',
				primitiveId: stringValue(wire.primitiveId),
				net,
				point: pointText,
				message: `网络 ${net} 存在零长度/退化导线 @ ${pointText || '?'}，可能是残线。`,
			}));
		}
	}

	for (const label of netLabels) {
		const net = stringValue(label.net).trim();
		if (net) continue;
		blankNetLabels += 1;
		issues.push(compactJsonObject({
			type: 'blank-net-label',
			level: 'must_fix',
			primitiveId: stringValue(label.primitiveId),
			componentType: stringValue(label.componentType),
			componentName: stringValue(label.componentName),
			x: label.x,
			y: label.y,
			message: `网标/电源符没有网络名（空白网标）：${stringValue(label.componentName) || stringValue(label.componentType) || stringValue(label.primitiveId) || '?'}`,
		}));
	}

	for (const group of connectivity) {
		const pinsValue = Array.isArray(group.pins) ? group.pins : [];
		const labelsValue = Array.isArray(group.labelIds) ? group.labelIds : [];
		const wiresValue = Array.isArray(group.wireIds) ? group.wireIds : [];
		if (!pinsValue.length) continue;
		if (stringValue(group.net) || stringValue(group.netConflict)) continue;
		if (!labelsValue.length && (wiresValue.length > 0 || pinsValue.length > 1)) {
			pinsOnUnnamedNet += pinsValue.length;
			issues.push(compactJsonObject({
				type: 'pins-without-named-net',
				level: 'should_fix',
				id: stringValue(group.id),
				pins: pinsValue,
				wireIds: wiresValue,
				message: `引脚已碰到线/彼此相连，但整段没有网络名：${pinsValue.slice(0, 8).map(v => String(v)).join(', ')}${pinsValue.length > 8 ? '…' : ''}`,
			}));
		}
	}

	return {
		issues,
		warnings,
		stats: {
			emptyNetWires,
			degenerateWires,
			blankNetLabels,
			pinsOnUnnamedNet,
		},
	};
}

export function buildReviewWarnings(connectivity: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	const warnings: Array<Record<string, JsonValue>> = [];
	for (const group of connectivity) {
		const pinsValue = group.pins;
		const pinCount = Array.isArray(pinsValue) ? pinsValue.length : 0;
		if (pinCount > 1 && !stringValue(group.net) && !stringValue(group.netConflict)) {
			warnings.push({
				type: 'unnamed-connectivity-group',
				severity: 'warning',
				id: stringValue(group.id),
				pins: pinsValue || [],
				suggestedNet: stringValue(group.id) ? `LOCAL_${stringValue(group.id)}` : 'LOCAL_NET',
				message: 'Pins are physically connected but no explicit net name was found in this group.',
			});
		}
	}
	return warnings;
}

export function buildReviewIssues(components: Array<Record<string, JsonValue>>, pins: Array<Record<string, JsonValue>>, connectivity: Array<Record<string, JsonValue>>, unconnectedPins: Array<Record<string, JsonValue>>): Array<Record<string, JsonValue>> {
	const issues: Array<Record<string, JsonValue>> = [];
	const pinByKey = new Map(pins.map(pin => [stringValue(pin.pinKey), pin]));
	for (const component of components) {
		if (!stringValue(component.ref)) {
			issues.push({
				type: 'component-missing-ref',
				primitiveId: stringValue(component.primitiveId),
				message: 'Component has no designator/ref.',
			});
		}
		if (!stringValue(component.value)) {
			issues.push({
				type: 'component-value-unresolved',
				ref: stringValue(component.ref),
				message: 'Component value could not be resolved from display name or OtherProperty.Value.',
			});
		}
	}
	for (const group of connectivity) {
		const pinsValue = group.pins;
		if (stringValue(group.netConflict)) {
			issues.push({
				type: 'net-conflict',
				netConflict: stringValue(group.netConflict),
				pins: pinsValue || [],
				message: 'Multiple explicit net names appear in the same connected group.',
			});
		}
	}
	for (const item of unconnectedPins) {
		const pinKey = stringValue(item.pin);
		const pin = pinByKey.get(pinKey);
		if (!pin) {
			issues.push({
				type: 'unconnected-pin',
				level: 'should_fix',
				pin: pinKey,
				point: stringValue(item.point),
				message: `引脚 ${pinKey || '(unknown)'} 未连接到导线或命名网络。`,
			});
			continue;
		}
		if (pin.noConnected === true) {
			issues.push({
				type: 'pin-no-connect',
				level: 'info',
				pin: pinKey,
				ref: stringValue(pin.parentRef),
				pinName: stringValue(pin.pinName),
				message: '引脚标记为 NC（可不连接）。',
			});
		}
		else if (isPowerLikePin(pin)) {
			issues.push({
				type: 'unconnected-power-pin',
				level: 'must_fix',
				pin: pinKey,
				ref: stringValue(pin.parentRef),
				pinName: stringValue(pin.pinName),
				point: stringValue(item.point),
				message: `电源类引脚 ${pinKey} 未连接，必须修复。`,
			});
		}
		else if (isPassiveLikeUnconnectedPin(pin)) {
			issues.push({
				type: 'unconnected-passive-pin',
				level: 'should_fix',
				pin: pinKey,
				ref: stringValue(pin.parentRef),
				pinName: stringValue(pin.pinName),
				point: stringValue(item.point),
				message: `无源/分立器件引脚 ${pinKey} 悬空，建议检查。`,
			});
		}
		else {
			issues.push({
				type: 'unconnected-pin',
				level: 'should_fix',
				pin: pinKey,
				ref: stringValue(pin.parentRef),
				pinName: stringValue(pin.pinName),
				point: stringValue(item.point),
				message: `引脚 ${pinKey} 未连接到导线或命名网络。`,
			});
		}
	}
	return issues;
}

export class DisjointSet {
	private readonly parent = new Map<string, string>();

	add(value: string): void {
		if (!this.parent.has(value)) this.parent.set(value, value);
	}

	find(value: string): string {
		this.add(value);
		const parent = this.parent.get(value)!;
		if (parent === value) return value;
		const root = this.find(parent);
		this.parent.set(value, root);
		return root;
	}

	union(a: string, b: string): void {
		const rootA = this.find(a);
		const rootB = this.find(b);
		if (rootA !== rootB) this.parent.set(rootB, rootA);
	}
}
