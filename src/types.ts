export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
export interface JsonObject { [key: string]: JsonValue; }

export interface Point {
	x: number;
	y: number;
}

export interface DebugLogEntry {
	ts: string;
	level: string;
	event: string;
	data?: JsonValue;
}

export interface AiIframeMessage {
	source?: string;
	action?: string;
	requestId?: string;
	[key: string]: unknown;
}

export interface PrimitiveCollectionApi {
	getAll?: () => Promise<unknown[]>;
	getAllPinsByPrimitiveId?: (primitiveId: string) => Promise<unknown[]>;
	[key: string]: unknown;
}

export interface NetApi {
	getAllNetNames?: () => Promise<unknown>;
	getAll?: () => Promise<unknown[]>;
	[key: string]: unknown;
}

export interface NetlistApi {
	getNetlist?: () => Promise<unknown>;
	[key: string]: unknown;
}

export type ReviewExportKind = 'schematic';

/** Minimal shape kept for pluginLog.summarizeReport compatibility. */
export interface ExecutionReport {
	success?: boolean;
	errors?: Array<string | Record<string, JsonValue>>;
	warnings?: Array<string | Record<string, JsonValue>>;
	created?: Array<Record<string, JsonValue>>;
	modified?: Array<Record<string, JsonValue>>;
	skipped?: Array<Record<string, JsonValue>>;
	[key: string]: unknown;
}
