/** Debug log ring buffer / storage / log summarizers. Extracted from index.ts. */
import { DEBUG_LOG_STORAGE_KEY } from './constants';
import { formatTimestampForFilename, getErrorMessage } from './jsonUtils';
import type { DebugLogEntry, ExecutionReport, JsonValue } from './types';

export const MAX_DEBUG_LOGS = 1000;

const DEBUG_LOGS: DebugLogEntry[] = loadDebugLogsFromStorage();

export function logInfo(event: string, data?: unknown): void {
	logEvent('info', event, data);
}

export function logError(event: string, data?: unknown): void {
	logEvent('error', event, data);
}

export function logEvent(level: DebugLogEntry['level'], event: string, data?: unknown): void {
	const entry: DebugLogEntry = {
		ts: new Date().toISOString(),
		level,
		event,
		data: safeForLog(data),
	};
	DEBUG_LOGS.push(entry);
	if (DEBUG_LOGS.length > MAX_DEBUG_LOGS) {
		DEBUG_LOGS.splice(0, DEBUG_LOGS.length - MAX_DEBUG_LOGS);
	}
	saveDebugLogsToStorage(DEBUG_LOGS);
	console.log(`[schematic-json-executor] ${event}`, entry.data ?? '');
}

export function loadDebugLogsFromStorage(): DebugLogEntry[] {
	try {
		const raw = localStorage.getItem(DEBUG_LOG_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.slice(-MAX_DEBUG_LOGS).filter(isDebugLogEntry);
	}
	catch {
		return [];
	}
}

export function saveDebugLogsToStorage(entries: DebugLogEntry[]): void {
	try {
		localStorage.setItem(DEBUG_LOG_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_DEBUG_LOGS)));
	}
	catch (error) {
		console.warn('[schematic-json-executor] failed to persist debug log:', error);
	}
}

export function clearDebugLogs(): void {
	DEBUG_LOGS.splice(0, DEBUG_LOGS.length);
	saveDebugLogsToStorage(DEBUG_LOGS);
}

export function resetDebugLog(reason: string): void {
	clearDebugLogs();
	logInfo('debugLog.reset', { reason });
}

export function getDebugLogsForExport(): DebugLogEntry[] {
	const stored = loadDebugLogsFromStorage();
	if (stored.length > DEBUG_LOGS.length) return stored;
	if (DEBUG_LOGS.length > stored.length) return DEBUG_LOGS;
	return DEBUG_LOGS.length ? DEBUG_LOGS : stored;
}

export function getDebugLogCount(): number {
	return Math.max(DEBUG_LOGS.length, loadDebugLogsFromStorage().length);
}

export function buildDebugLogExportText(logs: DebugLogEntry[] = getDebugLogsForExport()): string {
	return logs.map(entry => JSON.stringify(entry)).join('\n') || JSON.stringify({
		ts: new Date().toISOString(),
		level: 'info',
		event: 'debugLog.empty',
	});
}

export function buildDebugLogFilename(label: string, date = new Date()): string {
	return `schematic-json-executor-${label}-${formatTimestampForFilename(date)}.jsonl`;
}

export function isDebugLogEntry(value: unknown): value is DebugLogEntry {
	if (!value || typeof value !== 'object') return false;
	const record = value as Record<string, unknown>;
	return typeof record.ts === 'string' && typeof record.level === 'string' && typeof record.event === 'string';
}

export function serializeError(error: unknown): Record<string, JsonValue> {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			stack: error.stack || '',
		};
	}
	return {
		message: String(error),
	};
}

export function summarizeReport(report: ExecutionReport): Record<string, JsonValue> {
	return {
		title: report.title,
		dryRun: report.dryRun,
		pluginVersion: report.pluginVersion,
		inputTestPoints: report.inputCounts.testPoints,
		components: report.components.length,
		wires: report.wires.length,
		netLabels: report.netLabels.length,
		testPoints: report.testPoints.length,
		modifications: report.modifications.length,
		systemActions: report.systemActions.length,
		texts: report.texts.length,
		warnings: report.warnings.length,
		unresolved: report.unresolved.length,
	};
}

export function summarizeForLog(value: unknown): unknown {
	if (!value) return value;
	if (Array.isArray(value)) {
		return {
			type: 'array',
			length: value.length,
			first: summarizeForLog(value[0]),
		};
	}
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const summary: Record<string, unknown> = {};
		for (const key of ['uuid', 'libraryUuid', 'libraryType', 'name', 'symbolName', 'symbolUuid', 'footprintName', 'footprintUuid', 'primitiveId', 'id', 'gId']) {
			if (key in record) summary[key] = record[key];
		}
		if (record.symbol && typeof record.symbol === 'object') {
			summary.symbol = summarizeForLog(record.symbol);
		}
		if (record.footprint && typeof record.footprint === 'object') {
			summary.footprint = summarizeForLog(record.footprint);
		}
		if (typeof record.getState_PrimitiveId === 'function') {
			try {
				summary.primitiveIdFromGetter = (record.getState_PrimitiveId as () => string)();
			}
			catch (error) {
				summary.primitiveIdFromGetterError = getErrorMessage(error);
			}
		}
		summary.keys = Object.keys(record).slice(0, 30);
		return summary;
	}
	return value;
}

export function safeForLog(value: unknown): unknown {
	try {
		return JSON.parse(JSON.stringify(value, (_key, item) => {
			if (typeof item === 'function') return `[Function ${item.name || 'anonymous'}]`;
			return item;
		}));
	}
	catch {
		return summarizeForLog(value);
	}
}
