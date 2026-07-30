/** Stable iframe id across versions so reopening reuses the same dialog. */
export const EXPORT_IFRAME_ID = 'schematic-json-export-review';
export const EXPORT_IFRAME_TO_MAIN_SOURCE = 'schematic-json-export-frame';
export const AI_MAIN_TO_IFRAME_SOURCE = 'schematic-json-export-main';
export const AI_IFRAME_RPC_TOPIC = 'schematic-json-export.iframe.rpc.v1';

export const EXPORT_REVIEW_MODE_STORAGE_KEY = 'schematic-json-export.mode.v1';
export const EXPORT_REVIEW_BUS_PROGRESS_KEY = 'schematic-json-export.bus.progress.v1';
export const EXPORT_REVIEW_BUS_RESULT_KEY = 'schematic-json-export.bus.result.v1';
export const EXPORT_REVIEW_BUS_REQUEST_KEY = 'schematic-json-export.bus.request.v1';
export const EXPORT_REVIEW_BUS_STATUS_KEY = 'schematic-json-export.bus.status.v1';
export const DEBUG_LOG_STORAGE_KEY = 'schematic-json-export.debugLogs.v1';

export const REVIEW_EXPORT_UI_TIMEOUT_MS = 90000;
export const REVIEW_GENERATION_TIMEOUT_MS = 20000;
export const REVIEW_READ_TIMEOUT_MS = 5000;
export const REVIEW_PIN_READ_TIMEOUT_MS = 2500;

/** Compatibility defaults used by snapshot helpers. */
export const DEFAULTS = {
	unit: 'mil',
	grid: 100,
	startX: 80,
	startY: 80,
	componentSpacingX: 100,
	componentSpacingY: 80,
	wireColor: '#008800',
	wireWidth: 1,
	wireType: 0,
	deviceTimeoutMs: 8000,
	componentTrayStartX: 80,
	componentTrayStartY: 80,
	componentTrayDx: 180,
	componentTrayDy: 120,
	componentTrayColumns: 4,
};

